/**
 * Power trace per scanner (CLAUDE.md §14 P1-16): for one scanner and one local day, the
 * ready-power baseline against the simulated draw, one point per minute, with the saving
 * between them split into realized and projected (rule 7). Pure: state in, numbers out.
 *
 * One model, one source. A nap draws its low-power state's kW only while resting
 * (napStart → wakeStart); entering and waking count at ready power, exactly as
 * `realizedKwhFor` in powernap.ts books a nap, and the saving rate is the same
 * `restSavingKw`. A profile's optional `wakeKwh` is charged as extra draw during the wake
 * (`wakeDrawWindowMs`). So a finished nap's area here equals its `realizedKwh` (trace.test.ts
 * checks it), with one documented difference: `realizedKwhFor` floors a nap at 0 and rounds to
 * 3 decimals, the trace does neither. The elapsed part of a running nap follows the same rule
 * as `elapsedSavingKwh`, which the /tech live counter shows, so the two always agree.
 *
 * Why one point per minute: every engine time sits on a whole minute (nap start rounded up,
 * wake start down, slots on 5-minute marks), so minute bins are exact. Five-minute bins would
 * smear a 1–3 minute enter and cut a 14-minute eco nap (T3) at the wrong place. A day is
 * 1,440 points (1,380 or 1,500 on a DST day), cheap to compute and to draw. The one bin that
 * is not exact is the minute holding `now`, when the clock stands between minutes: it carries
 * the minute's average, split between realized and projected, so areas still add up.
 *
 * Realized vs projected (rule 7). A minute's saving is realized once it has happened in a nap
 * that rested: finished naps (`completed`, `woken_early`) and the elapsed part of one that is
 * `napping` or `waking` now. Saving still ahead is projected, in the same two buckets as
 * metrics.ts: in progress (the rest of a running nap, and `accepted` naps) and planned
 * (`planned` naps and `offered` cards). The past part of a plan or card never happened (the
 * scanner stayed ready), and declined, expired and vetoed naps never rested at all.
 *
 * The day is local midnight to midnight in DEMO_TZ. A nap that crosses midnight (the overnight
 * tuck-in) is split between the two days by the minute. Note that metrics.ts books a whole nap
 * on the date it began (`napDate`), once it has ended, so a day's trace area and /impact's
 * "Energy saved today" differ by exactly those split parts and by the elapsed part of a nap
 * still resting. The area is therefore never called "saved today" on screen; `countsOn` and
 * `readyAt` on each nap let a screen say where each part is booked.
 */
import { addDays, toMs } from '../lib/format.ts';
import type { AppState, ISO, Nap, NapStatus, Slot } from '../lib/types.ts';
import { napDate } from './metrics.ts';
import { restSavingKw, wakeDrawWindowMs } from './powernap.ts';
import { dateOf, isoAt, localAt } from './time.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Minutes per trace point. */
export const TRACE_STEP_MIN = 1;

/** What the scanner is doing in a minute (simulated; rule 2). */
export type TracePhase = 'ready' | 'scanning' | 'entering' | 'resting' | 'waking';

/** Where a minute's saving goes: it happened, or it is still a projection (metrics.ts buckets). */
export type SavingBucket = 'realized' | 'inProgress' | 'planned';

export interface TracePoint {
  /** Start of the minute, epoch ms. The point stands for [ms, ms + 1 min). */
  ms: number;
  /** What the scanner would draw with no naps: readyKw, or scanKw during a slot. */
  baselineKw: number;
  /** Simulated draw: the baseline minus every saving in this minute, realized or projected. */
  actualKw: number;
  /** Average kW saved in this minute that has already happened. */
  realizedKw: number;
  /** Average kW saved in this minute that is still ahead (in progress or planned). */
  projectedKw: number;
  /** At the start of the minute. Before `now` it is what happened; after, what is planned. */
  phase: TracePhase;
  /** The nap the minute belongs to while entering, resting or waking. */
  napId?: string;
  lowPowerId?: string;
}

export interface TraceNap {
  napId: string;
  status: NapStatus;
  kind: Nap['kind'];
  lowPowerId: string;
  /** The nap's resting interval [napStart, wakeStart) clipped to the day. */
  restFrom: ISO;
  restTo: ISO;
  /** kWh of this nap inside the day, by bucket. */
  realizedKwh: number;
  inProgressKwh: number;
  plannedKwh: number;
  /** Local date metrics.ts books this nap on (`napDate`: the date its gap began). */
  countsOn: string;
  /** When the nap ends and is booked (the scanner is ready again), unclipped: it may lie after the day. */
  readyAt: ISO;
}

export interface PowerTrace {
  scannerId: string;
  /** Local date 'YYYY-MM-DD'. */
  date: string;
  /** Local midnight at the start and end of the day. */
  from: ISO;
  to: ISO;
  now: ISO;
  stepMin: number;
  alwaysReady: boolean;
  readyKw: number;
  points: TracePoint[];
  /** Energy over the day with no naps, and the simulated draw (realized and projected savings taken off). */
  baselineKwh: number;
  actualKwh: number;
  realizedKwh: number;
  inProgressKwh: number;
  plannedKwh: number;
  /** inProgressKwh + plannedKwh. Never added to realizedKwh (rule 7). */
  projectedKwh: number;
  /** Naps that rest, or will rest, inside the day, in time order. */
  naps: TraceNap[];
}

/**
 * The bucket for a stretch of a nap that lies before (`past`) or after `now`, or undefined when
 * that stretch saves nothing because it never happened (or never will).
 */
export function savingBucket(status: NapStatus, past: boolean): SavingBucket | undefined {
  switch (status) {
    case 'completed':
    case 'woken_early':
      return 'realized';
    case 'napping':
    case 'waking':
      return past ? 'realized' : 'inProgress';
    case 'accepted':
      return past ? undefined : 'inProgress';
    case 'planned':
    case 'offered':
      return past ? undefined : 'planned';
    default:
      return undefined;   // declined, expired, vetoed: the scanner stayed ready
  }
}

/** Is the scanner shown entering, resting or waking for this nap in this stretch? */
function phaseShown(status: NapStatus, past: boolean): boolean {
  if (status === 'planned' || status === 'offered') return !past;
  // An accepted nap may already be entering (derivePower in powernap.ts).
  return status === 'accepted' || status === 'napping' || status === 'waking'
    || status === 'completed' || status === 'woken_early';
}

/** Slot statuses that mean the scanner scanned (before now) or will scan (after now). */
const SCANNED = new Set<Slot['status']>(['in_progress', 'completed']);
const WILL_SCAN = new Set<Slot['status']>(['scheduled', 'arrived', 'in_progress']);

interface Piece { from: number; to: number }

/** Split [from, to) at `at` and clip to [lo, hi); empty pieces are dropped. */
function splitAt(from: number, to: number, at: number, lo: number, hi: number): { past?: Piece; ahead?: Piece } {
  const a = Math.max(from, lo);
  const b = Math.min(to, hi);
  if (a >= b) return {};
  const out: { past?: Piece; ahead?: Piece } = {};
  if (a < at) out.past = { from: a, to: Math.min(b, at) };
  if (b > at) out.ahead = { from: Math.max(a, at), to: b };
  return out;
}

/**
 * The power trace for `scannerId` on local date `date` (default: the sim clock's date), as
 * of `state.clock.now`.
 */
export function powerTrace(state: AppState, scannerId: string, date?: string): PowerTrace {
  const scanner = state.scanners.find((s) => s.id === scannerId);
  if (!scanner) throw new Error(`Unknown scanner ${scannerId}`);
  const now = state.clock.now;
  const nowMs = toMs(now);
  const day = date ?? dateOf(now);
  const from = localAt(day, '00:00');
  const to = localAt(addDays(day, 1), '00:00');
  const fromMs = toMs(from);
  const toMsExcl = toMs(to);
  const n = Math.round((toMsExcl - fromMs) / (TRACE_STEP_MIN * MIN));
  const stepMs = TRACE_STEP_MIN * MIN;

  const baseline = new Float64Array(n).fill(scanner.readyKw);
  const realized = new Float64Array(n);
  const projected = new Float64Array(n);
  const phase: TracePhase[] = new Array<TracePhase>(n).fill('ready');
  const napAt: (string | undefined)[] = new Array(n);
  const lpAt: (string | undefined)[] = new Array(n);

  /** Add `kw` over [p.from, p.to), averaged into each minute bin it touches. */
  const spread = (arr: Float64Array, p: Piece, kw: number) => {
    const first = Math.floor((p.from - fromMs) / stepMs);
    const last = Math.ceil((p.to - fromMs) / stepMs) - 1;
    for (let i = Math.max(0, first); i <= Math.min(n - 1, last); i++) {
      const b0 = fromMs + i * stepMs;
      const overlap = Math.min(p.to, b0 + stepMs) - Math.max(p.from, b0);
      if (overlap > 0) arr[i] += kw * overlap / stepMs;
    }
  };
  /** Mark the bins whose start lies in [p.from, p.to). */
  const mark = (p: Piece, ph: TracePhase, napId?: string, lowPowerId?: string) => {
    const first = Math.ceil((p.from - fromMs) / stepMs);
    const last = Math.ceil((p.to - fromMs) / stepMs) - 1;
    for (let i = Math.max(0, first); i <= Math.min(n - 1, last); i++) {
      phase[i] = ph;
      napAt[i] = napId;
      lpAt[i] = lowPowerId;
    }
  };

  // Scanning slots: the baseline is scanKw there (equal to readyKw in every profile today).
  for (const s of state.slots) {
    if (s.scannerId !== scanner.id) continue;
    const { past, ahead } = splitAt(toMs(s.start), toMs(s.end), nowMs, fromMs, toMsExcl);
    for (const [piece, ok] of [[past, SCANNED.has(s.status)], [ahead, WILL_SCAN.has(s.status)]] as const) {
      if (!piece || !ok) continue;
      spread(baseline, piece, scanner.scanKw - scanner.readyKw);
      mark(piece, 'scanning');
    }
  }

  const totals: Record<SavingBucket, number> = { realized: 0, inProgress: 0, planned: 0 };
  const naps: TraceNap[] = [];
  const mine = state.naps
    .filter((x) => x.scannerId === scanner.id)
    .sort((x, y) => toMs(x.napStart) - toMs(y.napStart));

  for (const nap of mine) {
    const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId);
    if (!lp) continue;
    const napStart = toMs(nap.napStart);
    const wakeStart = toMs(nap.wakeStart);
    const readyAt = toMs(nap.readyAt);
    const kwh: Record<SavingBucket, number> = { realized: 0, inProgress: 0, planned: 0 };
    let touched = false;

    const book = (start: number, end: number, kw: number) => {
      const parts = splitAt(start, end, nowMs, fromMs, toMsExcl);
      for (const [piece, past] of [[parts.past, true], [parts.ahead, false]] as const) {
        const bucket = piece && savingBucket(nap.status, past);
        if (!piece || !bucket) continue;
        touched = true;
        spread(bucket === 'realized' ? realized : projected, piece, kw);
        kwh[bucket] += kw * (piece.to - piece.from) / HOUR;
      }
    };
    const show = (start: number, end: number, ph: TracePhase) => {
      const parts = splitAt(start, end, nowMs, fromMs, toMsExcl);
      if (parts.past && phaseShown(nap.status, true)) mark(parts.past, ph, nap.id, lp.id);
      if (parts.ahead && phaseShown(nap.status, false)) mark(parts.ahead, ph, nap.id, lp.id);
    };

    // Phases first (display only), then the saving.
    show(napStart - lp.enterMin * MIN, napStart, 'entering');
    show(napStart, wakeStart, 'resting');
    show(wakeStart, readyAt, 'waking');
    book(napStart, wakeStart, restSavingKw(scanner, lp));
    if (lp.wakeKwh) {
      // Extra draw while waking, spread over the wake (or its first minute for an instant wake).
      const [wFrom, wTo] = wakeDrawWindowMs(nap);
      book(wFrom, wTo, -lp.wakeKwh / ((wTo - wFrom) / HOUR));
    }
    if (!touched) continue;

    const restFrom = Math.min(Math.max(napStart, fromMs), toMsExcl);
    naps.push({
      napId: nap.id, status: nap.status, kind: nap.kind, lowPowerId: lp.id,
      restFrom: isoAt(restFrom), restTo: isoAt(Math.max(restFrom, Math.min(wakeStart, toMsExcl))),
      realizedKwh: kwh.realized, inProgressKwh: kwh.inProgress, plannedKwh: kwh.planned,
      countsOn: napDate(nap), readyAt: nap.readyAt,
    });
    totals.realized += kwh.realized;
    totals.inProgress += kwh.inProgress;
    totals.planned += kwh.planned;
  }

  const points: TracePoint[] = [];
  let baselineKwh = 0;
  for (let i = 0; i < n; i++) {
    const actual = baseline[i] - realized[i] - projected[i];
    baselineKwh += baseline[i] * TRACE_STEP_MIN / 60;
    const p: TracePoint = {
      ms: fromMs + i * stepMs, baselineKw: baseline[i], actualKw: actual,
      realizedKw: realized[i], projectedKw: projected[i], phase: phase[i],
    };
    if (napAt[i]) { p.napId = napAt[i]; p.lowPowerId = lpAt[i]; }
    points.push(p);
  }
  const projectedKwh = totals.inProgress + totals.planned;

  return {
    scannerId: scanner.id, date: day, from, to, now, stepMin: TRACE_STEP_MIN,
    alwaysReady: scanner.alwaysReady, readyKw: scanner.readyKw,
    points, baselineKwh,
    actualKwh: baselineKwh - totals.realized - projectedKwh,
    realizedKwh: totals.realized, inProgressKwh: totals.inProgress, plannedKwh: totals.planned, projectedKwh,
    naps,
  };
}
