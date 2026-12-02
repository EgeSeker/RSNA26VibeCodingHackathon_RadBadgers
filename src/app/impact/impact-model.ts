/**
 * Pure view model for /impact (CLAUDE.md §4, §12, L7). Workstream D.
 * Every number comes from `impactSnapshot` in src/engine/metrics.ts (rule 7); this file only
 * picks, averages and formats. No React, so it is unit-tested in impact-model.test.ts.
 */
import { resolveAssumptions } from '@/lib/config';
import { atLocal, fmtDay, fmtDuration, fmtKgCo2, fmtKwh, fmtTime, fmtUsd } from '@/lib/format';
import { CONCERN_CATEGORIES, type AppState, type ConcernCategory, type WeeklySummary } from '@/lib/types';
import {
  DEFAULT_NAPS_PER_DAY, WHAT_IF_BOUNDS, impactSnapshot, meanOf, topCategories, whatIf,
  type ImpactSnapshot, type TrendDay, type WhatIfDefaults, type WhatIfInput,
} from '@/engine/metrics';
import { CATEGORY_LABEL, summaryInput, summaryMatchesInput, templateSummary } from '@/ai/summary-template';

const DASH = '—';

/** One row of a Care, Cost or Carbon card: the label, today, and the last 7 days. */
export interface CardRow { label: string; today: string; week: string; hint?: string }

export interface LeaderRow {
  scannerId: string; name: string;
  rank: string;
  /** 0–1 for the meter, or null (no opportunity, or exempt). */
  capture: number | null;
  captureText: string;
  savedText: string;
  missedText: string;
  exempt: boolean;
}

export interface DayBar { date: string; label: string; kwh: number; partial: boolean }

export interface ImpactView {
  /** 'Tue, Dec 1 · 2:12 PM' */
  clock: string;
  hero: { kwh: string; usd: string; co2: string };
  /** Projections, kept apart from the realized hero number (rule 7). */
  projected: { inProgress: string; planned: string };
  delays: { count: number; ok: boolean; text: string };
  care: CardRow[];
  cost: CardRow[];
  carbon: CardRow[];
  priceNote: string;
  co2Note: string;
  leaderboard: LeaderRow[];
  days: DayBar[];
}

const pctText = (p: number | null) => (p === null ? DASH : `${p}%`);

export { meanOf };

/** Short weekday for a chart column ('Wed'), or 'Today' for the running day. */
export function dayLabel(d: Pick<TrendDay, 'date' | 'partial'>): string {
  return d.partial ? 'Today' : fmtDay(atLocal(d.date, '12:00')).split(',')[0];
}

const dayKwh = (d: TrendDay) => d.perScanner.reduce((s, r) => s + r.realizedKwh, 0);

export function impactViewFrom(state: AppState, snap: ImpactSnapshot): ImpactView {
  const a = resolveAssumptions(state.assumptions);
  const { today, week } = snap;
  const delays = today.napCausedDelays.length;
  const rescued = today.slotsRescued;
  const rba = today.resolvedBeforeArrival;

  return {
    clock: `${fmtDay(state.clock.now)} · ${fmtTime(state.clock.now)}`,
    hero: { kwh: fmtKwh(today.saved.kwh), usd: fmtUsd(today.saved.usd), co2: fmtKgCo2(today.saved.kgCo2) },
    projected: { inProgress: fmtKwh(today.energy.inProgressKwh), planned: fmtKwh(today.energy.plannedKwh) },
    delays: {
      count: delays, ok: delays === 0,
      text: `${delays} patient ${delays === 1 ? 'delay' : 'delays'} caused by PowerNap`,
    },
    care: [
      {
        label: 'Slots rescued',
        today: rescued.minutes ? `${rescued.count} · ${fmtDuration(rescued.minutes)}` : `${rescued.count}`,
        week: `${week.slotsRescued}`,
        hint: 'Freed slots filled from the standby list',
      },
      {
        label: 'Resolved before arrival',
        today: rba.pct === null ? DASH : `${rba.pct}% · ${rba.count} of ${rba.total}`,
        week: pctText(meanOf(week.days.map((d) => d.resolvedBeforeArrivalPct))),
        hint: 'Concerns on completed exams, resolved before the slot started',
      },
      {
        label: 'Median time to owner',
        today: today.medianMinToOwner === null ? DASH : fmtDuration(today.medianMinToOwner),
        week: ((m) => (m === null ? DASH : fmtDuration(m)))(meanOf(week.days.map((d) => d.medianMinToOwner))),
        hint: 'From the patient’s message to a named staff member',
      },
      {
        label: 'Feedback “helpful”',
        today: pctText(today.feedbackHelpfulPct),
        week: pctText(meanOf(week.days.map((d) => d.feedbackHelpfulPct))),
      },
    ],
    cost: [
      { label: 'Saved', today: fmtUsd(today.saved.usd), week: fmtUsd(week.saved.usd) },
      { label: 'Energy saved', today: fmtKwh(today.saved.kwh), week: fmtKwh(week.saved.kwh) },
      {
        label: 'Missed', today: fmtKwh(today.energy.missedKwh), week: fmtKwh(week.missedKwh),
        hint: 'Expired cards and declines; declines for patient care, add-ons or QA are not counted',
      },
    ],
    carbon: [
      { label: 'CO2 avoided', today: fmtKgCo2(today.saved.kgCo2), week: fmtKgCo2(week.saved.kgCo2) },
    ],
    priceNote: `${fmtUsd(a.ELECTRICITY_USD_PER_KWH)} per kWh`,
    co2Note: `${a.GRID_KG_CO2_PER_KWH} kg CO2 per kWh · ${snap.co2Factor.label}`,
    leaderboard: week.leaderboard.map((r) => ({
      scannerId: r.scannerId, name: r.name,
      rank: r.rank === undefined ? DASH : `${r.rank}`,
      capture: r.captureRate,
      captureText: r.exempt ? 'Always ready — exempt' : r.captureRate === null ? 'No naps offered' : `${Math.round(r.captureRate * 100)}%`,
      savedText: fmtKwh(r.realizedKwh, 2),
      missedText: fmtKwh(r.missedKwh, 2),
      exempt: r.exempt,
    })),
    days: week.days.map((d) => ({ date: d.date, label: dayLabel(d), kwh: Math.round(dayKwh(d) * 100) / 100, partial: d.partial })),
  };
}

/** The /impact view for the current state (history must have been fetched with `include: ['history']`). */
export function impactView(state: AppState): ImpactView {
  return impactViewFrom(state, impactSnapshot(state, resolveAssumptions(state.assumptions)));
}

// ── Trends and summary tab (§8.5, L7) ───────────────────────────────────────

export interface CategoryBar { category: ConcernCategory; label: string; count: number; /** 0–1 of the largest count. */ share: number }
export interface CareDayRow { date: string; label: string; partial: boolean; resolvedBeforeArrival: string; medianToOwner: string; feedback: string }
export interface PrepRow { category: ConcernCategory; label: string; count: number; tip: string }

export interface TrendsView {
  /**
   * The AI summary when the server stored one whose numbers still match the screen, else the
   * template (always available, offline).
   */
  summary: WeeklySummary;
  sourceLabel: 'AI' | 'Template';
  categories: CategoryBar[];
  /** Concerns in categories past the ones drawn, folded into one line. */
  others: { categories: number; count: number };
  careDays: CareDayRow[];
  prep: PrepRow[];
  adopted: readonly string[];
}

const CATEGORY_BARS = 6;

export function trendsViewFrom(state: AppState, snap: ImpactSnapshot): TrendsView {
  const a = resolveAssumptions(state.assumptions);
  const input = summaryInput(snap, a);
  const template = templateSummary(input, state.clock.now);
  const stored = state.weeklySummary;
  // An AI summary is a snapshot (7:05 PM sim time): once the numbers move on, the template is honest.
  const useStored = !!stored && stored.source !== 'fallback' && summaryMatchesInput(stored, input);
  const summary = useStored ? stored : template;

  const all = topCategories(snap.week.days, CONCERN_CATEGORIES.length);
  const shown = all.slice(0, CATEGORY_BARS);
  const rest = all.slice(CATEGORY_BARS);
  const max = shown[0]?.count ?? 0;
  const countOf = new Map(all.map((c) => [c.category, c.count]));

  return {
    summary, sourceLabel: useStored ? 'AI' : 'Template',
    categories: shown.map((c) => ({ ...c, label: CATEGORY_LABEL[c.category], share: max ? c.count / max : 0 })),
    others: { categories: rest.length, count: rest.reduce((s, c) => s + c.count, 0) },
    careDays: snap.week.days.map((d) => ({
      date: d.date, label: dayLabel(d), partial: d.partial,
      resolvedBeforeArrival: pctText(d.resolvedBeforeArrivalPct),
      medianToOwner: d.medianMinToOwner === null ? DASH : fmtDuration(d.medianMinToOwner),
      feedback: pctText(d.feedbackHelpfulPct),
    })),
    prep: summary.prepSuggestions.map((p) => ({
      category: p.category, label: CATEGORY_LABEL[p.category], count: countOf.get(p.category) ?? 0, tip: p.text,
    })),
    adopted: state.prepTips,
  };
}

/** Both /impact tabs from one metrics snapshot. */
export function impactViews(state: AppState): { now: ImpactView; trends: TrendsView } {
  const snap = impactSnapshot(state, resolveAssumptions(state.assumptions));
  return { now: impactViewFrom(state, snap), trends: trendsViewFrom(state, snap) };
}

// ── What-if tab (§12, P1-17) ─────────────────────────────────────────────────

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const oneDp = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export interface WhatIfField { key: keyof WhatIfInput; label: string; unit: string; hint: string; min: number; max: number; step: number }

/** The four inputs, with where each default came from. */
export function whatIfFields(d: WhatIfDefaults): WhatIfField[] {
  const b = WHAT_IF_BOUNDS;
  return [
    { key: 'scanners', label: 'Scanners that can rest', unit: 'scanners', ...b.scanners, hint: `Lakeside has ${d.basis.scanners}; the ED CT never rests.` },
    { key: 'napsPerDay', label: 'Naps per scanner per day', unit: 'naps', ...b.napsPerDay, hint: 'One daytime gap and one overnight tuck-in.' },
    {
      key: 'kwhPerNap', label: 'Average saving per nap', unit: 'kWh', ...b.kwhPerNap,
      hint: d.basis.days
        ? `The last ${d.basis.days} full days averaged ${oneDp.format(d.basis.kwhPerScannerDay)} kWh per scanner per day, split over ${DEFAULT_NAPS_PER_DAY} naps.`
        : 'No full days of history yet; enter your own.',
    },
    { key: 'daysPerYear', label: 'Days per year', unit: 'days', ...b.daysPerYear, hint: 'Scanners rest nights and weekends too.' },
  ];
}

/** Parse a what-if input; null when it is not a number inside WHAT_IF_BOUNDS. */
export function parseWhatIf(key: keyof WhatIfInput, raw: string): number | null {
  const text = raw.trim();
  const v = Number(text);
  const { min, max } = WHAT_IF_BOUNDS[key];
  return text !== '' && Number.isFinite(v) && v >= min && v <= max ? v : null;
}

export interface WhatIfView { kwh: string; usd: string; co2: string; usdPerScanner: string; priceNote: string; co2Note: string }

export function whatIfView(input: WhatIfInput, state: AppState): WhatIfView {
  const a = resolveAssumptions(state.assumptions);
  const r = whatIf(input, a);
  return {
    kwh: `${whole.format(r.kwh)} kWh`,
    usd: `$${whole.format(r.usd)}`,
    co2: r.kgCo2 >= 1000 ? `${oneDp.format(r.kgCo2 / 1000)} t CO2` : `${whole.format(r.kgCo2)} kg CO2`,
    usdPerScanner: `$${whole.format(r.usdPerScanner)}`,
    priceNote: `${fmtUsd(a.ELECTRICITY_USD_PER_KWH)} per kWh`,
    co2Note: `${a.GRID_KG_CO2_PER_KWH} kg CO2 per kWh`,
  };
}
