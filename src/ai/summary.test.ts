/** The LLM weekly summary (src/ai/summary.ts): its fences and the cache-first call, with a fake model (no network). */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import seedJson from '../../data/seed.json';
import { WeeklySummarySchema } from '@/lib/actions';
import { DEMO_DATE, resolveAssumptions } from '@/lib/config';
import { FIXTURE_NAP_T2 } from '@/lib/fixtures';
import { atLocal } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { impactSnapshot } from '@/engine/metrics';
import { cacheEntries, cacheGet, resetCacheForTests } from './cache';
import { isGroundedWithTimes } from './grounding';
import {
  aiSummary, guardSummary, PREP_TIP_MAX, SUMMARY_ACTION_MAX, summaryCacheKey, SUMMARY_PARAGRAPH_MAX, SUMMARY_TEXT_MAX, type SummaryLlm,
} from './summary';
import { PREP_TIPS, summaryInput, summaryMatchesInput, templateSummary, type SummaryInput } from './summary-template';

const at = (hhmm: string) => atLocal(DEMO_DATE, hhmm);
const STATE: AppState = (() => {
  const s = structuredClone(seedJson as unknown as AppState);
  s.clock.now = at('19:05');
  for (const sc of s.scanners) sc.power = { state: 'ready', since: at('07:00') };
  s.naps.push({ ...FIXTURE_NAP_T2, status: 'completed', realizedKwh: 9.03 });
  return s;
})();
const A = resolveAssumptions();
const INPUT: SummaryInput = summaryInput(impactSnapshot(STATE, A), A);

/** A summary a careful model could write: every number copied from the input. */
function good(i: SummaryInput = INPUT): SummaryLlm {
  return {
    care: `In the last ${i.days} days, ${i.care.slotsRescued} freed slots were filled from the standby list. PowerNap caused ${i.care.patientDelaysToday} patient delays today.`,
    cost: `Finished naps saved ${i.cost.savedKwh} kWh, about $${i.cost.savedUsd} at $${i.cost.usdPerKwh} per kWh. The dollars are modest.`,
    carbon: `That avoided about ${i.carbon.savedKgCo2} kg CO2, at ${i.carbon.kgCo2PerKwh} kg CO2 per kWh, EPA's factor for electricity used.`,
    actions: [
      'Review declined cards with the technologists at the weekly huddle.',
      `Adopt the prep tip for ${i.topCategories[0].label.toLowerCase()}.`,
      'Remind patients to send concerns early from their visit link.',
    ],
    prepSuggestions: i.topCategories.slice(0, 3).map((t) => ({ category: t.category, text: `Tell us before your visit if ${t.label.toLowerCase()} is on your mind.` })),
  };
}

beforeEach(() => { resetCacheForTests(); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => { resetCacheForTests(); });

describe('guardSummary (the fences)', () => {
  it('keeps three grounded paragraphs, three actions and one tip per top category', () => {
    const g = guardSummary(good(), INPUT);
    expect(g).not.toBeNull();
    expect(g!.prepSuggestions.map((p) => p.category)).toEqual(INPUT.topCategories.slice(0, 3).map((t) => t.category));
    expect(WeeklySummarySchema.safeParse({ ...g, source: 'llm', at: STATE.clock.now }).success).toBe(true);
  });

  it('discards the whole summary for a number that is not in the input', () => {
    expect(guardSummary({ ...good(), cost: 'Naps saved 12,345.6 kWh this week.' }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), actions: ['Cut missed energy by 50% next week.', 'b', 'c'] }, INPUT)).toBeNull();
  });

  it('needs the CO2 factor in use named in the Carbon paragraph', () => {
    expect(guardSummary({ ...good(), carbon: `That avoided about ${INPUT.carbon.savedKgCo2} kg CO2.` }, INPUT)).toBeNull();
  });

  it('needs exactly three actions and paragraphs that fit the screen', () => {
    expect(guardSummary({ ...good(), actions: good().actions.slice(0, 2) }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), actions: [...good().actions, 'A fourth one.'] }, INPUT)).toBeNull();
    const words = (n: number) => 'Plain words. '.repeat(Math.ceil(n / 13) + 1).slice(0, n).trim();
    expect(guardSummary({ ...good(), care: words(SUMMARY_PARAGRAPH_MAX + 1) }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: ' ' }, INPUT)).toBeNull();
    // Each paragraph under its cap, all three over the total (the carbon paragraph keeps its factor).
    const carbon = good().carbon;
    const rest = Math.ceil((SUMMARY_TEXT_MAX - carbon.length) / 2) + 1;
    expect(rest).toBeLessThanOrEqual(SUMMARY_PARAGRAPH_MAX);
    expect(guardSummary({ ...good(), care: words(rest), cost: words(rest) }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: words(rest - 5), cost: words(rest - 5) }, INPUT)).not.toBeNull();
    expect(guardSummary({ ...good(), actions: [words(SUMMARY_ACTION_MAX + 1), 'b', 'c'] }, INPUT)).toBeNull();
  });

  it('the template on the scripted day fits the same caps', () => {
    const t = templateSummary(INPUT, STATE.clock.now);
    expect(Math.max(t.care.length, t.cost.length, t.carbon.length)).toBeLessThanOrEqual(SUMMARY_PARAGRAPH_MAX);
    expect(t.care.length + t.cost.length + t.carbon.length).toBeLessThanOrEqual(SUMMARY_TEXT_MAX);
    expect(Math.max(...t.actions.map((a) => a.length))).toBeLessThanOrEqual(SUMMARY_ACTION_MAX);
    expect(Math.max(...Object.values(PREP_TIPS).map((p) => p.length))).toBeLessThanOrEqual(PREP_TIP_MAX);
  });

  it('discards hype, clearance wording and "MRI off"', () => {
    expect(guardSummary({ ...good(), care: 'An amazing week for patients.' }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: 'Every implant question was cleared for scanning.' }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), actions: ['Turn the MRI off at night.', 'b', 'c'] }, INPUT)).toBeNull();
  });

  it('needs one tip per top category, and swaps an unsafe or numbered tip for the reviewed canned one', () => {
    const top = INPUT.topCategories.slice(0, 3);
    expect(guardSummary({ ...good(), prepSuggestions: good().prepSuggestions.slice(0, 2) }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), prepSuggestions: [...good().prepSuggestions.slice(0, 2), { category: 'logistics', text: 'Parking is free.' }] }, INPUT)).toBeNull();
    const tips = good().prepSuggestions;
    tips[0] = { ...tips[0], text: 'Do not worry: you will be safe in the scanner.' };
    tips[1] = { ...tips[1], text: 'Arrive 30 minutes early.' };
    tips[2] = { ...tips[2], text: `Tell us early. ${'Plain words. '.repeat(10)}`.slice(0, PREP_TIP_MAX + 1) };
    const g = guardSummary({ ...good(), prepSuggestions: tips }, INPUT)!;
    expect(g.prepSuggestions[0]).toEqual({ category: top[0].category, text: PREP_TIPS[top[0].category] });
    expect(g.prepSuggestions[1]).toEqual({ category: top[1].category, text: PREP_TIPS[top[1].category] });
    expect(g.prepSuggestions[2]).toEqual({ category: top[2].category, text: PREP_TIPS[top[2].category] });
    expect(guardSummary(good(), INPUT)!.prepSuggestions[2].text).toBe(good().prepSuggestions[2].text);
  });
});

describe('guardSummary: times and numbers in their own fields', () => {
  const withActions = (first: string): SummaryLlm => ({ ...good(), actions: [first, good().actions[1], good().actions[2]] });

  it('refuses any clock time: the input has none (§10: the LLM never produces times)', () => {
    expect(guardSummary(withActions('Review MR-1 cards at 4:00 on Friday.'), INPUT)).toBeNull();
    expect(guardSummary(withActions('Review MR-1 cards at 16:00 on Friday.'), INPUT)).toBeNull();
    expect(guardSummary(withActions('Review MR-1 cards on Friday.'), INPUT)).not.toBeNull();
  });

  it('writes only the real PowerNap delay count in a sentence about delays (§12: it must be 0)', () => {
    const other = INPUT.care.slotsRescued;
    expect(INPUT.care.patientDelaysToday).toBe(0);
    expect(other).not.toBe(0);
    expect(guardSummary({ ...good(), care: `PowerNap caused ${other} patient delays today.` }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: `${other} freed slots were filled, with 0 patient delays caused by PowerNap.` }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: 'PowerNap caused a few patient delays today.' }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: `${other} freed slots were filled. PowerNap caused no patient delays today.` }, INPUT)).not.toBeNull();
    // With a real delay the sentence must give the count; "no delays" would be false.
    const late: SummaryInput = { ...INPUT, care: { ...INPUT.care, patientDelaysToday: 2 } };
    expect(guardSummary(good(late), late)).not.toBeNull();
    expect(guardSummary({ ...good(late), care: 'PowerNap caused no patient delays today.' }, late)).toBeNull();
  });

  it('keeps saved kWh apart from missed kWh (rule 7), and units on their own fields', () => {
    const { savedKwh, missedKwh, usdPerKwh } = INPUT.cost;
    expect(missedKwh).not.toBe(savedKwh);
    expect(INPUT.scanners.some((s) => s.savedKwh === missedKwh)).toBe(false);
    expect(guardSummary({ ...good(), cost: `Finished naps saved ${missedKwh} kWh at $${usdPerKwh} per kWh.` }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), cost: `Finished naps saved ${savedKwh} kWh, and ${missedKwh} kWh was offered but not taken.` }, INPUT)).not.toBeNull();
    expect(guardSummary({ ...good(), cost: `Finished naps saved ${savedKwh} kWh. Another ${savedKwh} kWh was missed.` }, INPUT)).toBeNull();
    // "$4" grounded by the slot count is not a dollar figure.
    expect(guardSummary({ ...good(), cost: `Finished naps saved ${savedKwh} kWh, about $${INPUT.care.slotsRescued}.` }, INPUT)).toBeNull();
    expect(guardSummary({ ...good(), care: `Owners were named within ${INPUT.care.slotsRescued} min.` }, INPUT)).toBeNull();
  });
});

describe('summaryMatchesInput (/impact shows a stored AI summary only while its numbers are current)', () => {
  it('matches its own input, and stops matching when the price changes', () => {
    const s = { ...guardSummary(good(), INPUT)!, source: 'llm' as const, at: STATE.clock.now };
    expect(summaryMatchesInput(s, INPUT)).toBe(true);
    const a = resolveAssumptions({ ELECTRICITY_USD_PER_KWH: 0.2 });
    expect(summaryMatchesInput(s, summaryInput(impactSnapshot(STATE, a), a))).toBe(false);
  });

  it('stops matching once PowerNap has caused a delay, even when "0" is still a number in the input', () => {
    const s = { ...guardSummary(good(), INPUT)!, source: 'llm' as const, at: STATE.clock.now };
    const late: SummaryInput = { ...INPUT, care: { ...INPUT.care, patientDelaysToday: 1 } };
    // Plain grounding still finds every number (a 0 elsewhere grounds "0 patient delays")...
    expect(isGroundedWithTimes([s.care, s.cost, s.carbon, ...s.actions], late)).toBe(true);
    // ...but the delay sentence no longer says the delay count, so /impact shows the template.
    expect(summaryMatchesInput(s, late)).toBe(false);
  });

  it('the template always matches its own input', () => {
    expect(summaryMatchesInput(templateSummary(INPUT, STATE.clock.now), INPUT)).toBe(true);
  });
});

describe('aiSummary (cache first, then the model)', () => {
  const live = (out: SummaryLlm | null | Error) => ({
    live: () => true,
    call: vi.fn(async () => { if (out instanceof Error) throw out; return out; }),
  });

  it('with AI_PROVIDER=mock and no cache entry: null, and the model is never called', async () => {
    const deps = { live: () => false, call: vi.fn() };
    expect(await aiSummary(INPUT, STATE.clock.now, deps)).toBeNull();
    expect(deps.call).not.toHaveBeenCalled();
  });

  it('answers from the cache (source cache)', async () => {
    resetCacheForTests({ [summaryCacheKey(INPUT)]: good() });
    const s = await aiSummary(INPUT, STATE.clock.now, { live: () => false, call: vi.fn() });
    expect(s).toMatchObject({ source: 'cache', at: STATE.clock.now, care: good().care });
  });

  it('calls the model when live, guards and caches the result (source llm)', async () => {
    const s = await aiSummary(INPUT, STATE.clock.now, live(good()));
    expect(s?.source).toBe('llm');
    expect(cacheGet(summaryCacheKey(INPUT))).toEqual(guardSummary(good(), INPUT));
  });

  it('returns null and caches nothing when the model fails, throws or fails the guards', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await aiSummary(INPUT, STATE.clock.now, live(null))).toBeNull();
    expect(await aiSummary(INPUT, STATE.clock.now, live(new Error('boom')))).toBeNull();
    expect(await aiSummary(INPUT, STATE.clock.now, live({ ...good(), care: 'We saved 9,999 kWh.' }))).toBeNull();
    expect(cacheEntries()).toEqual({});
  });
});
