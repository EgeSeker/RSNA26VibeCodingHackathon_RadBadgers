/**
 * Weekly summary and prep suggestions, template version (CLAUDE.md §8.5, §10, L7). Workstream D.
 * Pure and client-safe: no provider, no I/O. This is the fallback the AI summary must beat;
 * it is also the shape and the input the AI version gets (`summaryInput`), so the AI text can be
 * number-grounded against exactly the numbers the template uses (src/ai/grounding.ts).
 *
 * Numbers are rounded here once, the way the screen shows them (kWh 1 decimal, dollars 2,
 * kg 1, percent and minutes whole), and the template only prints values from `SummaryInput`.
 * Scanner ids (MR-1) are used in text, not names ("MRI 1 · 1.5T"), so no stray digits appear.
 */
import type { Assumptions } from '../lib/config.ts';
import type { ConcernCategory, ISO, WeeklySummary } from '../lib/types.ts';
import { CO2_FACTOR_AVOIDED, CO2_FACTOR_USED } from '../lib/config.ts';
import { meanOf, type ImpactSnapshot } from '../engine/metrics.ts';
import { isGroundedWithTimes } from './grounding.ts';
import { summaryFactProblem } from './summary-facts.ts';

/** Staff-facing names for concern categories (trends, summary, prep suggestions). */
export const CATEGORY_LABEL: Record<ConcernCategory, string> = {
  implant_device: 'Implant or device',
  metal_foreign_body: 'Metal in the body',
  pregnancy_breastfeeding: 'Pregnancy or breastfeeding',
  contrast_allergy: 'Contrast allergy',
  kidney_function: 'Kidney function',
  sedation_medication: 'Sedation or medication',
  claustrophobia_anxiety: 'Claustrophobia or anxiety',
  pain_positioning: 'Pain or positioning',
  mobility_transfer: 'Mobility or transfer',
  language_interpreter: 'Language or interpreter',
  prep_instructions: 'Prep instructions',
  logistics: 'Logistics',
  other: 'Other',
};

/**
 * Canned prep tip per category. Adopting one adds it to "Good to know before your scan" on the
 * patient page, so each is written for patients: plain words, about a 6th-grade level, no
 * medical advice and no promise of clearance (rules 5, 6). Staff can edit before adopting.
 */
export const PREP_TIPS: Record<ConcernCategory, string> = {
  claustrophobia_anxiety: 'Nervous in small spaces? Tell us before your visit, and we can plan extra time to help you feel at ease.',
  pain_positioning: 'If lying still or flat is hard for you, tell us before your visit. We can plan padding and extra time.',
  mobility_transfer: 'If you need help moving onto the table, tell us before your visit so a second person is ready.',
  language_interpreter: 'Would you like an interpreter? Tell us your language, and we will book one for your visit.',
  implant_device: 'Have an implant or a device? Bring its card or model name. Our team will check it before your scan.',
  metal_foreign_body: 'If you have ever had metal in your body, tell us before your visit. Our team will review it with you.',
  pregnancy_breastfeeding: 'If you are or might be pregnant, or you are breastfeeding, tell us before your visit.',
  contrast_allergy: 'If you have had a reaction to contrast dye before, tell us before your visit.',
  kidney_function: 'If you have kidney problems, tell us before your visit, especially if your exam uses contrast.',
  sedation_medication: 'If you think you may need medicine to relax, tell us before your visit so we can plan with you.',
  prep_instructions: 'Questions about how to get ready? Send them from this page, and we will answer before your visit.',
  logistics: 'Questions about parking or where to go? Send them from this page before your visit.',
  other: 'Something else on your mind? Send it from this page, and a nurse will follow up.',
};

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** The numbers a weekly summary may use, rounded as shown. Also the AI's input. */
export interface SummaryInput {
  days: number;
  care: {
    slotsRescued: number;
    resolvedBeforeArrivalPct: number | null;
    medianMinToOwner: number | null;
    feedbackHelpfulPct: number | null;
    patientDelaysToday: number;
  };
  cost: { savedKwh: number; savedUsd: number; missedKwh: number; usdPerKwh: number };
  carbon: { savedKgCo2: number; kgCo2PerKwh: number; factor: 'used' | 'avoided' | 'custom' };
  scanners: { id: string; captureRatePct: number | null; savedKwh: number; missedKwh: number; exempt: boolean }[];
  topCategories: { category: ConcernCategory; label: string; count: number }[];
}

export function summaryInput(snap: ImpactSnapshot, a: Assumptions): SummaryInput {
  const { week, today } = snap;
  const f = a.GRID_KG_CO2_PER_KWH;
  return {
    days: week.days.length,
    care: {
      slotsRescued: week.slotsRescued,
      resolvedBeforeArrivalPct: meanOf(week.days.map((d) => d.resolvedBeforeArrivalPct)),
      medianMinToOwner: meanOf(week.days.map((d) => d.medianMinToOwner)),
      feedbackHelpfulPct: meanOf(week.days.map((d) => d.feedbackHelpfulPct)),
      patientDelaysToday: today.napCausedDelays.length,
    },
    cost: { savedKwh: r1(week.saved.kwh), savedUsd: r2(week.saved.usd), missedKwh: r1(week.missedKwh), usdPerKwh: a.ELECTRICITY_USD_PER_KWH },
    carbon: {
      savedKgCo2: r1(week.saved.kgCo2), kgCo2PerKwh: f,
      factor: f === CO2_FACTOR_USED ? 'used' : f === CO2_FACTOR_AVOIDED ? 'avoided' : 'custom',
    },
    scanners: week.leaderboard.map((r) => ({
      id: r.scannerId, exempt: r.exempt,
      captureRatePct: r.captureRate === null ? null : Math.round(r.captureRate * 100),
      savedKwh: r1(r.realizedKwh), missedKwh: r1(r.missedKwh),
    })),
    topCategories: week.topCategories.map((t) => ({ ...t, label: CATEGORY_LABEL[t.category] })),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const usd = (x: number) => `$${x.toFixed(2)}`;

function careText(i: SummaryInput): string {
  const c = i.care;
  const parts = [`Over the last ${i.days} days, ${plural(c.slotsRescued, 'freed slot was', 'freed slots were')} filled from the standby list.`];
  if (c.resolvedBeforeArrivalPct !== null) parts.push(`On average ${c.resolvedBeforeArrivalPct}% of concerns were resolved before the patient arrived.`);
  if (c.medianMinToOwner !== null) parts.push(`The median time from a patient’s message to a named owner was ${c.medianMinToOwner} min.`);
  if (c.feedbackHelpfulPct !== null) parts.push(`Patients rated ${c.feedbackHelpfulPct}% of answers helpful.`);
  parts.push(`PowerNap caused ${plural(c.patientDelaysToday, 'patient delay', 'patient delays')} today.`);
  return parts.join(' ');
}

function costText(i: SummaryInput): string {
  const c = i.cost;
  const parts = [`Finished naps saved ${c.savedKwh.toFixed(1)} kWh, about ${usd(c.savedUsd)} at ${usd(c.usdPerKwh)} per kWh.`];
  if (c.missedKwh > 0) parts.push(`Another ${c.missedKwh.toFixed(1)} kWh was offered but not taken.`);
  parts.push('Energy dollars are modest; the larger gains are carbon and rescued slots.');
  return parts.join(' ');
}

function carbonText(i: SummaryInput): string {
  const c = i.carbon;
  const which = c.factor === 'used' ? 'EPA’s factor for electricity used'
    : c.factor === 'avoided' ? 'EPA’s factor for electricity avoided' : 'the factor set on About';
  return `That avoided about ${c.savedKgCo2.toFixed(1)} kg CO2, at ${c.kgCo2PerKwh} kg CO2 per kWh (${which}), with no new equipment.`;
}

function actions(i: SummaryInput): string[] {
  const out: string[] = [];
  const ranked = i.scanners.filter((s) => !s.exempt && s.captureRatePct !== null && s.missedKwh > 0);
  const lowest = ranked.sort((a, b) => (a.captureRatePct ?? 0) - (b.captureRatePct ?? 0) || b.missedKwh - a.missedKwh)[0];
  if (lowest) {
    out.push(`Review declined and expired cards on ${lowest.id}: ${lowest.captureRatePct}% capture rate, ${lowest.missedKwh.toFixed(1)} kWh missed.`);
  }
  const top = i.topCategories[0];
  if (top) out.push(`Adopt a prep tip for ${top.label.toLowerCase()}: ${plural(top.count, 'concern', 'concerns')} in ${i.days} days.`);
  const rba = i.care.resolvedBeforeArrivalPct;
  if (rba !== null && rba < 80) out.push(`Resolve concerns earlier: ${rba}% were resolved before arrival.`);
  else if (i.care.medianMinToOwner !== null) out.push(`Keep the median time to owner at or under ${i.care.medianMinToOwner} min.`);
  else out.push('Remind patients to send concerns early from their visit link.');
  return out.slice(0, 3);
}

/** The template weekly summary: always available, works offline, every number from `input`. */
export function templateSummary(input: SummaryInput, at: ISO): WeeklySummary {
  return {
    care: careText(input), cost: costText(input), carbon: carbonText(input),
    actions: actions(input),
    prepSuggestions: input.topCategories.slice(0, 3).map((t) => ({ category: t.category, text: PREP_TIPS[t.category] })),
    source: 'fallback', at,
  };
}

/**
 * Does a stored AI summary still match the numbers on screen? True when every number in its
 * text is grounded in `input`, the summary input of the current state (and no clock time is
 * written: the input has none), and the numbers that matter still sit in their own fields
 * (src/ai/summary-facts.ts: the PowerNap delay count, units, saved apart from missed). The AI
 * summary is written once (src/server/weekly-summary.ts, 7:05 PM sim time); a later finished
 * nap, a delay, a new day or a price or CO2 factor edited on /about changes the numbers, and
 * /impact then shows the live template instead of text that no longer agrees with the
 * counters (rule 7).
 */
export function summaryMatchesInput(summary: WeeklySummary, input: SummaryInput): boolean {
  const texts = [summary.care, summary.cost, summary.carbon, ...summary.actions, ...summary.prepSuggestions.map((p) => p.text)];
  return isGroundedWithTimes(texts, input) && !summaryFactProblem(texts, input);
}
