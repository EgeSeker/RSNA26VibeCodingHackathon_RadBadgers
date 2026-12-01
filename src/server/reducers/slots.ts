/**
 * Schedule reducers: cancel, move, extend, backfill, add-on, and the fill-or-nap
 * decision (L4, CLAUDE.md §9). Pure: (state, action, ctx) → new state.
 */
import { resolveAssumptions } from '@/lib/config';
import { addMinutes, maxISO, minutesBetween, toMs } from '@/lib/format';
import type { AppState, GapDecision, ISO, Nap, Scanner, Slot } from '@/lib/types';
import { DispatchError, conflict, notFound } from '../errors';
import { backfillCandidates } from '@/engine/backfill';
import { busyOverlaps, ceilToGrid, freedGapFor, isBusy, scannerMeetsNeeds } from '../gap-helpers';
import { nextSeqId, slotIdFor, uniqueId } from '../ids';
import { updateById, type Reducer } from './types';

export function getSlot(state: AppState, slotId: string): Slot {
  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) throw notFound('slot', slotId);
  return slot;
}

/**
 * Mark a busy slot freed and open its fill-or-nap GapDecision `gd-<slotId>` (L4).
 * No decision when nothing of the gap is left (the slot is already in the past)
 * or one already exists for this slot.
 */
export function freeSlot(
  state: AppState, slotId: string, status: 'moved' | 'cancelled' | 'no_show', now: ISO,
): { state: AppState; gapDecisionId?: string } {
  const slot = getSlot(state, slotId);
  if (!isBusy(slot)) throw conflict(`Slot ${slotId} is ${slot.status}, not scheduled`);
  const freed: Slot = { ...slot, status };
  let next: AppState = { ...state, slots: updateById(state.slots, slotId, () => freed) };

  const id = `gd-${slotId}`;
  if (next.gapDecisions.some((g) => g.id === id)) return { state: next, gapDecisionId: id };
  const bounds = freedGapFor(next, freed, now);
  if (!bounds) return { state: next };
  const decision: GapDecision = {
    id, freedSlotId: slotId, scannerId: slot.scannerId, start: bounds.start, end: bounds.end,
    candidates: [], status: 'open', openedAt: now,
  };
  next = { ...next, gapDecisions: [...next.gapDecisions, decision] };
  return { state: next, gapDecisionId: id };
}

function getOpenDecision(state: AppState, gapDecisionId: string): GapDecision {
  const gd = state.gapDecisions.find((g) => g.id === gapDecisionId);
  if (!gd) throw notFound('gap decision', gapDecisionId);
  if (gd.status !== 'open') throw conflict(`Gap decision ${gapDecisionId} is already ${gd.status}`);
  return gd;
}

export const slotCancel: Reducer<'slot.cancel'> = (state, a, ctx) => {
  const { state: next, gapDecisionId } = freeSlot(state, a.slotId, a.reason, ctx.now);
  return { state: next, result: { slotId: a.slotId, gapDecisionId } };
};

/**
 * Move a slot. The original becomes `moved` (opening its fill-or-nap decision). A slot
 * already `moved` by a concern outcome (`rescheduled`, L4) can still be booked at its new
 * place: then only the new slot is created.
 */
export const slotMove: Reducer<'slot.move'> = (state, a, ctx) => {
  const original = getSlot(state, a.slotId);
  const alreadyMoved = original.status === 'moved' && !!(a.toScannerId || a.toStart);
  if (alreadyMoved && state.slots.some((s) => s.patientId === original.patientId && s.id !== original.id && isBusy(s)
    && s.exam?.name === original.exam?.name && toMs(s.start) > toMs(original.start))) {
    throw conflict(`Slot ${a.slotId} has already been booked again`);
  }
  const freed = alreadyMoved ? { state, gapDecisionId: undefined } : freeSlot(state, a.slotId, 'moved', ctx.now);
  let next = freed.state;
  if (!a.toScannerId && !a.toStart) return { state: next, result: { gapDecisionId: freed.gapDecisionId } };

  const scannerId = a.toScannerId ?? original.scannerId;
  if (!next.scanners.some((s) => s.id === scannerId)) throw notFound('scanner', scannerId);
  const start = a.toStart ?? original.start;
  const id = uniqueId(slotIdFor(scannerId, start), new Set(next.slots.map((s) => s.id)));
  const moved: Slot = {
    ...original, id, scannerId, start, end: addMinutes(start, minutesBetween(original.start, original.end)),
    status: 'scheduled',
  };
  delete moved.backfilledFrom;
  next = { ...next, slots: [...next.slots, moved] };
  return { state: next, result: { slotId: id, gapDecisionId: freed.gapDecisionId } };
};

export const slotExtend: Reducer<'slot.extend'> = (state, a) => {
  const slot = getSlot(state, a.slotId);
  if (!isBusy(slot)) throw conflict(`Slot ${a.slotId} is ${slot.status}; only scheduled or running slots can be extended`);
  return {
    state: { ...state, slots: updateById(state.slots, a.slotId, (s) => ({ ...s, end: addMinutes(s.end, a.minutes) })) },
    result: { slotId: a.slotId },
  };
};

/**
 * Fill the freed time with a standby patient (§9). The start is recomputed at
 * dispatch with the engine's backfill rule (the card's `proposedStart` may be stale:
 * the card opens at 8:20, the scheduler acts at 8:26). A requested `start` is used
 * only if it is no earlier than that start, on the 5-min grid, and still ends
 * inside the gap; otherwise it is ignored.
 */
export const slotBackfill: Reducer<'slot.backfill'> = (state, a, ctx) => {
  const gd = getOpenDecision(state, a.gapDecisionId);
  const entry = state.standby.find((e) => e.patientId === a.patientId);
  if (!entry) throw notFound('standby patient', a.patientId);
  const scanner = state.scanners.find((s) => s.id === gd.scannerId);
  if (scanner && (scanner.modality !== entry.modality || !scannerMeetsNeeds(scanner, entry.needs))) {
    throw conflict(`${scanner.name} does not meet this exam's needs`);
  }

  // Fresh bounds (a neighbouring slot may have moved since the decision opened).
  const freedSlot = state.slots.find((s) => s.id === gd.freedSlotId);
  const bounds = (freedSlot && freedGapFor(state, freedSlot, ctx.now)) ?? { start: gd.start, end: gd.end };
  const fit = backfillCandidates(state, { scannerId: gd.scannerId, ...bounds }, ctx.now, resolveAssumptions(state.assumptions))
    .find((c) => c.patientId === entry.patientId);
  if (!fit) throw conflict(`The standby exam no longer fits the gap ${gd.id}`);
  let start = fit.proposedStart;
  if (a.start && toMs(a.start) >= toMs(start) && toMs(ceilToGrid(a.start)) === toMs(a.start)
    && minutesBetween(a.start, bounds.end) >= entry.durationMin) {
    start = a.start;
  }

  const id = uniqueId(`${gd.freedSlotId}-bf`, new Set(state.slots.map((s) => s.id)));
  const slot: Slot = {
    id, scannerId: gd.scannerId, kind: 'exam', patientId: entry.patientId,
    exam: { name: entry.examName, contrast: false, ...(entry.needs ? { needs: entry.needs } : {}) },
    start, end: addMinutes(start, entry.durationMin), priority: entry.priority, status: 'scheduled',
    backfilledFrom: gd.freedSlotId,
  };
  return {
    state: {
      ...state,
      slots: [...state.slots, slot],
      standby: state.standby.filter((e) => e.patientId !== a.patientId),
      gapDecisions: updateById(state.gapDecisions, gd.id, (g) => ({ ...g, status: 'filled', decidedBy: ctx.actor })),
    },
    result: { slotId: id, gapDecisionId: gd.id },
  };
};

export const gapRelease: Reducer<'gap.release'> = (state, a, ctx) => {
  const gd = getOpenDecision(state, a.gapDecisionId);
  return {
    state: {
      ...state,
      gapDecisions: updateById(state.gapDecisions, gd.id, (g) => ({ ...g, status: 'released_to_nap', decidedBy: ctx.actor })),
    },
    result: { gapDecisionId: gd.id },
  };
};

// ── Add-on routing (§7.3 STAT rule) ─────────────────────────────────────────

const RESTING_POWER = ['entering', 'napping', 'waking'];

function activeNap(state: AppState, scannerId: string): Nap | undefined {
  return state.naps.find((n) => n.scannerId === scannerId && (n.status === 'napping' || n.status === 'waking'));
}

function isResting(state: AppState, sc: Scanner): boolean {
  return RESTING_POWER.includes(sc.power.state) || !!activeNap(state, sc.id);
}

/** First time ≥ from when [t, t + durationMin) is free of busy slots on the scanner. */
function firstFreeAt(state: AppState, scannerId: string, from: ISO, durationMin: number): ISO {
  let t = from;
  for (let i = 0; i < 200; i++) {
    const hits = busyOverlaps(state, scannerId, t, addMinutes(t, durationMin));
    if (!hits.length) return t;
    t = hits.reduce((m, s) => maxISO(m, s.end), t);
  }
  return t;
}

/**
 * Route an add-on: (1) a ready scanner of that modality that meets its needs and
 * is free for the whole exam, preferring non-alwaysReady scanners so the ED CT
 * stays free; (2) else wake the napping scanner with the shortest remaining wake
 * and start at its ready time; (3) else the matching scanner that frees up first.
 */
export const slotAddon: Reducer<'slot.addon'> = (state, a, ctx) => {
  if (a.patientId && !state.patients.some((p) => p.id === a.patientId)) throw notFound('patient', a.patientId);
  const startNow = ceilToGrid(ctx.now, 1);
  let matching = state.scanners.filter((s) => s.modality === a.modality && scannerMeetsNeeds(s, a.needs));
  if (a.scannerId) {
    const target = state.scanners.find((s) => s.id === a.scannerId);
    if (!target) throw notFound('scanner', a.scannerId);
    matching = [target];
  }
  if (!matching.length) throw new DispatchError(409, `No ${a.modality} scanner meets the needs of this add-on`);

  let scannerId: string | undefined;
  let start: ISO | undefined;
  let naps = state.naps;

  const free = matching
    .filter((s) => !isResting(state, s) && !busyOverlaps(state, s.id, startNow, addMinutes(startNow, a.durationMin)).length)
    .sort((x, y) => Number(x.alwaysReady) - Number(y.alwaysReady));
  if (free.length) {
    scannerId = free[0].id;
    start = startNow;
  } else {
    const napping = matching
      .map((s) => ({ s, nap: activeNap(state, s.id) }))
      .filter((x): x is { s: Scanner; nap: Nap } => !!x.nap)
      .map(({ s, nap }) => {
        const lp = s.lowPower.find((l) => l.id === nap.lowPowerId);
        const remaining = nap.status === 'waking' ? Math.max(0, minutesBetween(ctx.now, nap.readyAt)) : (lp?.wakeMin ?? 0);
        return { s, nap, remaining };
      })
      .sort((x, y) => x.remaining - y.remaining);
    if (napping.length) {
      const { s, nap, remaining } = napping[0];
      const readyAt = nap.status === 'waking' ? nap.readyAt : addMinutes(ctx.now, remaining);
      if (nap.status === 'napping') {
        naps = updateById(naps, nap.id, (n) => ({
          ...n, status: 'waking', wakeStart: ctx.now, readyAt, reasons: [...n.reasons, 'stat_wake'],
        }));
      }
      scannerId = s.id;
      start = firstFreeAt(state, s.id, ceilToGrid(maxISO(readyAt, ctx.now), 1), a.durationMin);
    } else {
      const options = matching
        .map((s) => ({ s, t: firstFreeAt(state, s.id, startNow, a.durationMin) }))
        .sort((x, y) => toMs(x.t) - toMs(y.t) || Number(x.s.alwaysReady) - Number(y.s.alwaysReady));
      scannerId = options[0].s.id;
      start = options[0].t;
    }
  }

  const id = nextSeqId(state.slots.map((s) => s.id), 'addon', 1);
  const slot: Slot = {
    id, scannerId, kind: 'exam', ...(a.patientId ? { patientId: a.patientId } : {}),
    exam: { name: a.examName, contrast: false, ...(a.needs?.length ? { needs: a.needs } : {}) },
    start, end: addMinutes(start, a.durationMin), priority: a.priority, status: 'scheduled',
  };
  return { state: { ...state, slots: [...state.slots, slot], naps }, result: { slotId: id } };
};
