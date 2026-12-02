/**
 * Metrics (CLAUDE.md §12, rule 7). Workstream D. Pure: state and assumptions in, numbers out.
 * Every figure on /impact, in the weekly summary and in the live nap counter comes from here.
 *
 * House rules this file keeps:
 * - Realized, in progress, planned and missed kWh are separate numbers and are never added
 *   together. Realized = `completed` and `woken_early` naps only.
 * - Missed opportunity = expired offers and non-exempt declines (§7.2 step 9). Exempt declines
 *   (`EXEMPT_DECLINE_REASONS`) and vetoed naps count as neither realized nor missed.
 * - A nap belongs to the local date its gap started (`gapStart`). The seeded history counts
 *   each day's overnight nap on the evening it starts, so last night's tuck-in (which ends
 *   this morning) is already in yesterday's history and is not counted again today.
 * - Nulls mean "no data yet", never zero, so the page can say "—" instead of a fake 0%.
 */
import { CO2_FACTOR_AVOIDED, CO2_FACTOR_USED, type Assumptions } from '../lib/config.ts';
import { minutesBetween, toMs } from '../lib/format.ts';
import {
  EXEMPT_DECLINE_REASONS, type AppState, type Concern, type ConcernCategory, type DaySummary, type ISO, type Nap,
  type NapStatus, type Scanner, type ScannerProfile, type Slot,
} from '../lib/types.ts';
import { elapsedSavingKwh } from './powernap.ts';
import { dateOf } from './time.ts';

// ── Nap classification ──────────────────────────────────────────────────────

/** Naps whose saving is real: the scanner rested and woke (§12). */
export const REALIZED_NAP_STATUSES = ['completed', 'woken_early'] as const satisfies readonly NapStatus[];
/** The technologist said yes and the nap has not finished: still a projection. */
export const IN_PROGRESS_NAP_STATUSES = ['accepted', 'napping', 'waking'] as const satisfies readonly NapStatus[];
/** The engine's plan or an open card: a projection nobody has accepted yet. */
export const PLANNED_NAP_STATUSES = ['planned', 'offered'] as const satisfies readonly NapStatus[];

const has = <T extends string>(list: readonly T[], v: string): v is T => (list as readonly string[]).includes(v);

/** The local date a nap counts toward: the date its gap started. */
export function napDate(nap: Nap): string {
  return dateOf(nap.gapStart);
}

/** kWh this nap actually saved (0 unless it is completed or woken early). */
export function napRealizedKwh(nap: Nap): number {
  return has(REALIZED_NAP_STATUSES, nap.status) ? nap.realizedKwh ?? 0 : 0;
}

/**
 * kWh this nap counts as missed opportunity: an expired offer, or a decline whose reason is
 * not exempt (a decline with no reason counts as missed). Uses the saving first offered
 * (`firstProjectedKwh`), because later refreshes shrink `projectedKwh` as the gap runs out.
 */
export function napMissedKwh(nap: Nap): number {
  const offered = nap.firstProjectedKwh ?? nap.projectedKwh;
  if (nap.status === 'expired') return offered;
  if (nap.status === 'declined') {
    return nap.declineReason && has(EXEMPT_DECLINE_REASONS, nap.declineReason) ? 0 : offered;
  }
  return 0;
}

/**
 * Live counter for the tech console (Juhi's /tech): kWh saved so far by a nap that is
 * resting or waking. It uses `elapsedSavingKwh` (powernap.ts), the same minute-by-minute rule
 * the power trace draws, so the counter and the trace agree, and once the wake is over it
 * reaches the `realizedKwh` booked when the nap ends (same rounding, never negative). A
 * profile's `wakeKwh` is taken off as the wake draws it, not before. A finished nap returns
 * its realized kWh.
 */
export function savedSoFarKwh(nap: Nap, scanner: Scanner | ScannerProfile, now: ISO): number {
  if (has(REALIZED_NAP_STATUSES, nap.status)) return nap.realizedKwh ?? 0;
  if (nap.status !== 'napping' && nap.status !== 'waking') return 0;
  return Math.max(0, Math.round(elapsedSavingKwh(nap, scanner, now) * 1000) / 1000);
}

// ── Energy, cost, carbon ────────────────────────────────────────────────────

export interface EnergyTotals {
  /** Completed and woken-early naps. The only number that may be called "saved". */
  realizedKwh: number;
  /** Accepted, napping or waking naps at their projected saving. A projection. */
  inProgressKwh: number;
  /** Planned naps and open cards at their projected saving. A projection. */
  plannedKwh: number;
  /** Expired offers and non-exempt declines. */
  missedKwh: number;
}

/** Energy totals over `naps` (filter them first, e.g. with `napsOn`). */
export function energyTotals(naps: readonly Nap[]): EnergyTotals {
  const out: EnergyTotals = { realizedKwh: 0, inProgressKwh: 0, plannedKwh: 0, missedKwh: 0 };
  for (const n of naps) {
    out.realizedKwh += napRealizedKwh(n);
    out.missedKwh += napMissedKwh(n);
    if (has(IN_PROGRESS_NAP_STATUSES, n.status)) out.inProgressKwh += n.projectedKwh;
    else if (has(PLANNED_NAP_STATUSES, n.status)) out.plannedKwh += n.projectedKwh;
  }
  return out;
}

/** Naps that count toward local date `date`. */
export function napsOn(state: AppState, date: string): Nap[] {
  return state.naps.filter((n) => napDate(n) === date);
}

/** Dollars for `kwh` at the electricity price in use. */
export function costUsd(kwh: number, a: Assumptions): number {
  return kwh * a.ELECTRICITY_USD_PER_KWH;
}

/** kg CO2 for `kwh` at the grid factor in use. */
export function co2Kg(kwh: number, a: Assumptions): number {
  return kwh * a.GRID_KG_CO2_PER_KWH;
}

export interface Co2Factor { kgPerKwh: number; label: string }

/** The CO2 factor in use and its label. §12: always say which one is shown. */
export function co2Factor(a: Assumptions): Co2Factor {
  const f = a.GRID_KG_CO2_PER_KWH;
  if (f === CO2_FACTOR_USED) return { kgPerKwh: f, label: 'EPA eGRID 2022, electricity used' };
  if (f === CO2_FACTOR_AVOIDED) return { kgPerKwh: f, label: 'EPA eGRID 2022, electricity avoided' };
  return { kgPerKwh: f, label: 'custom factor set on About' };
}

export interface Money { kwh: number; usd: number; kgCo2: number }

/** kWh with its dollars and CO2, for one counter. */
export function withCostAndCarbon(kwh: number, a: Assumptions): Money {
  return { kwh, usd: costUsd(kwh, a), kgCo2: co2Kg(kwh, a) };
}

// ── Per scanner and the leaderboard ─────────────────────────────────────────

export type ScannerEnergy = DaySummary['perScanner'][number];

/** Realized and missed kWh per scanner from `naps`, one row per scanner, in fleet order. */
export function perScannerEnergy(scanners: readonly Pick<Scanner, 'id'>[], naps: readonly Nap[]): ScannerEnergy[] {
  return scanners.map((sc) => {
    const mine = naps.filter((n) => n.scannerId === sc.id);
    const t = energyTotals(mine);
    return { scannerId: sc.id, realizedKwh: t.realizedKwh, missedKwh: t.missedKwh };
  });
}

/** Adds up per-scanner rows from several days (rows for the same scanner are summed). */
export function sumPerScanner(days: readonly (readonly ScannerEnergy[])[]): ScannerEnergy[] {
  const by = new Map<string, ScannerEnergy>();
  for (const rows of days) {
    for (const r of rows) {
      const cur = by.get(r.scannerId) ?? { scannerId: r.scannerId, realizedKwh: 0, missedKwh: 0 };
      by.set(r.scannerId, { scannerId: r.scannerId, realizedKwh: cur.realizedKwh + r.realizedKwh, missedKwh: cur.missedKwh + r.missedKwh });
    }
  }
  return [...by.values()];
}

/** realized ÷ (realized + missed), 0–1, or null when the scanner had no opportunity at all. */
export function captureRate(realizedKwh: number, missedKwh: number): number | null {
  const total = realizedKwh + missedKwh;
  return total > 0 ? realizedKwh / total : null;
}

export interface LeaderboardRow {
  scannerId: string; name: string;
  realizedKwh: number; missedKwh: number;
  /** 0–1, or null with no opportunity. Always null for an exempt scanner. */
  captureRate: number | null;
  /** `alwaysReady` (the ED CT): listed as "always ready — exempt", never ranked. */
  exempt: boolean;
  /** 1-based rank among non-exempt scanners; undefined for exempt ones. */
  rank?: number;
}

/**
 * Scanner leaderboard (§12): ranked by capture rate, which is fair to busy scanners, with
 * kWh beside it. Ties: more realized kWh, then scanner id. Scanners with no opportunity
 * come after ranked ones; exempt scanners come last. Ranks scanners, never people.
 */
export function scannerLeaderboard(
  scanners: readonly Pick<Scanner, 'id' | 'name' | 'alwaysReady'>[], rows: readonly ScannerEnergy[],
): LeaderboardRow[] {
  const byId = new Map(rows.map((r) => [r.scannerId, r]));
  const all: LeaderboardRow[] = scanners.map((sc) => {
    const r = byId.get(sc.id) ?? { scannerId: sc.id, realizedKwh: 0, missedKwh: 0 };
    return {
      scannerId: sc.id, name: sc.name, realizedKwh: r.realizedKwh, missedKwh: r.missedKwh,
      captureRate: sc.alwaysReady ? null : captureRate(r.realizedKwh, r.missedKwh),
      exempt: sc.alwaysReady,
    };
  });
  const group = (r: LeaderboardRow) => (r.exempt ? 2 : r.captureRate === null ? 1 : 0);
  all.sort((x, y) => group(x) - group(y)
    || (y.captureRate ?? 0) - (x.captureRate ?? 0)
    || y.realizedKwh - x.realizedKwh
    || x.scannerId.localeCompare(y.scannerId));
  let rank = 0;
  return all.map((r) => (r.exempt ? r : { ...r, rank: ++rank }));
}

// ── Care: slots and concerns ────────────────────────────────────────────────

const FREED_SLOT_STATUSES = ['cancelled', 'moved', 'no_show'] as const satisfies readonly Slot['status'][];

/** Slots that start on local date `date`. */
export function slotsOn(state: AppState, date: string): Slot[] {
  return state.slots.filter((s) => dateOf(s.start) === date);
}

export interface SlotsRescued {
  /** Freed slots that were backfilled from the standby list and are still booked. */
  count: number;
  /** Exam minutes of those slots ("scanner-minutes recovered"). */
  minutes: number;
  /**
   * Dollar value, only when a sourced SLOT_VALUE_USD is passed in (§12). The engine never
   * reads env: the caller passes `slotValueUsd()` from src/lib/config.ts on the server.
   */
  usd?: number;
}

export function slotsRescued(slots: readonly Slot[], slotValueUsd?: number): SlotsRescued {
  const rescued = slots.filter((s) => s.backfilledFrom && !has(FREED_SLOT_STATUSES, s.status));
  const minutes = rescued.reduce((m, s) => m + minutesBetween(s.start, s.end), 0);
  return {
    count: rescued.length, minutes,
    ...(slotValueUsd !== undefined ? { usd: rescued.length * slotValueUsd } : {}),
  };
}

/** Concerns attached to `slots` (by slot id). */
export function concernsOnSlots(state: AppState, slots: readonly Slot[]): Concern[] {
  const ids = new Set(slots.map((s) => s.id));
  return state.concerns.filter((c) => ids.has(c.slotId));
}

export interface Ratio { count: number; total: number; pct: number | null }

const pct = (count: number, total: number): number | null => (total > 0 ? Math.round((count / total) * 100) : null);

/**
 * Resolved before arrival (§12): of the concerns on completed slots, the share resolved
 * before the slot's start. Null until a slot with concerns has been completed.
 */
export function resolvedBeforeArrival(state: AppState, slots: readonly Slot[]): Ratio {
  const done = slots.filter((s) => s.status === 'completed');
  const start = new Map(done.map((s) => [s.id, toMs(s.start)]));
  const concerns = state.concerns.filter((c) => start.has(c.slotId));
  const count = concerns.filter((c) => c.resolution && toMs(c.resolution.at) < start.get(c.slotId)!).length;
  return { count, total: concerns.length, pct: pct(count, concerns.length) };
}

/** Median minutes from submit (`createdAt`) to first assignment (`assignedAt`), whole minutes, or null. */
export function medianMinToOwner(concerns: readonly Concern[]): number | null {
  const mins = concerns
    .filter((c) => c.assignedAt)
    .map((c) => Math.max(0, minutesBetween(c.createdAt, c.assignedAt!)))
    .sort((a, b) => a - b);
  if (!mins.length) return null;
  const mid = Math.floor(mins.length / 2);
  return Math.round(mins.length % 2 ? mins[mid] : (mins[mid - 1] + mins[mid]) / 2);
}

/** Share of feedback taps that were "helpful", 0–100, or null with no feedback. */
export function feedbackHelpfulPct(concerns: readonly Concern[]): number | null {
  const rated = concerns.filter((c) => c.feedback);
  return pct(rated.filter((c) => c.feedback!.helpful).length, rated.length);
}

export function concernsByCategory(concerns: readonly Concern[]): Partial<Record<ConcernCategory, number>> {
  const out: Partial<Record<ConcernCategory, number>> = {};
  for (const c of concerns) out[c.category] = (out[c.category] ?? 0) + 1;
  return out;
}

// ── Safety: the "0 patient delays" counter ──────────────────────────────────

const RESTING_POWER = new Set<Scanner['power']['state']>(['entering', 'napping', 'waking']);
const DECIDED_NAP_STATUSES = new Set<NapStatus>([...IN_PROGRESS_NAP_STATUSES, ...REALIZED_NAP_STATUSES]);

/**
 * Patient delays caused by PowerNap (§12, must be 0). Slots carry no actual start time, so
 * this is the best check state allows, and the count is the union of two tests:
 * 1. A nap the technologist accepted whose wake-up finishes after its next exam starts.
 * 2. Right now, an exam that is due while its scanner is entering, napping or waking
 *    (the same check the autoplay test runs every sim minute).
 * Returns the ids of the affected exam slots.
 */
export function napCausedDelays(state: AppState): string[] {
  const slotById = new Map(state.slots.map((s) => [s.id, s]));
  const isLiveExam = (s: Slot | undefined): s is Slot =>
    !!s && s.kind === 'exam' && !!s.patientId && !has(FREED_SLOT_STATUSES, s.status);
  const out = new Set<string>();
  for (const n of state.naps) {
    if (!DECIDED_NAP_STATUSES.has(n.status) || !n.nextSlotId) continue;
    const next = slotById.get(n.nextSlotId);
    if (isLiveExam(next) && toMs(n.readyAt) > toMs(next.start)) out.add(next.id);
  }
  const now = toMs(state.clock.now);
  const power = new Map(state.scanners.map((sc) => [sc.id, sc.power.state]));
  for (const s of state.slots) {
    if (!isLiveExam(s) || s.status === 'completed') continue;
    if (toMs(s.start) > now || now >= toMs(s.end)) continue;
    if (RESTING_POWER.has(power.get(s.scannerId)!)) out.add(s.id);
  }
  return [...out].sort();
}

// ── Days, the week and the /impact snapshot ─────────────────────────────────

/**
 * One day of trends: a seeded history day, or today derived from state. Today's care
 * numbers are null until there is data (a history day always has them).
 */
export interface TrendDay {
  date: string;
  /** True for today: the day is still running. */
  partial: boolean;
  slotsRescued: number;
  resolvedBeforeArrivalPct: number | null;
  medianMinToOwner: number | null;
  perScanner: ScannerEnergy[];
  concernsByCategory: Partial<Record<ConcernCategory, number>>;
  feedbackHelpfulPct: number | null;
}

/** Today (the sim clock's local date) in the same shape as a history day. */
export function todaySummary(state: AppState): TrendDay {
  const date = dateOf(state.clock.now);
  const slots = slotsOn(state, date);
  const concerns = concernsOnSlots(state, slots);
  return {
    date, partial: true,
    slotsRescued: slotsRescued(slots).count,
    resolvedBeforeArrivalPct: resolvedBeforeArrival(state, slots).pct,
    medianMinToOwner: medianMinToOwner(concerns),
    perScanner: perScannerEnergy(state.scanners, napsOn(state, date)),
    concernsByCategory: concernsByCategory(concerns),
    feedbackHelpfulPct: feedbackHelpfulPct(concerns),
  };
}

function fromHistory(d: DaySummary): TrendDay {
  return {
    date: d.date, partial: false, slotsRescued: d.slotsRescued,
    resolvedBeforeArrivalPct: d.resolvedBeforeArrivalPct, medianMinToOwner: d.medianMinToOwner,
    perScanner: d.perScanner, concernsByCategory: d.concernsByCategory,
    feedbackHelpfulPct: d.feedbackHelpfulPct ?? null,
  };
}

/**
 * The last `n` days, oldest first: today plus the `n − 1` most recent history days before it
 * (§8.5). `state.history` is empty unless it was fetched with `include: ['history']`.
 */
export function lastDays(state: AppState, n = 7): TrendDay[] {
  const today = todaySummary(state);
  const before = state.history
    .filter((d) => d.date < today.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  const past = (n > 1 ? before.slice(-(n - 1)) : []).map(fromHistory);
  return [...past, today];
}

/** The `n` categories with the most concerns over `days` (ties: category name), for prep suggestions. */
export function topCategories(days: readonly TrendDay[], n = 3): { category: ConcernCategory; count: number }[] {
  const sum = new Map<ConcernCategory, number>();
  for (const d of days) {
    for (const [cat, count] of Object.entries(d.concernsByCategory) as [ConcernCategory, number][]) {
      sum.set(cat, (sum.get(cat) ?? 0) + count);
    }
  }
  return [...sum.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))
    .slice(0, n);
}

export interface ImpactSnapshot {
  date: string;
  co2Factor: Co2Factor;
  today: {
    energy: EnergyTotals;
    /** Realized kWh with its dollars and CO2. The only "saved" counter. */
    saved: Money;
    slotsRescued: SlotsRescued;
    resolvedBeforeArrival: Ratio;
    medianMinToOwner: number | null;
    feedbackHelpfulPct: number | null;
    /** Slot ids; the counter shows the length, and it must be 0. */
    napCausedDelays: string[];
    leaderboard: LeaderboardRow[];
  };
  week: {
    days: TrendDay[];
    saved: Money;
    missedKwh: number;
    slotsRescued: number;
    leaderboard: LeaderboardRow[];
    topCategories: { category: ConcernCategory; count: number }[];
  };
}

/**
 * Everything /impact shows, in one object. `slotValueUsd` is optional and only set from a
 * sourced number (pass `slotValueUsd()` from src/lib/config.ts on the server).
 */
export function impactSnapshot(state: AppState, a: Assumptions, slotValueUsd?: number): ImpactSnapshot {
  const date = dateOf(state.clock.now);
  const slots = slotsOn(state, date);
  const concerns = concernsOnSlots(state, slots);
  const naps = napsOn(state, date);
  const energy = energyTotals(naps);
  const todayRows = perScannerEnergy(state.scanners, naps);

  const days = lastDays(state);
  const weekRows = sumPerScanner(days.map((d) => d.perScanner));
  const weekRealized = weekRows.reduce((s, r) => s + r.realizedKwh, 0);
  const weekMissed = weekRows.reduce((s, r) => s + r.missedKwh, 0);

  return {
    date,
    co2Factor: co2Factor(a),
    today: {
      energy,
      saved: withCostAndCarbon(energy.realizedKwh, a),
      slotsRescued: slotsRescued(slots, slotValueUsd),
      resolvedBeforeArrival: resolvedBeforeArrival(state, slots),
      medianMinToOwner: medianMinToOwner(concerns),
      feedbackHelpfulPct: feedbackHelpfulPct(concerns),
      napCausedDelays: napCausedDelays(state),
      leaderboard: scannerLeaderboard(state.scanners, todayRows),
    },
    week: {
      days,
      saved: withCostAndCarbon(weekRealized, a),
      missedKwh: weekMissed,
      slotsRescued: days.reduce((s, d) => s + d.slotsRescued, 0),
      leaderboard: scannerLeaderboard(state.scanners, weekRows),
      topCategories: topCategories(days),
    },
  };
}

/** Mean of the non-null values, rounded to a whole number, or null when there are none (7-day care averages). */
export function meanOf(values: readonly (number | null)[]): number | null {
  const v = values.filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null;
}

// ── What-if projection (§12, P1-17) ─────────────────────────────────────────

/** Inputs of the what-if: scanners × naps per day × average saving × days per year. */
export interface WhatIfInput { scanners: number; napsPerDay: number; kwhPerNap: number; daysPerYear: number }

/** Allowed ranges for the what-if inputs (a department up to a large health system). */
export const WHAT_IF_BOUNDS: Record<keyof WhatIfInput, { min: number; max: number; step: number }> = {
  scanners: { min: 1, max: 200, step: 1 },
  napsPerDay: { min: 0, max: 10, step: 0.5 },
  kwhPerNap: { min: 0, max: 200, step: 0.1 },
  daysPerYear: { min: 1, max: 366, step: 1 },
};

/** Naps per scanner per day assumed by default: one daytime gap and one overnight tuck-in. */
export const DEFAULT_NAPS_PER_DAY = 2;

export interface WhatIfDefaults extends WhatIfInput {
  /** Where kwhPerNap came from: full days of history in the 7-day window, and their average. */
  basis: { days: number; scanners: number; kwhPerScannerDay: number };
}

/**
 * Defaults from the data: scanners that can rest (not always-ready), and the average saving per
 * nap implied by the full days in the 7-day window (today is partial, so it is left out):
 * realized kWh ÷ (scanners × days) ÷ DEFAULT_NAPS_PER_DAY. 365 days, because scanners rest
 * nights and weekends too and the history includes weekends.
 */
export function whatIfDefaults(state: AppState): WhatIfDefaults {
  const scanners = state.scanners.filter((s) => !s.alwaysReady).length;
  const full = lastDays(state).filter((d) => !d.partial);
  const kwh = full.reduce((s, d) => s + d.perScanner.reduce((t, r) => t + r.realizedKwh, 0), 0);
  const kwhPerScannerDay = full.length && scanners ? kwh / (full.length * scanners) : 0;
  return {
    scanners, napsPerDay: DEFAULT_NAPS_PER_DAY, daysPerYear: 365,
    kwhPerNap: Math.round((kwhPerScannerDay / DEFAULT_NAPS_PER_DAY) * 10) / 10,
    basis: { days: full.length, scanners, kwhPerScannerDay },
  };
}

export interface WhatIfResult extends Money {
  /** Dollars per scanner per year, to compare with the published per-MRI range. */
  usdPerScanner: number;
}

/** A projection, never a measurement: scanners × naps per day × kWh per nap × days per year. */
export function whatIf(input: WhatIfInput, a: Assumptions): WhatIfResult {
  const kwh = input.scanners * input.napsPerDay * input.kwhPerNap * input.daysPerYear;
  const m = withCostAndCarbon(kwh, a);
  return { ...m, usdPerScanner: input.scanners > 0 ? m.usd / input.scanners : 0 };
}
