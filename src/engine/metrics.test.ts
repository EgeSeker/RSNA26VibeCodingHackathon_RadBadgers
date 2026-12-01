import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { CO2_FACTOR_AVOIDED, DEMO_DATE, resolveAssumptions } from '../lib/config.ts';
import { FIXTURE_NAP_T1, FIXTURE_NAP_T2 } from '../lib/fixtures.ts';
import { atLocal } from '../lib/format.ts';
import type { AppState, Concern, Nap, Scanner, Slot } from '../lib/types.ts';
import {
  captureRate, co2Factor, co2Kg, costUsd, energyTotals, feedbackHelpfulPct, impactSnapshot, lastDays,
  medianMinToOwner, napCausedDelays, napMissedKwh, napRealizedKwh, napsOn, resolvedBeforeArrival,
  savedSoFarKwh, scannerLeaderboard, slotsRescued, sumPerScanner, todaySummary, topCategories,
  DEFAULT_NAPS_PER_DAY, whatIf, whatIfDefaults,
} from './metrics.ts';

const SEED = seedJson as unknown as AppState;
const A = resolveAssumptions();
const at = (hhmm: string) => atLocal(DEMO_DATE, hhmm);

function seedWith(mutate?: (s: AppState) => void): AppState {
  const s = structuredClone(SEED);
  mutate?.(s);
  return s;
}
const scanner = (s: AppState, id: string): Scanner => s.scanners.find((x) => x.id === id)!;
const nap = (over: Partial<Nap>): Nap => ({ ...FIXTURE_NAP_T2, ...over });

/** A concern on `slotId`, with only the fields metrics read filled in meaningfully. */
function concern(id: string, slotId: string, over: Partial<Concern> = {}): Concern {
  return {
    id, slotId, patientId: 'pt-x', createdAt: at('07:00'), source: 'patient',
    rawText: '', language: 'en', englishText: '', category: 'other', severity: 'needs_action',
    ownerRole: 'nurse', resolveBy: at('09:00'), status: 'new',
    ai: { summary: '', suggestedActions: [], redFlags: [], replyDraft: '', source: 'fallback' },
    ...over,
  };
}

/** [case, kWh, dollars at $0.13/kWh, kg CO2 at 0.394 kg/kWh] from the golden table. */
const GOLDEN: [string, number, number, number][] = [
  ['T1', FIXTURE_NAP_T1.projectedKwh, 1.36, 4.12],
  ['T2', FIXTURE_NAP_T2.projectedKwh, 1.17, 3.56],
  ['T6', 57.333, 7.45, 22.59],
];

describe('cost and carbon (golden numbers, §7.5)', () => {
  it.each(GOLDEN)('%s: %f kWh → $%f and %f kg CO2', (_t, kwh, usd, kg) => {
    expect(costUsd(kwh, A)).toBeCloseTo(usd, 2);
    expect(co2Kg(kwh, A)).toBeCloseTo(kg, 2);
  });

  it('uses the assumptions in state, not the defaults', () => {
    const a = resolveAssumptions({ ELECTRICITY_USD_PER_KWH: 0.2, GRID_KG_CO2_PER_KWH: CO2_FACTOR_AVOIDED });
    expect(costUsd(10, a)).toBeCloseTo(2, 6);
    expect(co2Kg(10, a)).toBeCloseTo(6.72, 6);
  });

  it('labels the CO2 factor in use', () => {
    expect(co2Factor(A)).toEqual({ kgPerKwh: 0.394, label: expect.stringMatching(/electricity used/) });
    expect(co2Factor(resolveAssumptions({ GRID_KG_CO2_PER_KWH: 0.672 })).label).toMatch(/avoided/);
    expect(co2Factor(resolveAssumptions({ GRID_KG_CO2_PER_KWH: 0.5 })).label).toMatch(/custom/);
  });
});

describe('realized, projected and missed stay separate (rule 7)', () => {
  it('only completed and woken-early naps are realized', () => {
    expect(napRealizedKwh(nap({ status: 'completed', realizedKwh: 9.03 }))).toBe(9.03);
    expect(napRealizedKwh(nap({ status: 'woken_early', realizedKwh: 2.5 }))).toBe(2.5);
    for (const status of ['planned', 'offered', 'accepted', 'napping', 'waking', 'declined', 'expired', 'vetoed'] as const) {
      expect(napRealizedKwh(nap({ status, realizedKwh: 1 }))).toBe(0);
    }
  });

  it('an expired offer is missed at the saving first offered, not the shrunken refresh', () => {
    expect(napMissedKwh(nap({ status: 'expired', firstProjectedKwh: 10.463, projectedKwh: 4 }))).toBe(10.463);
    expect(napMissedKwh(nap({ status: 'expired', projectedKwh: 4 }))).toBe(4);
  });

  it('exempt declines are not missed; other declines are (§7.2 step 9)', () => {
    for (const r of ['patient_care', 'add_on_expected', 'qa_or_service'] as const) {
      expect(napMissedKwh(nap({ status: 'declined', declineReason: r }))).toBe(0);
    }
    expect(napMissedKwh(nap({ status: 'declined', declineReason: 'not_convenient' }))).toBe(9.03);
    expect(napMissedKwh(nap({ status: 'declined', declineReason: 'other' }))).toBe(9.03);
    expect(napMissedKwh(nap({ status: 'declined' }))).toBe(9.03);
  });

  it('a vetoed nap counts as neither realized nor missed nor projected', () => {
    expect(energyTotals([nap({ status: 'vetoed' })])).toEqual({ realizedKwh: 0, inProgressKwh: 0, plannedKwh: 0, missedKwh: 0 });
  });

  it('sums each bucket on its own', () => {
    const t = energyTotals([
      nap({ id: 'a', status: 'completed', realizedKwh: 9.03 }),
      nap({ id: 'b', status: 'woken_early', realizedKwh: 1 }),
      nap({ id: 'c', status: 'napping', projectedKwh: 5 }),
      nap({ id: 'd', status: 'accepted', projectedKwh: 2 }),
      nap({ id: 'e', status: 'offered', projectedKwh: 3 }),
      nap({ id: 'f', status: 'planned', projectedKwh: 4 }),
      nap({ id: 'g', status: 'expired', projectedKwh: 0.5, firstProjectedKwh: 1.5 }),
      nap({ id: 'h', status: 'declined', declineReason: 'patient_care', projectedKwh: 8 }),
    ]);
    expect(t.realizedKwh).toBeCloseTo(10.03, 6);
    expect(t.inProgressKwh).toBeCloseTo(7, 6);
    expect(t.plannedKwh).toBeCloseTo(7, 6);
    expect(t.missedKwh).toBeCloseTo(1.5, 6);
  });
});

describe('savedSoFarKwh (live counter on /tech)', () => {
  const mr2 = scanner(SEED, 'MR-2');
  const t2 = nap({ status: 'napping' });

  it('counts the minutes spent resting so far: (16.0 − 7.4) kW × 28 min / 60 = 4.013 kWh', () => {
    expect(savedSoFarKwh(t2, mr2, at('12:50'))).toBeCloseTo(4.013, 2);
  });

  it('stops counting at wake start, where it equals T2’s 9.03 kWh', () => {
    expect(savedSoFarKwh(nap({ status: 'waking' }), mr2, at('13:40'))).toBeCloseTo(9.03, 2);
  });

  it('is 0 before the nap rests, and the booked realized kWh once it is finished', () => {
    expect(savedSoFarKwh(nap({ status: 'accepted' }), mr2, at('12:21'))).toBe(0);
    expect(savedSoFarKwh(nap({ status: 'offered' }), mr2, at('12:30'))).toBe(0);
    expect(savedSoFarKwh(nap({ status: 'completed', realizedKwh: 9.03 }), mr2, at('15:00'))).toBe(9.03);
  });
});

describe('capture rate and the scanner leaderboard (§12)', () => {
  it('is realized ÷ (realized + missed), or null with no opportunity', () => {
    expect(captureRate(3, 1)).toBeCloseTo(0.75, 6);
    expect(captureRate(0, 0)).toBeNull();
  });

  it('ranks by capture rate, then kWh; no-opportunity scanners after; CT-ED last and exempt', () => {
    const rows = [
      { scannerId: 'MR-1', realizedKwh: 10, missedKwh: 10 },   // 50%
      { scannerId: 'MR-2', realizedKwh: 9, missedKwh: 1 },     // 90%
      { scannerId: 'MR-3', realizedKwh: 0, missedKwh: 0 },     // no opportunity
      { scannerId: 'CT-1', realizedKwh: 1.8, missedKwh: 0.2 }, // 90%, fewer kWh than MR-2
      { scannerId: 'CT-2', realizedKwh: 0, missedKwh: 2 },     // 0%
      { scannerId: 'CT-ED', realizedKwh: 0, missedKwh: 0 },
    ];
    const board = scannerLeaderboard(SEED.scanners, rows);
    expect(board.map((r) => [r.scannerId, r.rank])).toEqual([
      ['MR-2', 1], ['CT-1', 2], ['MR-1', 3], ['CT-2', 4], ['MR-3', 5], ['CT-ED', undefined],
    ]);
    const ed = board.find((r) => r.scannerId === 'CT-ED')!;
    expect(ed).toMatchObject({ exempt: true, captureRate: null });
  });

  it('adds per-scanner rows across days', () => {
    expect(sumPerScanner([
      [{ scannerId: 'MR-1', realizedKwh: 1, missedKwh: 2 }],
      [{ scannerId: 'MR-1', realizedKwh: 3, missedKwh: 4 }, { scannerId: 'CT-1', realizedKwh: 5, missedKwh: 0 }],
    ])).toEqual([
      { scannerId: 'MR-1', realizedKwh: 4, missedKwh: 6 },
      { scannerId: 'CT-1', realizedKwh: 5, missedKwh: 0 },
    ]);
  });
});

describe('care metrics', () => {
  const slot = (id: string, over: Partial<Slot> = {}): Slot => ({
    id, scannerId: 'MR-2', kind: 'exam', patientId: 'pt-x', start: at('10:50'), end: at('11:15'),
    priority: 'routine', status: 'scheduled', ...over,
  });

  it('slots rescued counts backfilled slots still booked, with their exam minutes', () => {
    const slots = [
      slot('priya', { backfilledFrom: 'slot-elena' }),                   // 25 min
      slot('gone', { backfilledFrom: 'x', status: 'cancelled' }),
      slot('plain'),
    ];
    expect(slotsRescued(slots)).toEqual({ count: 1, minutes: 25 });
    expect(slotsRescued(slots, 500)).toEqual({ count: 1, minutes: 25, usd: 500 });
  });

  it('resolved before arrival: concerns on completed slots resolved before the slot started', () => {
    const s = seedWith((x) => {
      x.slots = [slot('done1', { status: 'completed' }), slot('done2', { status: 'completed' }), slot('later')];
      const res = (when: string) => ({ outcome: 'plan_in_place' as const, note: '', extraSetupMin: 0, by: 'Dana K.', at: at(when) });
      x.concerns = [
        concern('c1', 'done1', { status: 'resolved', resolution: res('09:00') }),  // before 10:50
        concern('c2', 'done1', { status: 'resolved', resolution: res('11:00') }),  // after start
        concern('c3', 'done2'),                                                   // never resolved
        concern('c4', 'later', { status: 'resolved', resolution: res('08:00') }), // slot not completed: not counted
      ];
    });
    expect(resolvedBeforeArrival(s, s.slots)).toEqual({ count: 1, total: 3, pct: 33 });
    expect(resolvedBeforeArrival(seedWith((x) => { x.slots = [slot('a')]; }), [slot('a')]).pct).toBeNull();
  });

  it('median time to owner is submit → first assignment, in whole minutes', () => {
    expect(medianMinToOwner([
      concern('a', 's', { createdAt: at('07:00'), assignedAt: at('07:10') }),
      concern('b', 's', { createdAt: at('07:00'), assignedAt: at('07:30') }),
      concern('c', 's', { createdAt: at('07:00') }),
    ])).toBe(20);
    expect(medianMinToOwner([
      concern('a', 's', { createdAt: at('07:00'), assignedAt: at('07:10') }),
      concern('b', 's', { createdAt: at('07:00'), assignedAt: at('07:30') }),
      concern('c', 's', { createdAt: at('07:00'), assignedAt: at('08:00') }),
    ])).toBe(30);
    expect(medianMinToOwner([concern('a', 's')])).toBeNull();
  });

  it('feedback helpful share, or null with no feedback', () => {
    expect(feedbackHelpfulPct([
      concern('a', 's', { feedback: { helpful: true } }),
      concern('b', 's', { feedback: { helpful: true } }),
      concern('c', 's', { feedback: { helpful: false } }),
      concern('d', 's'),
    ])).toBe(67);
    expect(feedbackHelpfulPct([concern('a', 's')])).toBeNull();
  });
});

describe('patient delays caused by PowerNap (must be 0)', () => {
  it('is 0 on the seed', () => {
    expect(napCausedDelays(SEED)).toEqual([]);
  });

  it('flags an accepted nap whose wake-up finishes after its next exam starts', () => {
    const s = seedWith((x) => {
      x.naps.push(nap({ status: 'accepted', readyAt: at('14:15') }));   // Marcus starts 2:10 PM
    });
    expect(napCausedDelays(s)).toEqual(['slot-marcus']);
  });

  it('ignores a planned nap and a nap whose next slot was freed', () => {
    const late = nap({ readyAt: at('14:15') });
    expect(napCausedDelays(seedWith((x) => { x.naps.push({ ...late, status: 'planned' }); }))).toEqual([]);
    expect(napCausedDelays(seedWith((x) => {
      x.naps.push({ ...late, status: 'accepted' });
      x.slots.find((sl) => sl.id === 'slot-marcus')!.status = 'cancelled';
    }))).toEqual([]);
  });

  it('flags an exam that is due now while its scanner is resting', () => {
    const s = seedWith((x) => {
      x.clock.now = at('14:12');
      scanner(x, 'MR-2').power = { state: 'napping', lowPowerId: 'standby', since: at('12:22') };
    });
    expect(napCausedDelays(s)).toContain('slot-marcus');
  });
});

describe('days, the week and the /impact snapshot', () => {
  it('last night’s tuck-in belongs to yesterday’s history, not today', () => {
    expect(SEED.naps.length).toBeGreaterThan(0);
    expect(napsOn(SEED, DEMO_DATE)).toEqual([]);
    const today = todaySummary(SEED);
    expect(today).toMatchObject({ date: DEMO_DATE, partial: true, slotsRescued: 0 });
    expect(today.perScanner.every((r) => r.realizedKwh === 0 && r.missedKwh === 0)).toBe(true);
  });

  it('a completed nap today shows up in today’s row for its scanner', () => {
    const s = seedWith((x) => { x.naps.push(nap({ status: 'completed', realizedKwh: 9.03 })); });
    expect(todaySummary(s).perScanner.find((r) => r.scannerId === 'MR-2')).toEqual({ scannerId: 'MR-2', realizedKwh: 9.03, missedKwh: 0 });
  });

  it('the last 7 days are the 6 latest history days plus today, oldest first', () => {
    const days = lastDays(SEED);
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.date)).toEqual([
      '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', DEMO_DATE,
    ]);
    expect(days.filter((d) => d.partial).map((d) => d.date)).toEqual([DEMO_DATE]);
    expect(lastDays({ ...SEED, history: [] }).map((d) => d.date)).toEqual([DEMO_DATE]);
  });

  it('top categories sum across days', () => {
    const top = topCategories([
      { ...todaySummary(SEED), concernsByCategory: { claustrophobia_anxiety: 2, logistics: 1 } },
      { ...todaySummary(SEED), concernsByCategory: { claustrophobia_anxiety: 1, pain_positioning: 3, logistics: 1 } },
    ], 2);
    expect(top).toEqual([{ category: 'claustrophobia_anxiety', count: 3 }, { category: 'pain_positioning', count: 3 }]);
  });

  it('the week’s saved kWh is the history days in the window plus today, with cost and CO2 from it', () => {
    const snap = impactSnapshot(SEED, A);
    const window = SEED.history.filter((d) => d.date >= '2026-11-25');
    const expected = window.flatMap((d) => d.perScanner).reduce((sum, r) => sum + r.realizedKwh, 0);
    expect(snap.week.saved.kwh).toBeCloseTo(expected, 6);
    expect(snap.week.saved.usd).toBeCloseTo(expected * 0.13, 6);
    expect(snap.week.saved.kgCo2).toBeCloseTo(expected * 0.394, 6);
    expect(snap.week.slotsRescued).toBe(window.reduce((sum, d) => sum + d.slotsRescued, 0));
    expect(snap.week.leaderboard.at(-1)).toMatchObject({ scannerId: 'CT-ED', exempt: true });
    expect(snap.today.napCausedDelays).toEqual([]);
    expect(snap.today.saved).toEqual({ kwh: 0, usd: 0, kgCo2: 0 });
    expect(snap.today.slotsRescued.usd).toBeUndefined();
  });
});

describe('what-if projection (P1-17)', () => {
  it('is scanners × naps per day × kWh per nap × days per year, with dollars, CO2 and per-scanner dollars', () => {
    const r = whatIf({ scanners: 5, napsPerDay: 2, kwhPerNap: 10, daysPerYear: 365 }, A);
    expect(r.kwh).toBe(36_500);
    expect(r.usd).toBeCloseTo(4745, 6);           // × $0.13
    expect(r.kgCo2).toBeCloseTo(14_381, 6);       // × 0.394
    expect(r.usdPerScanner).toBeCloseTo(949, 6);
  });

  it('defaults come from the fleet and the full days of history, not from today', () => {
    const d = whatIfDefaults(SEED);
    expect(d.scanners).toBe(5);                    // CT-ED is always ready and never rests
    expect(d.napsPerDay).toBe(DEFAULT_NAPS_PER_DAY);
    expect(d.daysPerYear).toBe(365);
    const window = SEED.history.filter((h) => h.date >= '2026-11-25');
    const kwh = window.flatMap((h) => h.perScanner).reduce((s, r) => s + r.realizedKwh, 0);
    expect(d.basis).toEqual({ days: 6, scanners: 5, kwhPerScannerDay: kwh / 30 });
    expect(d.kwhPerNap).toBeCloseTo(kwh / 30 / 2, 1);
  });

  it('a finished nap today does not change the defaults (today is partial)', () => {
    const s = structuredClone(SEED);
    s.naps.push(nap({ status: 'completed', realizedKwh: 9.03 }));
    expect(whatIfDefaults(s)).toEqual(whatIfDefaults(SEED));
  });

  it('with no history the saving per nap defaults to 0, never a made-up number', () => {
    expect(whatIfDefaults({ ...SEED, history: [] })).toMatchObject({ kwhPerNap: 0, basis: { days: 0 } });
  });
});
