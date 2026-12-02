/**
 * Pure view model for /impact → Power trace (CLAUDE.md §14 P1-16). Every number comes from
 * `powerTrace` in src/engine/trace.ts and `energyTotals` / `napsOn` in src/engine/metrics.ts
 * (rule 7); this file only picks and formats. No React, so it is unit-tested in
 * power-trace-model.test.ts.
 *
 * Two kinds of number, never mixed:
 * - "Saved today" and "Still projected today" are this scanner's share of the Today tab's own
 *   cards, booked exactly as metrics.ts books them: whole naps, on the day they began, saved
 *   only once they end. Summed over the fleet they are the Today tab's numbers. Only these
 *   carry dollars and CO2.
 * - "Rested during these 24 hours, by the minute" is the area under the chart: it splits a nap
 *   at midnight and counts the minutes of a nap still resting. Kilowatt-hours only, never
 *   called "saved today", and each part says on which day it is booked.
 */
import { shortScannerName } from '@/components/shared/nap-copy';
import { resolveAssumptions } from '@/lib/config';
import { addDays, atLocal, fmtDay, fmtKgCo2, fmtKw, fmtKwh, fmtTime, fmtUsd, toMs } from '@/lib/format';
import type { AppState, NapStatus, Scanner } from '@/lib/types';
import { REALIZED_NAP_STATUSES, energyTotals, napsOn, withCostAndCarbon } from '@/engine/metrics';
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
  /** This scanner's share of "Energy saved today" (metrics.ts booking): finished naps that began today. */
  saved: { kwh: string; usd: string; co2: string };
  /** This scanner's share of the Today tab's "Still projected today" (metrics.ts booking). */
  projected: { inProgress: string; planned: string };
  /** The chart's areas, minute by minute inside these 24 hours. kWh only (2 decimals), never "saved today". */
  byMinute: {
    /** The solid area: every minute rested so far. Equals the sum of `rows`. */
    rested: string;
    /** Where each part of the solid area is booked. */
    rows: TraceLine[];
    /** The hatched area: rest still ahead before midnight. */
    ahead: TraceLine;
  };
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

  // The Today tab's booking for this scanner, from metrics.ts itself (not from the trace).
  const booked = energyTotals(napsOn(state, t.date).filter((n) => n.scannerId === scanner.id));

  // Where each part of the solid area is booked (the rows add up to t.realizedKwh).
  type Part = (typeof t.naps)[number];
  const finishedToday = t.naps.filter((n) => isFinished(n.status) && n.countsOn === t.date);
  const finishedEarlier = t.naps.filter((n) => isFinished(n.status) && n.countsOn !== t.date);
  const running = t.naps.filter((n) => !isFinished(n.status) && n.realizedKwh !== 0);
  const endsToday = (n: Part) => toMs(n.readyAt) <= endMs;
  const runningToday = running.filter((n) => n.countsOn === t.date && endsToday(n));
  const runningTonight = running.filter((n) => n.countsOn === t.date && !endsToday(n));
  const runningEarlier = running.filter((n) => n.countsOn !== t.date);
  const kwhOf = (ns: Part[]) => ns.reduce((sum, n) => sum + n.realizedKwh, 0);
  const daysOf = (ns: Part[]) => [...new Set(ns.map((n) => dayName(n.countsOn)))].join(', ');

  const rested: TraceLine[] = [
    {
      label: 'Began today and finished', value: fmtKwh(kwhOf(finishedToday), 2),
      hint: `The same naps as “Saved today”: ${fmtKwh(booked.realizedKwh, 2)} from this scanner.`,
    },
  ];
  if (finishedEarlier.length) {
    rested.push({
      label: 'After midnight, from last night’s rest', value: fmtKwh(kwhOf(finishedEarlier), 2),
      hint: `Booked on ${daysOf(finishedEarlier)}, the day it began, so it is not in today’s “Saved today”.`,
    });
  }
  if (runningEarlier.length) {
    rested.push({
      label: 'Resting since last night, so far', value: fmtKwh(kwhOf(runningEarlier), 2),
      hint: `Booked on ${daysOf(runningEarlier)}, the day it began, once it ends. It never counts in today’s “Saved today”.`,
    });
  }
  if (runningToday.length) {
    rested.push({
      label: 'Resting now, so far', value: fmtKwh(kwhOf(runningToday), 2),
      hint: 'Counted in “Saved today” once the nap ends, later today.',
    });
  }
  if (runningTonight.length) {
    rested.push({
      label: 'Resting tonight, so far', value: fmtKwh(kwhOf(runningTonight), 2),
      hint: `Ends after midnight, and is then booked on ${dayName(t.date)}, the day it began, not on the day it ends.`,
    });
  }

  // Projected kWh of today's naps that fall after midnight (they belong to tomorrow's trace).
  const next = powerTrace(state, scanner.id, addDays(t.date, 1));
  const continuing = new Set(t.naps.filter((n) => n.inProgressKwh + n.plannedKwh > 0).map((n) => n.napId));
  const afterMidnight = next.naps.filter((n) => continuing.has(n.napId)).reduce((sum, n) => sum + n.inProgressKwh + n.plannedKwh, 0);
  const ahead: TraceLine = {
    label: 'Still ahead before midnight', value: fmtKwh(t.projectedKwh, 2),
    hint: `The hatched area: the rest of naps resting now, accepted naps and plans, up to midnight.${
      afterMidnight > 0 ? ` ${fmtKwh(afterMidnight)} more falls after midnight.` : ''}`,
  };

  const yMaxKw = Math.max(...t.points.map((p) => Math.max(p.baselineKw, p.actualKw)));
  const axis = niceAxis(yMaxKw);
  const ticks: number[] = [];
  for (let ms = fromMs; ms <= endMs; ms += TICK_EVERY_H * HOUR_MS) ticks.push(ms);
  const saved = withCostAndCarbon(booked.realizedKwh, a);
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
    saved: { kwh: fmtKwh(saved.kwh), usd: fmtUsd(saved.usd), co2: fmtKgCo2(saved.kgCo2) },
    projected: { inProgress: fmtKwh(booked.inProgressKwh), planned: fmtKwh(booked.plannedKwh) },
    byMinute: { rested: fmtKwh(t.realizedKwh, 2), rows: rested, ahead },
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
      : `${name} power today against its ${fmtKw(scanner.readyKw)} ready baseline, ${t.naps.length} rest ${t.naps.length === 1 ? 'period' : 'periods'}: ${fmtKwh(t.realizedKwh)} rested so far and ${fmtKwh(t.projectedKwh)} still ahead before midnight, by the minute. Saved today from finished naps: ${fmtKwh(booked.realizedKwh)}.`,
  };
}
