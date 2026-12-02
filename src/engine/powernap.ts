/**
 * PowerNap engine (CLAUDE.md §7.2–§7.3). Pure: state, `now` and assumptions in, results out.
 * No clock reads, no I/O. Golden tests T1–T8 live in powernap.test.ts.
 *
 * Safety first (rule 3): every time is rounded against the nap — nap start up to the next
 * whole minute, wake start down — and a nap whose wake cannot finish SAFETY_BUFFER_MIN
 * before ready-by is never offered.
 */
import {
  INPATIENT_BUSY_HOURS, NEW_GAP_MIN, OVERRUN_PRONE_CATEGORIES, QUICK_WAKE_MAX_MIN,
} from '../lib/config.ts';
import { addDays, minutesBetween, toMs } from '../lib/format.ts';
import { dateOf as localDate, hhmmOf as localHHmm, isoAt, localAt as atLocal } from './time.ts';
import { CONFIDENCES } from '../lib/types.ts';
import type { Assumptions } from '../lib/config.ts';
import type {
  AppState, Confidence, ISO, LowPowerState, Nap, NapPlan, NapRefusal, NapRefusalCode, NapStatus, PowerState,
  Scanner, ScannerProfile, Slot,
} from '../lib/types.ts';
import { busySlotsFor, findGaps, overlapsMs, scannerMeetsNeeds } from './gaps.ts';
import type { Gap } from './gaps.ts';

const MIN = 60_000;
const iso = (ms: number): ISO => isoAt(ms);
const ceilMin = (ms: number) => Math.ceil(ms / MIN) * MIN;
const floorMin = (ms: number) => Math.floor(ms / MIN) * MIN;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** Naps the technologist has acted on, or that are over. planNaps never re-plans these gaps. */
const DECIDED: ReadonlySet<NapStatus> = new Set<NapStatus>([
  'accepted', 'napping', 'waking', 'completed', 'declined', 'vetoed', 'woken_early', 'expired',
]);
/** Naps that hold the scanner out of ready now or soon. */
const ACTIVE: ReadonlySet<NapStatus> = new Set<NapStatus>(['accepted', 'napping', 'waking']);
/** Naps that count toward the daily deep-nap limit (§7.3). */
const COUNTED: ReadonlySet<NapStatus> = new Set<NapStatus>(['accepted', 'napping', 'waking', 'completed', 'woken_early']);
/** Refusals that mean "time ran out": an offer that ends this way counts as missed (expired). */
const TIME_RAN_OUT: ReadonlySet<NapRefusalCode> = new Set<NapRefusalCode>([
  'too_short', 'below_min_saving', 'deep_nap_limit', 'on_call_no_quick_state', 'low_conf_no_quick_state',
  'brief_shallower_no_quick_state',
]);
/** Reasons that mark a nap woken before its planned wake (final status `woken_early`). */
const EARLY_WAKE_REASONS = ['woken_early', 'stat_wake'];

export const napIdFor = (scannerId: string, nextSlotId: string) => `nap-${scannerId}-${nextSlotId}`;
const isDeep = (lp: { wakeMin: number }) => lp.wakeMin > QUICK_WAKE_MAX_MIN;

export interface NapOption {
  lowPowerId: string; kw: number; enterMin: number; wakeMin: number;
  napStart: ISO; wakeStart: ISO; readyAt: ISO; readyBy: ISO;
  napMin: number; savedKwh: number; feasible: boolean;
}

// ── §7.2 steps 3–5 ──────────────────────────────────────────────────────────

/** Extra setup for the next patient: resolved concerns' extraSetupMin, summed (cap applied in readyBy). */
export function extraSetupFor(state: AppState, slotId: string): number {
  let sum = 0;
  for (const c of state.concerns) {
    if (c.slotId === slotId && c.status === 'resolved' && c.resolution) sum += Math.max(0, c.resolution.extraSetupMin);
  }
  return sum;
}

const cappedExtra = (extraSetupMin: number, a: Assumptions) => Math.min(Math.max(0, extraSetupMin), a.EXTRA_SETUP_CAP_MIN);

/** §7.2 step 3: readyBy = next.start − PREP_LEAD_MIN − min(extraSetupMin, EXTRA_SETUP_CAP_MIN). */
export function readyByFor(nextStart: ISO, extraSetupMin: number, a: Assumptions): ISO {
  return iso(toMs(nextStart) - (a.PREP_LEAD_MIN + cappedExtra(extraSetupMin, a)) * MIN);
}

/**
 * §7.2 step 4, one option per low-power state. Transition minutes count at ready power.
 * readyAt = when wake finishes = readyBy − SAFETY_BUFFER_MIN (the "ready 1:45 PM" on the card).
 */
export function napOptions(
  scanner: ScannerProfile | Scanner, gapStart: ISO, nextStart: ISO, extraSetupMin: number, a: Assumptions,
): NapOption[] {
  const readyByMs = toMs(readyByFor(nextStart, extraSetupMin, a));
  const wakeDoneMs = readyByMs - a.SAFETY_BUFFER_MIN * MIN;
  const startMs = ceilMin(toMs(gapStart));
  return scanner.lowPower.map((lp) => {
    const wakeStartMs = floorMin(wakeDoneMs - lp.wakeMin * MIN);
    const napStartMs = startMs + lp.enterMin * MIN;
    const napMin = (wakeStartMs - napStartMs) / MIN;
    const savedKwh = (scanner.readyKw - lp.kw) * napMin / 60 - (lp.wakeKwh ?? 0);
    return {
      lowPowerId: lp.id, kw: lp.kw, enterMin: lp.enterMin, wakeMin: lp.wakeMin,
      napStart: iso(napStartMs), wakeStart: iso(wakeStartMs), readyAt: iso(wakeStartMs + lp.wakeMin * MIN),
      readyBy: iso(readyByMs), napMin, savedKwh,
      feasible: napMin >= a.MIN_NAP_MIN && savedKwh >= a.MIN_SAVED_KWH,
    };
  });
}

/**
 * §7.2 step 5: the feasible state with the largest saving, unless a faster-waking state
 * saves at least best × (1 − SHALLOW_PREFERENCE); then the fastest-waking such state (T8).
 */
export function pickOption(
  options: NapOption[], a: Assumptions, opts?: { quickOnly?: boolean },
): { option?: NapOption; reasons: string[] } {
  const pool = opts?.quickOnly ? options.filter((o) => !isDeep(o)) : options;
  const feasible = pool.filter((o) => o.feasible);
  if (feasible.length === 0) return { reasons: [] };
  const best = feasible.reduce((b, o) => (o.savedKwh > b.savedKwh || (o.savedKwh === b.savedKwh && o.wakeMin < b.wakeMin) ? o : b));
  const threshold = best.savedKwh * (1 - a.SHALLOW_PREFERENCE);
  const option = feasible
    .filter((o) => o.savedKwh >= threshold)
    .sort((x, y) => x.wakeMin - y.wakeMin || y.savedKwh - x.savedKwh)[0];
  let reason = 'deepest_saving';
  if (option !== best) reason = 'shallow_preferred';
  else if (pool.some((o) => !o.feasible && o.wakeMin > option.wakeMin)) reason = 'deep_infeasible';
  return { option, reasons: [reason] };
}

/**
 * §7.2 step 7: start high, drop one level per reason (L3). The inpatient rule looks at the
 * gap's start time, since planned gaps can be hours away.
 */
export function confidenceFor(state: AppState, scanner: Scanner, gap: Gap, now: ISO): { confidence: Confidence; reasons: string[] } {
  const reasons: string[] = [];
  const prev = gap.prevSlotId ? state.slots.find((s) => s.id === gap.prevSlotId) : undefined;
  const prevNotDone = prev && (prev.status === 'scheduled' || prev.status === 'arrived' || prev.status === 'in_progress');
  if (prevNotDone && state.concerns.some(
    (c) => c.slotId === prev.id && c.status !== 'resolved' && (OVERRUN_PRONE_CATEGORIES as readonly string[]).includes(c.category),
  )) reasons.push('conf_overrun_risk');
  if (scanner.tags.includes('inpatient')) {
    const hm = localHHmm(gap.start);
    if (hm >= INPATIENT_BUSY_HOURS.from && hm < INPATIENT_BUSY_HOURS.to) reasons.push('conf_inpatient_hours');
  }
  if (gap.openedAt && minutesBetween(gap.openedAt, now) < NEW_GAP_MIN) reasons.push('conf_new_gap');
  return { confidence: CONFIDENCES[Math.min(reasons.length, CONFIDENCES.length - 1)], reasons };
}

/** The interval during which the scanner is out of ready: from the gap start (or nap start, if earlier) to readyAt. */
export function napIntervalAt(nap: Nap): { from: ISO; to: ISO } {
  const from = toMs(nap.napStart) < toMs(nap.gapStart) ? nap.napStart : nap.gapStart;
  return { from, to: nap.readyAt };
}

function napIntervalMs(nap: Nap): [number, number] {
  const { from, to } = napIntervalAt(nap);
  return [toMs(from), toMs(to)];
}

/**
 * kW saved for each minute spent resting in `lp`: ready power minus the state's draw. Entering
 * and waking count at ready power (§7.2 step 4), so they save nothing. The power trace
 * (trace.ts) uses this too, so its area and realizedKwh come from one model.
 */
export function restSavingKw(scanner: Pick<ScannerProfile, 'readyKw'>, lp: Pick<LowPowerState, 'kw'>): number {
  return scanner.readyKw - lp.kw;
}

/** §7.2 step 9: saving from the minutes actually spent in the state (napStart → wokeAt). Never negative. */
export function realizedKwhFor(nap: Nap, scanner: Scanner | ScannerProfile, wokeAt: ISO): number {
  const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId);
  if (!lp) return 0;
  const minutes = Math.max(0, minutesBetween(nap.napStart, wokeAt));
  return Math.max(0, round3(restSavingKw(scanner, lp) * minutes / 60 - (lp.wakeKwh ?? 0)));
}

/**
 * When a profile's optional `wakeKwh` is drawn: evenly over the wake (wakeStart → readyAt),
 * or over its first minute for an instant wake. Epoch ms, [from, to).
 */
export function wakeDrawWindowMs(nap: Pick<Nap, 'wakeStart' | 'readyAt'>): [number, number] {
  const from = toMs(nap.wakeStart);
  return [from, Math.max(toMs(nap.readyAt), from + MIN)];
}

/**
 * kWh a nap has saved by `at`, minute by minute: its resting minutes so far (napStart → the
 * earlier of `at` and wakeStart) at `restSavingKw`, less the share of the profile's `wakeKwh`
 * drawn so far (`wakeDrawWindowMs`). Not rounded or floored. Once the wake is over it equals
 * `realizedKwhFor(nap, scanner, nap.wakeStart)` before that function's rounding and floor at 0.
 * The one rule for the elapsed part of a running nap: the /tech live counter
 * (`savedSoFarKwh` in metrics.ts) shows it and the power trace (trace.ts) draws it.
 */
export function elapsedSavingKwh(nap: Nap, scanner: Scanner | ScannerProfile, at: ISO): number {
  const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId);
  if (!lp) return 0;
  const atMs = toMs(at);
  const restMin = Math.max(0, (Math.min(atMs, toMs(nap.wakeStart)) - toMs(nap.napStart)) / MIN);
  let kwh = restSavingKw(scanner, lp) * restMin / 60;
  if (lp.wakeKwh) {
    const [from, to] = wakeDrawWindowMs(nap);
    kwh -= lp.wakeKwh * Math.min(1, Math.max(0, (atMs - from) / (to - from)));
  }
  return kwh;
}

// ── §7.3 hard constraints ───────────────────────────────────────────────────

/** Is the scanner inside an accepted / napping / waking nap at `nowMs`? */
function inNapAt(naps: Nap[], scannerId: string, nowMs: number): boolean {
  return naps.some((n) => {
    if (n.scannerId !== scannerId || !ACTIVE.has(n.status)) return false;
    const [from, to] = napIntervalMs(n);
    return from <= nowMs && nowMs < to;
  });
}

/**
 * Constraints that do not depend on the chosen state, most specific first.
 * Returns the refusal code, or undefined when the gap may be planned. The fleet rule
 * needs the whole fleet's plan and is applied in planNaps.
 */
export function validateNap(state: AppState, scanner: Scanner, gap: Gap, now: ISO): NapRefusalCode | undefined {
  if (scanner.alwaysReady) return 'always_ready';
  if (scanner.lowPower.length === 0) return 'no_low_power_states';
  const gs = toMs(gap.start);
  const ge = toMs(gap.end);
  // Fill beats nap: an open fill-or-nap decision covers this time.
  if (state.gapDecisions.some((d) => d.scannerId === scanner.id && d.status === 'open' && overlapsMs(toMs(d.start), toMs(d.end), gs, ge))) {
    return 'gap_decision_open';
  }
  // A patient for this scanner is here for a later slot: start them early instead.
  if (state.slots.some((s) => s.scannerId === scanner.id && s.status === 'arrived' && toMs(s.start) >= ge)) return 'patient_arrived';
  if (addonWaiting(state, scanner, gap, toMs(now))) return 'addon_waiting';
  return undefined;
}

/** Slots booked by `slot.addon` have ids `addon-<n>` (src/server/ids.ts nextSeqId). */
const isAddonSlot = (slot: Slot) => slot.id.startsWith('addon-');

/**
 * A STAT, or any add-on booked by `slot.addon` whatever its priority (§7.3, glossary), of
 * this modality due within 60 min sits on a scanner that is in a nap, and no other ready,
 * non-alwaysReady scanner meets its needs: keep this one ready. Seeded `urgent` exams are
 * not add-ons and do not count.
 */
function addonWaiting(state: AppState, scanner: Scanner, gap: Gap, nowMs: number): boolean {
  const byId = new Map(state.scanners.map((s) => [s.id, s]));
  return state.slots.some((stat) => {
    if (stat.priority !== 'stat' && !isAddonSlot(stat)) return false;
    if (stat.status !== 'scheduled' && stat.status !== 'arrived') return false;
    const host = byId.get(stat.scannerId);
    if (!host || host.modality !== scanner.modality) return false;
    if (toMs(stat.start) > nowMs + 60 * MIN || toMs(stat.end) <= nowMs) return false;
    if (toMs(gap.start) >= toMs(stat.end)) return false;
    if (!inNapAt(state.naps, host.id, nowMs)) return false; // its scanner is ready: nothing is waiting
    const alternative = state.scanners.some((o) => o.id !== host.id && o.id !== scanner.id && !o.alwaysReady
      && o.modality === scanner.modality && !inNapAt(state.naps, o.id, nowMs) && scannerMeetsNeeds(o, stat.exam?.needs));
    return !alternative;
  });
}

/** [from, to) pieces of an interval that fall inside the scanner's opening hours (local time). */
function openingSegments(scanner: Scanner, fromMs: number, toMsExcl: number): [number, number][] {
  const segs: [number, number][] = [];
  const last = localDate(iso(toMsExcl));
  for (let d = addDays(localDate(iso(fromMs)), -1); d <= last; d = addDays(d, 1)) {
    const open = toMs(atLocal(d, scanner.hours.open));
    const close = toMs(atLocal(d, scanner.hours.close));
    const a = Math.max(open, fromMs);
    const b = Math.min(close, toMsExcl);
    if (a < b) segs.push([a, b]);
  }
  return segs;
}

/** Intersection of interval lists (each list sorted or not; result unsorted is fine). */
function intersect(a: [number, number][], b: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a0, a1] of a) for (const [b0, b1] of b) {
    const lo = Math.max(a0, b0);
    const hi = Math.min(a1, b1);
    if (lo < hi) out.push([lo, hi]);
  }
  return out;
}

/**
 * Fleet rule (§7.3): during opening hours at least one non-alwaysReady scanner per modality
 * stays out of nap states. The candidate conflicts if, at some moment of [gap start, readyAt)
 * inside opening hours, every OTHER such scanner is inside a nap interval (an active nap in
 * state, or a nap admitted earlier in this pass). A busy slot counts as out of nap.
 */
function fleetConflict(state: AppState, scanner: Scanner, fromMs: number, toMsExcl: number, admitted: Nap[]): boolean {
  let window = openingSegments(scanner, fromMs, toMsExcl);
  if (window.length === 0) return false;
  const others = state.scanners.filter((o) => o.id !== scanner.id && o.modality === scanner.modality && !o.alwaysReady);
  for (const o of others) {
    const naps = [...state.naps.filter((n) => ACTIVE.has(n.status)), ...admitted].filter((n) => n.scannerId === o.id);
    window = intersect(window, naps.map(napIntervalMs));
    if (window.length === 0) return false;
  }
  return true;
}

// ── Planning ────────────────────────────────────────────────────────────────

interface Candidate { nap: Nap; scanner: Scanner; gap: Gap; napStartMs: number; naturalStartMs: number; incumbent: boolean }

/** Decided naps that leave the rest of their gap free: only an early wake does. */
const LEAVES_GAP_FREE: ReadonlySet<NapStatus> = new Set<NapStatus>(['woken_early']);

/**
 * The nap id for a gap, or undefined when a decided nap already covers it.
 * The base id is `nap-<scanner>-<nextSlot>`. A decided nap with that id covers the gap
 * (declined, expired, vetoed, completed, active), unless it was woken early and its
 * interval does not overlap the gap: then the rest of the gap is planned under
 * `<base>-<HHmm of that nap's readyAt>`, which is stable from tick to tick.
 */
function napIdForGap(base: string, gap: Gap, decidedById: Map<string, Nap[]>): string | undefined {
  const gs = toMs(gap.start);
  const ge = toMs(gap.end);
  let id = base;
  for (let i = 0; i < 10; i++) {
    const taken = decidedById.get(id);
    if (!taken) return id;
    const covers = taken.some((n) => {
      if (!LEAVES_GAP_FREE.has(n.status)) return true;
      const [f, t] = napIntervalMs(n);
      return overlapsMs(f, t, gs, ge);
    });
    if (covers) return undefined;
    const lastReady = taken.reduce((m, n) => Math.max(m, toMs(n.readyAt)), -Infinity);
    id = `${base}-${localHHmm(iso(lastReady)).replace(':', '')}`;
  }
  return undefined;
}

/**
 * The engine's plan for every scanner at `now`: planned naps for future gaps, offered naps
 * for gaps that have started, and a refusal ("Why not?") for every other gap. Gaps whose nap
 * the technologist already decided on (or that an active nap covers) are skipped.
 *
 * Two passes: per scanner in time order (options, confidence, deep-nap count), then the
 * fleet rule across scanners in order of nap start.
 */
export function planNaps(state: AppState, now: ISO, a: Assumptions): NapPlan {
  const nowMs = toMs(now);
  const nowIso = iso(nowMs);
  const refusals: NapRefusal[] = [];
  const candidates: Candidate[] = [];
  const decidedById = new Map<string, Nap[]>();
  for (const n of state.naps) {
    if (DECIDED.has(n.status)) decidedById.set(n.id, [...(decidedById.get(n.id) ?? []), n]);
  }
  const incumbents = new Set(state.naps.filter((n) => n.status === 'offered').map((n) => n.id));
  const shallower = new Set(state.naps.filter((n) => n.reasons.includes('brief_shallower')).map((n) => n.id));

  for (const scanner of state.scanners) {
    const gaps = findGaps(state, scanner.id, now);
    const activeHere = state.naps.filter((n) => n.scannerId === scanner.id && ACTIVE.has(n.status));
    const deepByDate = new Map<string, number>();
    for (const n of state.naps) {
      const lp = scanner.lowPower.find((l) => l.id === n.lowPowerId);
      if (n.scannerId === scanner.id && COUNTED.has(n.status) && lp && isDeep(lp)) {
        const d = localDate(n.napStart);
        deepByDate.set(d, (deepByDate.get(d) ?? 0) + 1);
      }
    }

    for (const gap of gaps) {
      const id = napIdForGap(napIdFor(scanner.id, gap.nextSlotId), gap, decidedById);
      if (!id) continue;
      const gs = toMs(gap.start);
      const ge = toMs(gap.end);
      if (activeHere.some((n) => { const [f, t] = napIntervalMs(n); return overlapsMs(f, t, gs, ge); })) continue;

      const refuse = (code: NapRefusalCode, detail?: NapRefusal['detail']) => {
        refusals.push({ scannerId: scanner.id, gapStart: gap.start, gapEnd: gap.end, nextSlotId: gap.nextSlotId, code, ...(detail ? { detail } : {}) });
      };

      const hard = validateNap(state, scanner, gap, now);
      if (hard) { refuse(hard); continue; }

      const extra = cappedExtra(extraSetupFor(state, gap.nextSlotId), a);
      const options = napOptions(scanner, gap.start, gap.end, extra, a);
      const conf = confidenceFor(state, scanner, gap, now);
      // The deep-nap budget day: an overnight gap belongs to the evening it opened (§7.3).
      const date = localDate(gap.kind === 'overnight' ? gap.naturalStart : gap.start);
      const deepUsed = deepByDate.get(date) ?? 0;

      // Restrictions to quick-wake states, in order of how they are explained.
      const restrictions: { reason: string; refusal?: NapRefusalCode }[] = [];
      if (scanner.onCall) restrictions.push({ reason: 'on_call_quick_wake_only', refusal: 'on_call_no_quick_state' });
      if (conf.confidence === 'low') restrictions.push({ reason: 'low_conf_quick_wake_only', refusal: 'low_conf_no_quick_state' });
      if (deepUsed >= scanner.maxDeepNapsPerDay) restrictions.push({ reason: 'deep_nap_limit_reached', refusal: 'deep_nap_limit' });
      if (shallower.has(id)) restrictions.push({ reason: 'brief_shallower', refusal: 'brief_shallower_no_quick_state' });
      const quickOnly = restrictions.length > 0;

      const pick = pickOption(options, a, { quickOnly });
      if (!pick.option) {
        const unrestricted = quickOnly ? pickOption(options, a) : pick;
        if (unrestricted.option) {
          // A deep state would fit, but a restriction rules it out (first one wins).
          const code = restrictions.find((r) => r.refusal)?.refusal;
          if (code) refuse(code);
        } else {
          const longEnough = options.filter((o) => o.napMin >= a.MIN_NAP_MIN);
          if (longEnough.length === 0) {
            refuse('too_short', { bestNapMin: Math.max(0, ...options.map((o) => o.napMin)) });
          } else {
            refuse('below_min_saving', { bestSavedKwh: round3(Math.max(...longEnough.map((o) => o.savedKwh))) });
          }
        }
        continue;
      }

      const option = pick.option;
      const removedStates = quickOnly && scanner.lowPower.some(isDeep);
      const reasons = [
        ...(gap.kind === 'overnight' ? ['overnight'] : []),
        ...pick.reasons,
        ...(removedStates ? restrictions.map((r) => r.reason) : []),
        ...conf.reasons,
        ...(extra > 0 ? [`extra_setup_${extra}`] : []),
      ];
      const offered = gs <= nowMs;
      const nap: Nap = {
        id, scannerId: scanner.id, lowPowerId: option.lowPowerId, kind: gap.kind,
        gapStart: gap.start, nextSlotId: gap.nextSlotId,
        napStart: option.napStart, wakeStart: option.wakeStart, readyAt: option.readyAt,
        projectedKwh: round3(option.savedKwh), confidence: conf.confidence, reasons,
        status: offered ? 'offered' : 'planned',
        ...(offered ? { offeredAt: nowIso } : {}),
      };
      if (isDeep(option)) deepByDate.set(date, deepUsed + 1);
      candidates.push({
        nap, scanner, gap, napStartMs: toMs(option.napStart), naturalStartMs: toMs(gap.naturalStart), incumbent: incumbents.has(id),
      });
    }
  }

  // Fleet rule, chronologically: earlier naps win. Ties: a card already on screen, then the
  // gap that really opened first (not a completed QA/service slot's end), then scanner id.
  candidates.sort((x, y) => x.napStartMs - y.napStartMs || Number(y.incumbent) - Number(x.incumbent)
    || x.naturalStartMs - y.naturalStartMs || x.scanner.id.localeCompare(y.scanner.id));
  const admitted: Nap[] = [];
  for (const c of candidates) {
    if (fleetConflict(state, c.scanner, toMs(c.gap.start), toMs(c.nap.readyAt), admitted)) {
      refusals.push({ scannerId: c.scanner.id, gapStart: c.gap.start, gapEnd: c.gap.end, nextSlotId: c.gap.nextSlotId, code: 'fleet_rule' });
    } else {
      admitted.push(c.nap);
    }
  }

  refusals.sort((x, y) => toMs(x.gapStart) - toMs(y.gapStart) || x.scannerId.localeCompare(y.scannerId));
  return { naps: admitted, refusals };
}

// ── Lifecycle (§7.2 steps 8–9) ──────────────────────────────────────────────

function withExtraSetupReason(reasons: string[], extra: number): string[] {
  const kept = reasons.filter((r) => !r.startsWith('extra_setup_'));
  return extra > 0 ? [...kept, `extra_setup_${extra}`] : kept;
}

function wakeNow(nap: Nap, lp: LowPowerState, nowMs: number): Nap {
  return {
    ...nap, status: 'waking', wakeStart: iso(nowMs), readyAt: iso(nowMs + lp.wakeMin * MIN),
    reasons: nap.reasons.includes('woken_early') ? nap.reasons : [...nap.reasons, 'woken_early'],
  };
}

const stayKwh = (scanner: Scanner, lp: LowPowerState, napStartMs: number, wakeStartMs: number) =>
  round3(Math.max(0, (scanner.readyKw - lp.kw) * Math.max(0, (wakeStartMs - napStartMs) / MIN) / 60 - (lp.wakeKwh ?? 0)));

/**
 * Re-validate an accepted or napping nap whose wake has not started (§7.2 step 8).
 *
 * Once the nap's interval has begun (entering, napping):
 * - a busy slot runs into the nap from before its gap (previous exam extended), or a patient
 *   for a later slot has arrived → wake now;
 * - ready-by of the next busy slot moved earlier (extra setup grew, or the slot moved) → wake
 *   moves earlier, with `readyby_moved_earlier`; if an accepted nap would then be shorter than
 *   MIN_NAP_MIN, or a napping one should already have started waking → wake now.
 *
 * An accepted nap whose interval has not begun is never woken: the scanner may still be
 * scanning. A slot running into its gap moves the gap start (and nap start) later; if the
 * same state no longer fits (MIN_NAP_MIN, MIN_SAVED_KWH), or a patient for a later slot has
 * arrived, the acceptance is dropped (undefined) and planNaps re-plans the gap under the
 * same id, or explains why not.
 *
 * A later ready-by never pushes wake later: the accepted plan stays (it is safe).
 */
function revalidate(state: AppState, nap: Nap, scanner: Scanner, lp: LowPowerState, nowMs: number, a: Assumptions): Nap | undefined {
  const busy = busySlotsFor(state.slots, scanner.id);
  const notBegun = nap.status === 'accepted' && nowMs < toMs(napIntervalAt(nap).from);
  const arrivedFor = (fromMs: number) => state.slots.some(
    (s) => s.scannerId === scanner.id && s.status === 'arrived' && toMs(s.start) >= fromMs,
  );
  let n = nap;

  if (notBegun) {
    if (arrivedFor(toMs(n.gapStart))) return undefined;
    let gs = toMs(n.gapStart);
    for (let moved = true; moved;) {
      const cover = busy.find((s) => toMs(s.start) <= gs && toMs(s.end) > gs);
      moved = cover !== undefined;
      if (cover) gs = toMs(cover.end);
    }
    if (gs !== toMs(n.gapStart)) {
      const napStartMs = Math.max(toMs(n.napStart), ceilMin(gs) + lp.enterMin * MIN);
      n = { ...n, gapStart: iso(gs), napStart: iso(napStartMs), projectedKwh: stayKwh(scanner, lp, napStartMs, toMs(n.wakeStart)) };
    }
  } else {
    const gapStartMs = toMs(n.gapStart);
    const intruding = busy.some((s) => toMs(s.start) <= gapStartMs && toMs(s.end) > gapStartMs);
    if (intruding || arrivedFor(gapStartMs)) return wakeNow(n, lp, nowMs);
  }

  const gapStartMs = toMs(n.gapStart);
  const napStartMs = toMs(n.napStart);
  const wakeMs = toMs(n.wakeStart);
  const shifted = n !== nap;
  const fits = (wakeStartMs: number, kwh: number) => (wakeStartMs - napStartMs) / MIN >= a.MIN_NAP_MIN && kwh >= a.MIN_SAVED_KWH;

  const next: Slot | undefined = busy.find((s) => toMs(s.start) > gapStartMs);
  if (!next) return !shifted || fits(wakeMs, n.projectedKwh) ? n : undefined;
  const extra = cappedExtra(extraSetupFor(state, next.id), a);
  const readyAtMs = toMs(readyByFor(next.start, extra, a)) - a.SAFETY_BUFFER_MIN * MIN;
  const newWakeMs = floorMin(readyAtMs - lp.wakeMin * MIN);
  if (newWakeMs >= wakeMs) return !shifted || fits(wakeMs, n.projectedKwh) ? n : undefined;

  if (n.status === 'accepted' && (newWakeMs - napStartMs) / MIN < a.MIN_NAP_MIN) return notBegun ? undefined : wakeNow(n, lp, nowMs);
  if (n.status === 'napping' && newWakeMs < nowMs) return wakeNow(n, lp, nowMs);

  const projectedKwh = stayKwh(scanner, lp, napStartMs, newWakeMs);
  if (shifted && !fits(newWakeMs, projectedKwh)) return undefined;
  const reasons = withExtraSetupReason(n.reasons, extra);
  return {
    ...n, nextSlotId: next.id,
    wakeStart: iso(newWakeMs), readyAt: iso(newWakeMs + lp.wakeMin * MIN),
    projectedKwh,
    reasons: reasons.includes('readyby_moved_earlier') ? reasons : [...reasons, 'readyby_moved_earlier'],
  };
}

/**
 * Advance one decided nap to `now`: re-validate, then run due transitions (catching up after
 * clock jumps). Undefined when an accepted nap for a later gap no longer fits (re-planned).
 */
function stepNap(state: AppState, nap: Nap, scanner: Scanner | undefined, nowMs: number, a: Assumptions): Nap | undefined {
  if (!ACTIVE.has(nap.status) || !scanner) return nap;
  const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId);
  if (!lp) return nap;
  let n: Nap | undefined = nap;
  if ((n.status === 'accepted' || n.status === 'napping') && nowMs < toMs(n.wakeStart)) {
    n = revalidate(state, n, scanner, lp, nowMs, a);
    if (!n) return undefined;
  }
  if (n.status === 'accepted' && nowMs >= toMs(n.napStart)) n = { ...n, status: 'napping' };
  if (n.status === 'napping' && nowMs >= toMs(n.wakeStart)) n = { ...n, status: 'waking' };
  if (n.status === 'waking' && nowMs >= toMs(n.readyAt)) {
    const early = n.reasons.some((r) => EARLY_WAKE_REASONS.includes(r));
    n = { ...n, status: early ? 'woken_early' : 'completed', realizedKwh: realizedKwhFor(n, scanner, n.wakeStart) };
  }
  return n;
}

/**
 * Merge a fresh offer with the card already on screen. While the card is younger than
 * OFFER_EXPIRES_MIN it keeps its numbers (unless ready-by moved earlier or the state changed);
 * after that it is recomputed in place and offeredAt restarts.
 */
function mergeOffer(fresh: Nap, prev: Nap | undefined, nowMs: number, a: Assumptions): Nap {
  if (fresh.status !== 'offered') return fresh;
  // First appearance: remember the opportunity as first offered (§7.2 step 9, missed kWh).
  if (prev?.status !== 'offered' || !prev.offeredAt) return { ...fresh, offeredAt: iso(nowMs), firstProjectedKwh: fresh.projectedKwh };
  const firstProjectedKwh = prev.firstProjectedKwh ?? prev.projectedKwh;
  const age = (nowMs - toMs(prev.offeredAt)) / MIN;
  if (age >= a.OFFER_EXPIRES_MIN) return { ...fresh, offeredAt: iso(nowMs), firstProjectedKwh };
  if (prev.lowPowerId === fresh.lowPowerId && toMs(prev.wakeStart) <= toMs(fresh.wakeStart)) return prev;
  return { ...fresh, offeredAt: prev.offeredAt, firstProjectedKwh };
}

/** Scanner power state at `now`, derived from naps and slots (§7.2 step 8; simulated, rule 2). */
function derivePower(state: AppState, scanner: Scanner, naps: Nap[], nowMs: number): Scanner['power'] {
  // An accepted nap for a later gap does not hold the scanner yet: it may still be scanning.
  const active = naps
    .filter((n) => n.scannerId === scanner.id && ACTIVE.has(n.status)
      && (n.status !== 'accepted' || toMs(napIntervalAt(n).from) <= nowMs))
    .sort((x, y) => toMs(x.napStart) - toMs(y.napStart))[0];
  let next: { state: PowerState; lowPowerId?: string; sinceMs: number };
  if (active) {
    const lp = scanner.lowPower.find((l) => l.id === active.lowPowerId);
    if (active.status === 'accepted') {
      // Entering since the tap (acceptedAt), or since the gap start for a nap accepted ahead of it.
      const enterFrom = active.acceptedAt ? toMs(active.acceptedAt) : toMs(active.napStart) - (lp?.enterMin ?? 0) * MIN;
      next = { state: 'entering', lowPowerId: active.lowPowerId, sinceMs: Math.max(toMs(active.gapStart), enterFrom) };
    } else if (active.status === 'napping') {
      next = { state: 'napping', lowPowerId: active.lowPowerId, sinceMs: toMs(active.napStart) };
    } else {
      next = { state: 'waking', lowPowerId: active.lowPowerId, sinceMs: toMs(active.wakeStart) };
    }
  } else {
    const scanning = state.slots.find((s) => s.scannerId === scanner.id && (s.status === 'in_progress' || s.status === 'scheduled')
      && toMs(s.start) <= nowMs && nowMs < toMs(s.end));
    if (scanning) {
      next = { state: 'scanning', sinceMs: toMs(scanning.start) };
    } else {
      let since = -Infinity;
      for (const n of naps) {
        if (n.scannerId === scanner.id && (n.status === 'completed' || n.status === 'woken_early') && toMs(n.readyAt) <= nowMs) since = Math.max(since, toMs(n.readyAt));
      }
      for (const s of state.slots) {
        if (s.scannerId === scanner.id && s.status !== 'cancelled' && s.status !== 'moved' && s.status !== 'no_show' && toMs(s.end) <= nowMs) since = Math.max(since, toMs(s.end));
      }
      next = { state: 'ready', sinceMs: Number.isFinite(since) ? since : nowMs };
    }
  }
  const prev = scanner.power;
  if (prev && prev.state === next.state && prev.lowPowerId === next.lowPowerId) return prev;
  const power: Scanner['power'] = { state: next.state, since: iso(Math.min(next.sinceMs, nowMs)) };
  if (next.lowPowerId) power.lowPowerId = next.lowPowerId;
  return power;
}

/**
 * The full nap lifecycle at `now`, applied after every action and tick:
 * decided naps advance (accepted → napping → waking → completed / woken_early) with
 * re-validation; planned and offered naps are replaced by a fresh plan (offers keep their
 * card until OFFER_EXPIRES_MIN); an offer whose time ran out becomes `expired` (missed);
 * scanner power states are derived; refusals come from the plan.
 */
export function advanceNaps(state: AppState, now: ISO, a: Assumptions): { naps: Nap[]; scanners: Scanner[]; refusals: NapRefusal[] } {
  const nowMs = toMs(now);
  const scannersById = new Map(state.scanners.map((s) => [s.id, s]));

  const decided = state.naps
    .filter((n) => n.status !== 'planned' && n.status !== 'offered')
    .map((n) => stepNap(state, n, scannersById.get(n.scannerId), nowMs, a))
    .filter((n): n is Nap => n !== undefined);
  const previous = state.naps.filter((n) => n.status === 'planned' || n.status === 'offered');

  const scanners = state.scanners.map((s) => ({ ...s, power: derivePower(state, s, decided, nowMs) }));
  const plan = planNaps({ ...state, scanners, naps: [...decided, ...previous] }, now, a);

  const prevById = new Map(previous.map((n) => [n.id, n]));
  const fresh = plan.naps.map((n) => mergeOffer(n, prevById.get(n.id), nowMs, a));
  const freshIds = new Set(fresh.map((n) => n.id));

  // Offers that disappeared: expired (missed) only if time ran out; otherwise a hard
  // constraint or a new schedule shape removed them, and nobody missed anything.
  const expired: Nap[] = [];
  for (const prev of previous) {
    if (prev.status !== 'offered' || freshIds.has(prev.id)) continue;
    const ranOut = nowMs >= toMs(prev.wakeStart) || plan.refusals.some(
      (r) => r.scannerId === prev.scannerId && r.nextSlotId === prev.nextSlotId && TIME_RAN_OUT.has(r.code),
    );
    // projectedKwh stays consistent with the record's own bounds (last refresh). The missed
    // opportunity is what was first offered: metrics read firstProjectedKwh ?? projectedKwh.
    if (ranOut) expired.push({ ...prev, status: 'expired' });
  }

  fresh.sort((x, y) => toMs(x.napStart) - toMs(y.napStart) || x.scannerId.localeCompare(y.scannerId));
  return { naps: [...decided, ...expired, ...fresh], scanners, refusals: plan.refusals };
}
