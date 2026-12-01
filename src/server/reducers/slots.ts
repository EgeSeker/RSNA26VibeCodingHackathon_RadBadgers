/**
 * Schedule reducers: cancel, move, extend, backfill, add-on, and the fill-or-nap
 * decision (L4, CLAUDE.md §9). Pure: (state, action, ctx) → new state.
 */
import { resolveAssumptions } from '@/lib/config';
import { addMinutes, maxISO, minutesBetween, toMs } from '@/lib/format';
import type { AppState, GapDecision, ISO, Nap, Scanner, Slot } from '@/lib/types';
import { DispatchError, conflict, notFound } from '../errors';
import { backfillCandidates } from '@/engine/backfill';
import { napIntervalAt } from '@/engine/powernap';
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
 * place: then only the new slot is created. The new place must be on a scanner of the
 * same modality, start no earlier than now, and not overlap a busy slot (409).
 * Resolved concerns follow the exam to the new slot, so their extra setup still moves
 * wake earlier (L2) and the tech heads-up still lists them (L6).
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
  const scanner = next.scanners.find((s) => s.id === scannerId);
  if (!scanner) throw notFound('scanner', scannerId);
  const from = next.scanners.find((s) => s.id === original.scannerId);
  if (from && from.modality !== scanner.modality) throw conflict(`${scanner.name} is not a ${from.modality} scanner`);
  const start = a.toStart ?? original.start;
  const end = addMinutes(start, minutesBetween(original.start, original.end));
  if (toMs(start) < toMs(ctx.now)) throw conflict(`Slot ${a.slotId} cannot be moved to a start in the past`);
  const clash = busyOverlaps(next, scannerId, start, end)[0];
  if (clash) throw conflict(`${scanner.name} is already booked then (slot ${clash.id})`);

  const id = uniqueId(slotIdFor(scannerId, start), new Set(next.slots.map((s) => s.id)));
  const moved: Slot = { ...original, id, scannerId, start, end, status: 'scheduled' };
  delete moved.backfilledFrom;
  next = {
    ...next,
    slots: [...next.slots, moved],
    concerns: next.concerns.map((c) => (c.slotId === original.id && c.status === 'resolved' ? { ...c, slotId: id } : c)),
  };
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

/**
 * The nap that holds the scanner out of ready at `nowMs`: napping or waking, or
 * accepted with its interval already begun (the scanner is entering the state; the
 * same test the engine's derivePower uses).
 */
function activeNap(state: AppState, scannerId: string, nowMs: number): Nap | undefined {
  return state.naps.find((n) => n.scannerId === scannerId && (
    n.status === 'napping' || n.status === 'waking'
    || (n.status === 'accepted' && toMs(napIntervalAt(n).from) <= nowMs)));
}

/** First time >= from when [t, t + durationMin) is free of busy slots on the scanner. */
function firstFreeAt(state: AppState, scannerId: string, from: ISO, durationMin: number): ISO {
  let t = from;
  for (let i = 0; i < 200; i++) {
    const hits = busyOverlaps(state, scannerId, t, addMinutes(t, durationMin));
    if (!hits.length) return t;
    t = hits.reduce((m, s) => maxISO(m, s.end), t);
  }
  return t;
}

interface AddonOption { s: Scanner; start: ISO; nap?: Nap; wake: boolean; readyAt: ISO }

/** When `s` could start this add-on: its real ready time (after any wake-up), then its first free time. */
function addonOption(state: AppState, s: Scanner, now: ISO, durationMin: number): AddonOption {
  const nap = activeNap(state, s.id, toMs(now));
  let readyAt = now;
  if (nap) {
    const lp = s.lowPower.find((l) => l.id === nap.lowPowerId);
    readyAt = nap.status === 'waking' ? maxISO(nap.readyAt, now) : addMinutes(now, lp?.wakeMin ?? 0);
  }
  const start = firstFreeAt(state, s.id, ceilToGrid(readyAt, 1), durationMin);
  // A wake-up is needed only if the exam would start before the nap ends on its own.
  const wake = !!nap && nap.status !== 'waking' && toMs(start) < toMs(nap.readyAt);
  return { s, start, nap, wake, readyAt };
}

/**
 * Route an add-on (§7.3 STAT rule, rule 3). For every scanner of that modality that
 * meets its needs, compute the real ready time (now if ready; readyAt if already
 * waking; now + wakeMin if napping or entering an accepted nap) and the first free
 * start at or after it. Pick the earliest start; on a tie prefer a scanner that needs
 * no wake-up, then a non-alwaysReady one (the ED CT stays free). Only the chosen
 * scanner's nap is woken (reason `stat_wake`), and the result names it (`napId`) so
 * the UI can show the wake ETA. A targeted scanner must match modality and needs (409).
 */
export const slotAddon: Reducer<'slot.addon'> = (state, a, ctx) => {
  if (a.patientId && !state.patients.some((p) => p.id === a.patientId)) throw notFound('patient', a.patientId);
  let matching = state.scanners.filter((s) => s.modality === a.modality && scannerMeetsNeeds(s, a.needs));
  if (a.scannerId) {
    const target = state.scanners.find((s) => s.id === a.scannerId);
    if (!target) throw notFound('scanner', a.scannerId);
    if (target.modality !== a.modality) throw conflict(`${target.name} is not a ${a.modality} scanner`);
    if (!scannerMeetsNeeds(target, a.needs)) throw conflict(`${target.name} does not meet this add-on's needs`);
    matching = [target];
  }
  if (!matching.length) throw new DispatchError(409, `No ${a.modality} scanner meets the needs of this add-on`);

  const best = matching
    .map((s) => addonOption(state, s, ctx.now, a.durationMin))
    .sort((x, y) => toMs(x.start) - toMs(y.start) || Number(x.wake) - Number(y.wake)
      || Number(x.s.alwaysReady) - Number(y.s.alwaysReady))[0];

  let naps = state.naps;
  let napId: string | undefined;
  if (best.wake && best.nap) {
    napId = best.nap.id;
    naps = updateById(naps, best.nap.id, (n) => ({
      ...n, status: 'waking', wakeStart: ctx.now, readyAt: best.readyAt,
      reasons: n.reasons.includes('stat_wake') ? n.reasons : [...n.reasons, 'stat_wake'],
    }));
  }

  const id = nextSeqId(state.slots.map((s) => s.id), 'addon', 1);
  const slot: Slot = {
    id, scannerId: best.s.id, kind: 'exam', ...(a.patientId ? { patientId: a.patientId } : {}),
    exam: { name: a.examName, contrast: false, ...(a.needs?.length ? { needs: a.needs } : {}) },
    start: best.start, end: addMinutes(best.start, a.durationMin), priority: a.priority, status: 'scheduled',
  };
  return {
    state: { ...state, slots: [...state.slots, slot], naps },
    result: { slotId: id, ...(napId ? { napId } : {}) },
  };
};
