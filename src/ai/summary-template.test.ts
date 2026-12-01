import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { DEMO_DATE, resolveAssumptions } from '../lib/config.ts';
import { WeeklySummarySchema, ActionSchema } from '../lib/actions.ts';
import { FIXTURE_NAP_T2 } from '../lib/fixtures.ts';
import { atLocal } from '../lib/format.ts';
import { CONCERN_CATEGORIES, type AppState } from '../lib/types.ts';
import { impactSnapshot } from '../engine/metrics.ts';
import { isGrounded, ungroundedNumbers } from './grounding.ts';
import { CATEGORY_LABEL, PREP_TIPS, summaryInput, templateSummary } from './summary-template.ts';

const SEED = seedJson as unknown as AppState;
const A = resolveAssumptions();
const at = (hhmm: string) => atLocal(DEMO_DATE, hhmm);

const AFTER_LUNCH: AppState = (() => {
  const s = structuredClone(SEED);
  s.clock.now = at('14:12');
  // The seed's scanners are still in last night's naps; by 2:12 PM the real clock has woken them.
  for (const sc of s.scanners) sc.power = { state: 'ready', since: at('07:00') };
  s.naps.push({ ...FIXTURE_NAP_T2, status: 'completed', realizedKwh: 9.03 });
  return s;
})();

function build(state: AppState, a = A) {
  const input = summaryInput(impactSnapshot(state, a), a);
  return { input, summary: templateSummary(input, state.clock.now) };
}

describe('templateSummary', () => {
  it.each([['the seed', SEED], ['after the lunch nap', AFTER_LUNCH]] as const)('on %s: valid for ai.summary and every number grounded in its input', (_n, state) => {
    const { input, summary } = build(state);
    expect(WeeklySummarySchema.safeParse(summary).success).toBe(true);
    const texts = [summary.care, summary.cost, summary.carbon, ...summary.actions];
    for (const t of texts) expect(ungroundedNumbers(t, input), t).toEqual([]);
    expect(isGrounded(texts, input)).toBe(true);
    expect(summary.source).toBe('fallback');
  });

  it('says how many days, the week’s saved kWh and dollars, and 0 patient delays', () => {
    const { input, summary } = build(AFTER_LUNCH);
    expect(input.days).toBe(7);
    expect(summary.care).toMatch(/^Over the last 7 days, /);
    expect(summary.care).toContain('PowerNap caused 0 patient delays today.');
    expect(summary.cost).toContain(`saved ${input.cost.savedKwh.toFixed(1)} kWh, about $${input.cost.savedUsd.toFixed(2)} at $0.13 per kWh`);
    expect(summary.carbon).toContain('0.394 kg CO2 per kWh (EPA’s factor for electricity used)');
  });

  it('follows the price and CO2 factor in use', () => {
    const a = resolveAssumptions({ ELECTRICITY_USD_PER_KWH: 0.2, GRID_KG_CO2_PER_KWH: 0.672 });
    const { input, summary } = build(AFTER_LUNCH, a);
    expect(summary.cost).toContain('at $0.20 per kWh');
    expect(summary.carbon).toContain('0.672 kg CO2 per kWh (EPA’s factor for electricity avoided)');
    expect(isGrounded([summary.cost, summary.carbon], input)).toBe(true);
  });

  it('gives at most 3 actions, naming scanners by id', () => {
    const { summary } = build(AFTER_LUNCH);
    expect(summary.actions.length).toBeGreaterThan(0);
    expect(summary.actions.length).toBeLessThanOrEqual(3);
    expect(summary.actions[0]).toMatch(/^Review declined and expired cards on (MR|CT)-\d: \d+% capture rate/);
  });

  it('suggests prep tips for the top 3 categories, each a valid prep.adopt', () => {
    const { input, summary } = build(SEED);
    expect(summary.prepSuggestions.map((p) => p.category)).toEqual(input.topCategories.slice(0, 3).map((t) => t.category));
    for (const p of summary.prepSuggestions) {
      expect(ActionSchema.safeParse({ type: 'prep.adopt', tip: p.text, category: p.category }).success).toBe(true);
    }
  });
});

describe('labels and tips', () => {
  it('cover every category, and tips stay short and plain', () => {
    for (const c of CONCERN_CATEGORIES) {
      expect(CATEGORY_LABEL[c]).toBeTruthy();
      expect(PREP_TIPS[c].length).toBeLessThanOrEqual(140);
      // Rule 5: never a promise of clearance.
      expect(PREP_TIPS[c]).not.toMatch(/\b(safe|cleared|approved)\b/i);
    }
  });
});
