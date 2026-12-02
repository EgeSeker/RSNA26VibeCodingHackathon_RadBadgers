/**
 * The LLM weekly summary and prep suggestions (CLAUDE.md §8.5, §10, L7). Workstream D.
 * Server only: it imports the provider (the template, src/ai/summary-template.ts, is the
 * client-safe part, and /impact shows it whenever no AI summary is stored or the stored one no
 * longer matches the numbers on screen).
 *
 * Input: `summaryInput(snapshot, assumptions)` from the template file, the same pre-rounded
 * numbers the template prints, so the AI and the template answer to the same numbers.
 *
 * Fences (rules 3, 4, 5, 6, 7, 11):
 * - Sized like the template, because /impact's trends tab fits 1280×720 with only a few pixels
 *   to spare in presenter mode: Care, Cost and Carbon paragraphs of at most SUMMARY_PARAGRAPH_MAX
 *   characters and SUMMARY_TEXT_MAX together, exactly 3 actions of at most SUMMARY_ACTION_MAX
 *   (one row each), prep tips of at most PREP_TIP_MAX (two rows in their text box).
 * - Number grounding (src/ai/grounding.ts) over every paragraph, action and prep tip, with no
 *   clock time at all (the input has none; §10: the LLM never produces times); the Carbon
 *   paragraph must name the CO2 factor in use (§12: "always label which one is in use").
 * - Field checks (src/ai/summary-facts.ts): a sentence about delays writes only the real PowerNap
 *   delay count, "$", "kWh", "kg", "%" and "min" figures come from fields of that unit, and a
 *   "saved" kWh is a saved figure, not a missed one.
 * - Wording: no "MRI is off", nothing that sounds like a clearance, no hype (src/ai/text-guards.ts).
 * - Prep suggestions: exactly one per top category, in the input's order. Each is patient-facing
 *   (Adopt puts it on the patient page), so a tip that is too long, holds a number, or sounds
 *   like advice or a clearance is replaced by the canned, reviewed tip for that category
 *   (PREP_TIPS); the rest of the summary still counts. Staff can edit any tip before adopting it.
 * - Cached by hash of the input (src/ai/cache.ts); with AI_PROVIDER=mock only the cache answers.
 */
import { z } from 'zod';
import { WeeklySummarySchema } from '@/lib/actions';
import { aiConfig } from '@/lib/config';
import { CONCERN_CATEGORIES, type ISO, type WeeklySummary } from '@/lib/types';
import { cacheGet, cacheKey, cacheSet } from './cache';
import { isGroundedWithTimes, writtenNumbers } from './grounding';
import { liveAiEnabled, structuredCall } from './provider';
import { summaryFactProblem } from './summary-facts';
import { PREP_TIPS, type SummaryInput } from './summary-template';
import { clearanceProblem, wordingProblem } from './text-guards';

/**
 * Length caps, measured in a browser at 1280×720 (normal and ?present=1) with text at the caps.
 * The template on the scripted day: paragraphs 288 + 182 + 116 characters, actions up to 78,
 * canned prep tips up to 104.
 */
export const SUMMARY_PARAGRAPH_MAX = 300;
export const SUMMARY_TEXT_MAX = 600;
export const SUMMARY_ACTION_MAX = 80;
export const PREP_TIP_MAX = 110;
export const SUMMARY_ACTIONS = 3;

/** What the model returns. Lengths and counts are checked after (structured outputs do not enforce them). */
export const SummaryLlmSchema = z.object({
  care: z.string().describe('Care paragraph, 2 or 3 short plain sentences, at most 40 words'),
  cost: z.string().describe('Cost paragraph, 2 or 3 short plain sentences, at most 40 words'),
  carbon: z.string().describe('Carbon paragraph, 1 or 2 short plain sentences naming the CO2 factor in use'),
  actions: z.array(z.string()).describe('Exactly three next actions, at most 12 words each'),
  prepSuggestions: z.array(z.object({
    category: z.enum(CONCERN_CATEGORIES),
    text: z.string().describe('Patient-facing tip, plain words, at most 18 words'),
  })).describe('One per category in topCategories, same order'),
});
export type SummaryLlm = z.infer<typeof SummaryLlmSchema>;

/** A guarded summary without source and time: what is cached. */
export type GuardedSummary = Omit<WeeklySummary, 'source' | 'at'>;

/** Words a patient-facing tip may not use (rules 5, 6): no advice, no diagnosis, no clearance. */
const PATIENT_UNSAFE = /\b(?:safe|cleared?|clearance|approved?|guarantee\w*|diagnos\w*|doses?|dosage|stop taking|should take|prescri\w*)\b/i;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Apply the fences to a model result (or a cached one). Pure. Returns the summary text to
 * store, or null when the whole result must be discarded (the template stands).
 */
export function guardSummary(raw: SummaryLlm, input: SummaryInput): GuardedSummary | null {
  const care = clean(raw.care);
  const cost = clean(raw.cost);
  const carbon = clean(raw.carbon);
  const actions = raw.actions.map(clean);
  if ([care, cost, carbon].some((p) => !p || p.length > SUMMARY_PARAGRAPH_MAX)) return null;
  if (care.length + cost.length + carbon.length > SUMMARY_TEXT_MAX) return null;
  if (actions.length !== SUMMARY_ACTIONS || actions.some((a) => !a || a.length > SUMMARY_ACTION_MAX)) return null;
  // §12: label the CO2 factor in use, with its value from the input.
  if (!writtenNumbers(carbon).some((w) => w.value === input.carbon.kgCo2PerKwh)) return null;

  const top = input.topCategories.slice(0, 3).map((t) => t.category);
  const given = new Map(raw.prepSuggestions.map((p) => [p.category, clean(p.text)]));
  if (raw.prepSuggestions.length !== top.length || top.some((c) => !given.has(c))) return null;
  const prepSuggestions = top.map((category) => {
    const text = given.get(category)!;
    const ok = text && text.length <= PREP_TIP_MAX && !/\d/.test(text) && !PATIENT_UNSAFE.test(text)
      && !clearanceProblem(text) && !wordingProblem([text]);
    return { category, text: ok ? text : PREP_TIPS[category] };
  });

  const texts = [care, cost, carbon, ...actions, ...prepSuggestions.map((p) => p.text)];
  // The input holds no clock times, so isGroundedWithTimes refuses any time ("4:00" is not 4 and 0).
  if (!isGroundedWithTimes(texts, input) || summaryFactProblem(texts, input) || wordingProblem(texts)) return null;
  return { care, cost, carbon, actions, prepSuggestions };
}

export const SUMMARY_SYSTEM = `You write the weekly summary for the manager of an imaging department (MRI and CT): three short paragraphs under the headings Care, Cost and Carbon, three next actions, and one prep tip for patients per top concern category. The input is JSON computed by the app for the last "days" days, today included so far.

Care: freed slots filled from the standby list, the share of concerns resolved before the patient arrived, the median minutes from a patient's message to a named owner, how often patients rated answers helpful, and patient delays caused by PowerNap today (the goal is always 0). Cost: kWh saved by finished naps and its dollars at the price per kWh in the input, plus the kWh offered but not taken. Energy dollars are modest; do not oversell them. Carbon: kg CO2 avoided, and name the factor in use: write its kg CO2 per kWh value from the input and say whether it is EPA's factor for electricity used (factor "used") or avoided (factor "avoided"); "custom" means the factor set on the About page.

Keep it short: it must fit one screen. Each paragraph: 2 or 3 short plain sentences, at most 40 words; all three paragraphs together at most 90 words. Calm and factual. No hype words and no exclamation marks. Skip any measure whose value is null.

actions: exactly 3, each one short sentence of at most 12 words, something a manager can do this week. Name scanners by their id (MR-2). Rank scanners, never people. Never suggest making patients wait to save energy: patient care comes first, then staff workload, then energy.

prepSuggestions: one per category in topCategories, in the same order, with that category. Each is shown to patients before their scan: plain words at about a 6th-grade level, at most 18 words, inviting them to tell the team before the visit. No numbers, no medical advice, no diagnosis, and never say or imply that they are safe, cleared or approved.

Numbers: copy every number exactly as the input writes it, and only next to what it measures (the delay count only when you talk about delays, saved kWh only as saved, missed kWh only as missed). Never calculate, add, compare, round differently or estimate a number of your own. Write no clock times or dates. Write "CO2" for carbon dioxide.

MRI wording: the magnet is always on. Say "power-save", "eco" or "standby". Never say an MRI is off, turned off, shut down or powered down.`;

/** The user turn: the app's numbers as JSON. Nothing in it is patient free text. */
export function summaryUserMessage(input: SummaryInput): string {
  return `Numbers for the weekly summary:\n${JSON.stringify(input, null, 1)}`;
}

export interface AiSummaryDeps {
  live: () => boolean;
  call: (input: SummaryInput) => Promise<SummaryLlm | null>;
}

const defaultDeps: AiSummaryDeps = {
  live: liveAiEnabled,
  call: (input) => structuredCall({
    job: 'summary', model: aiConfig().modelSmart, system: SUMMARY_SYSTEM, user: summaryUserMessage(input),
    schema: SummaryLlmSchema, effort: 'low', maxTokens: 4000,
  }),
};

/** The cache key the app and the bake use for a summary input. */
export const summaryCacheKey = (input: SummaryInput) => cacheKey('summary', input);

function stamp(g: GuardedSummary, source: 'llm' | 'cache', at: ISO): WeeklySummary | null {
  const s = WeeklySummarySchema.safeParse({ ...g, source, at });
  return s.success ? s.data : null;
}

/**
 * Cache first, then the model (when live). Never throws; null means "keep the template".
 * `at` stamps the summary: the sim time its input was taken.
 */
export async function aiSummary(input: SummaryInput, at: ISO, deps: AiSummaryDeps = defaultDeps): Promise<WeeklySummary | null> {
  try {
    const key = summaryCacheKey(input);
    const cached = SummaryLlmSchema.safeParse(cacheGet(key));
    if (cached.success) {
      const g = guardSummary(cached.data, input);   // re-checked: the file can be edited by hand
      if (g) return stamp(g, 'cache', at);
    }
    if (!deps.live()) return null;
    const raw = await deps.call(input);
    const g = raw && guardSummary(raw, input);
    if (!g) {
      if (raw) console.warn('[ai:summary] model result failed the guards (lengths, grounding, factor or wording); the template stands');
      return null;
    }
    cacheSet(key, g);
    return stamp(g, 'llm', at);
  } catch (err) {
    console.warn('[ai:summary] failed; the template stands', err instanceof Error ? err.message : err);
    return null;
  }
}
