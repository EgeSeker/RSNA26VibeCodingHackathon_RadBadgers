import { describe, expect, it } from 'vitest';
import seedJson from '../../../data/seed.json';
import { DEMO_DATE, resolveAssumptions } from '@/lib/config';
import { FIXTURE_NAP_T2 } from '@/lib/fixtures';
import { atLocal } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { impactSnapshot, whatIfDefaults } from '@/engine/metrics';
import { dayLabel, impactView, impactViews, meanOf, parseWhatIf, whatIfFields, whatIfView } from './impact-model';

const SEED = seedJson as unknown as AppState;
const at = (hhmm: string) => atLocal(DEMO_DATE, hhmm);

function seedWith(mutate?: (s: AppState) => void): AppState {
  const s = structuredClone(SEED);
  mutate?.(s);
  return s;
}

/** The demo day after the Marcus lunch nap (T2) completed and one standby patient was backfilled. */
const AFTER_LUNCH = seedWith((s) => {
  s.clock.now = at('14:12');
  s.naps.push({ ...FIXTURE_NAP_T2, status: 'completed', realizedKwh: 9.03 });
  const elena = s.slots.find((x) => x.id === 'slot-elena')!;
  elena.status = 'moved';
  s.slots.push({
    id: 'slot-priya', scannerId: 'MR-2', kind: 'exam', patientId: 'pt-priya', start: at('10:50'), end: at('11:15'),
    priority: 'routine', status: 'completed', backfilledFrom: 'slot-elena',
  });
});

describe('impactView', () => {
  it('the hero is today’s realized energy with its dollars and CO2 (T2: 9.0 kWh, $1.17, 3.6 kg)', () => {
    const v = impactView(AFTER_LUNCH);
    expect(v.hero).toEqual({ kwh: '9.0 kWh', usd: '$1.17', co2: '3.6 kg CO2' });
    expect(v.clock).toBe('Tue, Dec 1 · 2:12 PM');
  });

  it('projections are shown apart from the realized hero', () => {
    const s = seedWith((x) => { x.naps.push({ ...FIXTURE_NAP_T2, status: 'accepted' }); });
    const v = impactView(s);
    expect(v.hero.kwh).toBe('0.0 kWh');
    expect(v.projected).toEqual({ inProgress: '9.0 kWh', planned: '0.0 kWh' });
  });

  it('shows 0 patient delays on the seed, and a count when a nap would make a patient wait', () => {
    expect(impactView(SEED).delays).toEqual({ count: 0, ok: true, text: '0 patient delays caused by PowerNap' });
    const late = seedWith((x) => { x.naps.push({ ...FIXTURE_NAP_T2, status: 'accepted', readyAt: at('14:15') }); });
    expect(impactView(late).delays).toEqual({ count: 1, ok: false, text: '1 patient delay caused by PowerNap' });
  });

  it('Care shows a rescued slot with its minutes; the week adds history', () => {
    const v = impactView(AFTER_LUNCH);
    const row = v.care.find((r) => r.label === 'Slots rescued')!;
    expect(row.today).toBe('1 · 25 min');
    const snap = impactSnapshot(AFTER_LUNCH, resolveAssumptions());
    expect(row.week).toBe(`${snap.week.slotsRescued}`);
  });

  it('care numbers with no data yet show a dash, never a fake 0%', () => {
    const v = impactView(SEED);
    expect(v.care.find((r) => r.label === 'Resolved before arrival')!.today).toBe('—');
    expect(v.care.find((r) => r.label === 'Feedback “helpful”')!.today).toBe('—');
  });

  it('Cost and Carbon follow the assumptions in state', () => {
    const s = structuredClone(AFTER_LUNCH);
    s.assumptions = { ELECTRICITY_USD_PER_KWH: 0.2, GRID_KG_CO2_PER_KWH: 0.672 };
    const v = impactView(s);
    expect(v.cost[0]).toMatchObject({ label: 'Saved', today: '$1.81' });   // 9.03 × 0.20
    expect(v.carbon[0]).toMatchObject({ today: '6.1 kg CO2' });            // 9.03 × 0.672
    expect(v.co2Note).toMatch(/0\.672 .*avoided/);
    expect(v.priceNote).toBe('$0.20 per kWh');
  });

  it('the leaderboard lists CT-ED last as exempt, with table precision kWh', () => {
    const v = impactView(SEED);
    const last = v.leaderboard.at(-1)!;
    expect(last).toMatchObject({ scannerId: 'CT-ED', exempt: true, rank: '—', captureText: 'Always ready — exempt' });
    expect(v.leaderboard[0].rank).toBe('1');
    expect(v.leaderboard[0].savedText).toMatch(/^\d+\.\d{2} kWh$/);
  });

  it('the chart has 7 days, oldest first, ending with today', () => {
    const v = impactView(AFTER_LUNCH);
    expect(v.days).toHaveLength(7);
    expect(v.days.at(-1)).toEqual({ date: DEMO_DATE, label: 'Today', kwh: 9.03, partial: true });
    expect(v.days[0].label).toBe('Wed');   // Nov 25, 2026
  });
});

describe('helpers', () => {
  it('meanOf skips nulls and rounds', () => {
    expect(meanOf([60, null, 71])).toBe(66);
    expect(meanOf([null])).toBeNull();
  });

  it('dayLabel gives the weekday, or Today', () => {
    expect(dayLabel({ date: '2026-11-30', partial: false })).toBe('Mon');
    expect(dayLabel({ date: DEMO_DATE, partial: true })).toBe('Today');
  });
});

describe('trends tab', () => {
  it('shows the template summary until the server stores an AI one', () => {
    const t = impactViews(SEED).trends;
    expect(t.sourceLabel).toBe('Template');
    expect(t.summary.source).toBe('fallback');
    const withAi = { ...SEED, weeklySummary: { ...t.summary, care: 'AI care text.', source: 'llm' as const } };
    expect(impactViews(withAi).trends).toMatchObject({ sourceLabel: 'AI', summary: { care: 'AI care text.' } });
    // A stored template does not count as AI.
    const storedTemplate = { ...SEED, weeklySummary: { ...t.summary, care: 'old', source: 'fallback' as const } };
    expect(impactViews(storedTemplate).trends.summary.care).not.toBe('old');
  });

  it('shows a stored AI summary only while its numbers match the screen, else the live template (rule 7)', () => {
    const t = impactViews(SEED).trends;
    const ai = { ...SEED, weeklySummary: { ...t.summary, source: 'llm' as const } };
    expect(impactViews(ai).trends.sourceLabel).toBe('AI');
    const stale = { ...SEED, weeklySummary: { ...t.summary, cost: 'Finished naps saved 12,345.6 kWh.', source: 'llm' as const } };
    expect(impactViews(stale).trends).toMatchObject({ sourceLabel: 'Template', summary: { source: 'fallback' } });
    const repriced = { ...ai, assumptions: { ...SEED.assumptions, ELECTRICITY_USD_PER_KWH: 0.2 } };
    expect(impactViews(repriced).trends.sourceLabel).toBe('Template');
  });

  it('draws the top 6 categories over 7 days, largest first, and folds the rest', () => {
    const t = impactViews(SEED).trends;
    expect(t.categories.length).toBeLessThanOrEqual(6);
    expect(t.categories[0].share).toBe(1);
    const counts = t.categories.map((c) => c.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
    const total = impactSnapshot(SEED, resolveAssumptions()).week.days
      .flatMap((d) => Object.values(d.concernsByCategory)).reduce((s, n) => s + (n ?? 0), 0);
    expect(counts.reduce((s, n) => s + n, 0) + t.others.count).toBe(total);
  });

  it('gives a care row per day and a prep tip for each of the top 3 categories', () => {
    const t = impactViews(SEED).trends;
    expect(t.careDays.map((d) => d.label)).toEqual(['Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Today']);
    expect(t.prep.map((p) => p.category)).toEqual(t.categories.slice(0, 3).map((c) => c.category));
    expect(t.prep[0].count).toBe(t.categories[0].count);
  });

  it('knows which tips were adopted', () => {
    const tip = impactViews(SEED).trends.prep[0].tip;
    expect(impactViews({ ...SEED, prepTips: [tip] }).trends.adopted).toEqual([tip]);
  });
});

describe('what-if tab', () => {
  it('formats a year with grouping, tonnes of CO2 and dollars per scanner', () => {
    const v = whatIfView({ scanners: 5, napsPerDay: 2, kwhPerNap: 10, daysPerYear: 365 }, SEED);
    expect(v).toEqual({
      kwh: '36,500 kWh', usd: '$4,745', co2: '14.4 t CO2', usdPerScanner: '$949',
      priceNote: '$0.13 per kWh', co2Note: '0.394 kg CO2 per kWh',
    });
  });

  it('follows the price and CO2 factor set on About', () => {
    const s = { ...SEED, assumptions: { ELECTRICITY_USD_PER_KWH: 0.2, GRID_KG_CO2_PER_KWH: 0.672 } };
    expect(whatIfView({ scanners: 1, napsPerDay: 1, kwhPerNap: 1, daysPerYear: 100 }, s)).toMatchObject({ usd: '$20', co2: '67 kg CO2' });
  });

  it('explains where each default came from', () => {
    const fields = whatIfFields(whatIfDefaults(SEED));
    expect(fields.map((f) => f.key)).toEqual(['scanners', 'napsPerDay', 'kwhPerNap', 'daysPerYear']);
    expect(fields[0].hint).toBe('Lakeside has 5; the ED CT never rests.');
    expect(fields[2].hint).toMatch(/^The last 6 full days averaged \d+\.\d kWh per scanner per day, split over 2 naps\.$/);
  });

  it('accepts only numbers inside the bounds', () => {
    expect(parseWhatIf('scanners', '12')).toBe(12);
    expect(parseWhatIf('scanners', '0')).toBeNull();
    expect(parseWhatIf('daysPerYear', '400')).toBeNull();
    expect(parseWhatIf('kwhPerNap', ' 24.8 ')).toBe(24.8);
    expect(parseWhatIf('napsPerDay', '')).toBeNull();
    expect(parseWhatIf('napsPerDay', 'two')).toBeNull();
  });
});
