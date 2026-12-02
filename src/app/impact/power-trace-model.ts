/**
 * Pure view model for /impact → Power trace (CLAUDE.md §14 P1-16). Every number comes from
 * `powerTrace` in src/engine/trace.ts and `impactSnapshot` in src/engine/metrics.ts
 * (rule 7); this file only picks and formats. No React, so it is unit-tested in
 * power-trace-model.test.ts.
 *
 * Realized and projected stay apart: two bands on the chart, two cards below it, never one sum.
 * The "How this matches" rows explain the one place this tab and the Today tab differ: the
 * trace splits a nap at midnight and counts the elapsed part of a nap still resting, while
 * "Energy saved today" books a whole nap on the day it began, once it has ended.
 */
import { shortScannerName } from '@/components/shared/nap-copy';
import { resolveAssumptions } from '@/lib/config';
import { addDays, atLocal, fmtDay, fmtKgCo2, fmtKw, fmtKwh, fmtTime, fmtUsd, toMs } from '@/lib/format';
import type { AppState, NapStatus, Scanner } from '@/lib/types';
import { REALIZED_NAP_STATUSES, impactSnapshot, withCostAndCarbon } from '@/engine/metrics';
import { isoAt } from '@/engine/time';
import { powerTrace, type PowerTrace, type TracePhase, type TracePoint } from '@/engine/trace';

/** The scanner the tab opens on: MRI 2 carries the demo's story (T3, T2). Any scanner works. */
export const DEFAULT_TRACE_SCANNER = 'MR-2';

const HOUR_MS = 3_600_000;
const TICK_EVERY_H = 3;

export interface TraceOption { id: string; label: string }

/** One minute on the chart. Bands are [low, high] kW; a zero-height band draws nothing. */
export interface TraceChartPoint {
  ms: number;
  baseline: number;
  /** Simulated draw up to now; null after. */
  draw: number | null;
  /** Planned draw from now on; null before. */
  planned: number | null;
  saved: [number, number];
  projected: [number, number];
  /** Tooltip text for the minute: 'Standby', 'Waking up · planned' … */
  phase: string;
  savedKw: number;
  projectedKw: number;
}

export interface TraceRow {
  napId: string;
  state: string;
  resting: string;
  status: string;
  saved: string;
  projected: string;
  /** Set when /impact books this nap on another day than the trace's. */
  bookedOn?: string;
}

export interface TraceLine { label: string; value: string; hint: string }

export interface PowerTraceView {
  options: TraceOption[];
  scannerId: string;
  /** 'MRI 2 · 3T' */
  title: string;
  /** 'MRI 2' */
  shortName: string;
  /** 'Tue, Dec 1' */
  dayLabel: string;
  alwaysReady: boolean;
  isMri: boolean;
  readyKw: string;
  fromMs: number;
  endMs: number;
  nowMs: number;
  nowLabel: string;
  /** Every 3 hours from midnight to midnight. */
  ticks: number[];
  yMax: number;
  yTicks: number[];
  points: TraceChartPoint[];
  realized: { kwh: string; usd: string; co2: string };
  projected: { total: string; inProgress: string; planned: string; afterMidnight: string | null };
  /** How the realized number breaks down, and how it relates to "Energy saved today". */
  matches: TraceLine[];
  /** kWh this scanner adds to "Energy saved today" on the Today tab (2 decimals). */
  countedToday: string;
  rows: TraceRow[];
  ariaLabel: string;
}

/** Midnight-relative tick label: '12 AM', '3 PM'. */
export function tickLabel(ms: number): string {
  return fmtTime(isoAt(ms)).replace(':00 ', ' ');
}

/** A round axis top a little above the highest value, with 4–6 even ticks. */
export function niceAxis(maxKw: number): { max: number; ticks: number[] } {
  const top = Math.max(maxKw, 0.1) * 1.1;
  const mag = 10 ** Math.floor(Math.log10(top));
  const step = [0.2, 0.25, 0.5, 1, 2, 2.5, 5].map((m) => m * mag).find((st) => top / st <= 5) ?? 10 * mag;
  const max = Math.ceil(top / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { max: ticks[ticks.length - 1], ticks };
}

const STATUS_LABEL: Partial<Record<NapStatus, string>> = {
  completed: 'Finished', woken_early: 'Woken early', napping: 'Resting now', waking: 'Waking up',
  accepted: 'Accepted', planned: 'Planned', offered: 'On a card',
};

function phaseText(p: TracePoint, scanner: Scanner, nowMs: number): string {
  const label = scanner.lowPower.find((l) => l.id === p.lowPowerId)?.label ?? '';
  const text: Record<TracePhase, string> = {
    ready: 'Ready', scanning: 'Scanning', entering: `Entering ${label.toLowerCase()}`, resting: label, waking: 'Waking up',
  };
  return p.ms >= nowMs ? `${text[p.phase]} · planned` : text[p.phase];
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;

function chartPoints(t: PowerTrace, scanner: Scanner, nowMs: number): TraceChartPoint[] {
  return t.points.map((p) => {
    const savedTop = round(p.baselineKw);
    const savedLow = round(p.baselineKw - p.realizedKw);
    const actual = round(p.actualKw);
    return {
      ms: p.ms,
      baseline: savedTop,
      // The minute holding now belongs to both lines, so they meet at the now-line.
      draw: p.ms < nowMs ? actual : null,
      planned: p.ms + 60_000 > nowMs ? actual : null,
      saved: [savedLow, savedTop],
      projected: [actual, savedLow],
      phase: phaseText(p, scanner, nowMs),
      savedKw: p.realizedKw,
      projectedKw: p.projectedKw,
    };
  });
}

const isFinished = (s: NapStatus) => (REALIZED_NAP_STATUSES as readonly string[]).includes(s);

export function powerTraceView(state: AppState, scannerId: string): PowerTraceView {
  const scanner = state.scanners.find((s) => s.id === scannerId) ?? state.scanners[0];
  const t = powerTrace(state, scanner.id);
  const a = resolveAssumptions(state.assumptions);
  const nowMs = toMs(state.clock.now);
  const fromMs = toMs(t.from);
  const endMs = toMs(t.to);
  const dayName = (date: string) => fmtDay(atLocal(date, '12:00'));

  // Where the realized kWh come from (they add up to t.realizedKwh).
  const finishedToday = t.naps.filter((n) => isFinished(n.status) && n.countsOn === t.date);
  const finishedEarlier = t.naps.filter((n) => isFinished(n.status) && n.countsOn < t.date);
  const running = t.naps.filter((n) => !isFinished(n.status) && n.realizedKwh > 0);
  const kwhOf = (ns: typeof t.naps) => ns.reduce((s, n) => s + n.realizedKwh, 0);
  // What the Today tab counts for this scanner, from metrics.ts itself (not from the trace).
  const snap = impactSnapshot(state, a);
  const counted = snap.today.leaderboard.find((r) => r.scannerId === scanner.id)?.realizedKwh ?? 0;

  const matches: TraceLine[] = [
    {
      label: 'Naps that began today and finished', value: fmtKwh(kwhOf(finishedToday), 2),
      hint: `In “Energy saved today” on the first tab: ${fmtKwh(counted, 2)} from this scanner.`,
    },
  ];
  if (finishedEarlier.length) {
    const days = [...new Set(finishedEarlier.map((n) => dayName(n.countsOn)))].join(', ');
    matches.push({
      label: 'After midnight, from last night’s rest', value: fmtKwh(kwhOf(finishedEarlier), 2),
      hint: `The Today tab books a nap on the day it began (${days}).`,
    });
  }
  if (running.length) {
    matches.push({
      label: 'Resting now, so far', value: fmtKwh(kwhOf(running), 2),
      hint: 'Counted as saved on the Today tab once the nap ends.',
    });
  }

  // Projected kWh of today's naps that fall after midnight (they belong to tomorrow's trace).
  const next = powerTrace(state, scanner.id, addDays(t.date, 1));
  const continuing = new Set(t.naps.filter((n) => n.inProgressKwh + n.plannedKwh > 0).map((n) => n.napId));
  const afterMidnight = next.naps.filter((n) => continuing.has(n.napId)).reduce((s, n) => s + n.inProgressKwh + n.plannedKwh, 0);

  const yMaxKw = Math.max(...t.points.map((p) => Math.max(p.baselineKw, p.actualKw)));
  const axis = niceAxis(yMaxKw);
  const ticks: number[] = [];
  for (let ms = fromMs; ms <= endMs; ms += TICK_EVERY_H * HOUR_MS) ticks.push(ms);
  const saved = withCostAndCarbon(t.realizedKwh, a);
  const name = shortScannerName(scanner);

  return {
    options: state.scanners.map((s) => ({ id: s.id, label: shortScannerName(s) })),
    scannerId: scanner.id,
    title: scanner.name,
    shortName: name,
    dayLabel: dayName(t.date),
    alwaysReady: scanner.alwaysReady,
    isMri: scanner.modality === 'MR',
    readyKw: fmtKw(scanner.readyKw),
    fromMs, endMs, nowMs,
    nowLabel: `Now ${fmtTime(state.clock.now)}`,
    ticks,
    yMax: axis.max,
    yTicks: axis.ticks,
    points: chartPoints(t, scanner, nowMs),
    realized: { kwh: fmtKwh(saved.kwh), usd: fmtUsd(saved.usd), co2: fmtKgCo2(saved.kgCo2) },
    projected: {
      total: fmtKwh(t.projectedKwh), inProgress: fmtKwh(t.inProgressKwh), planned: fmtKwh(t.plannedKwh),
      afterMidnight: afterMidnight > 0 ? fmtKwh(afterMidnight) : null,
    },
    matches,
    countedToday: fmtKwh(counted, 2),
    rows: t.naps.map((n) => {
      const label = scanner.lowPower.find((l) => l.id === n.lowPowerId)?.label ?? n.lowPowerId;
      const from = toMs(n.restFrom) === fromMs ? 'midnight' : fmtTime(n.restFrom);
      const to = toMs(n.restTo) === endMs ? 'midnight' : fmtTime(n.restTo);
      return {
        napId: n.napId, state: label, resting: `${from} – ${to}`,
        status: STATUS_LABEL[n.status] ?? n.status,
        saved: fmtKwh(n.realizedKwh, 2),
        projected: fmtKwh(n.inProgressKwh + n.plannedKwh, 2),
        ...(n.countsOn !== t.date ? { bookedOn: dayName(n.countsOn) } : {}),
      };
    }),
    ariaLabel: scanner.alwaysReady
      ? `${name} power today: a flat line at ${fmtKw(scanner.readyKw)}. Always ready, never power-saves.`
      : `${name} power today against its ${fmtKw(scanner.readyKw)} ready baseline: ${fmtKwh(t.realizedKwh)} saved so far, ${fmtKwh(t.projectedKwh)} projected for the rest of the day, ${t.naps.length} rest ${t.naps.length === 1 ? 'period' : 'periods'}.`,
  };
}
