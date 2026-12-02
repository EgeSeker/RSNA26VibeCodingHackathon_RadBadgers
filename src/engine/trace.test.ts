/**
 * Power trace (P1-16). The scripted day is played through the real store, clock and scenario
 * runner, as src/server/autoplay.test.ts does, and the trace is checked against the golden
 * numbers (CLAUDE.md §7.5): T3 1.4 kWh and T2 9.03 kWh on MR-2, T5 1.805 kWh on CT-1, and
 * MR-1's overnight standby (T6, 57.333 kWh) split between the two days it spans.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DATE, resolveAssumptions } from '../lib/config.ts';
import { addDays, toMs } from '../lib/format.ts';
import type { AppState, Nap, Scanner } from '../lib/types.ts';
import { advance, stopClockLoop } from '../server/clock.ts';
import { ensureScenarioRunner, resetScenarioRunnerForTests } from '../server/scenario.ts';
import { dispatch, getState, resetStoreForTests } from '../server/store.ts';
import { at } from '../server/test-helpers.ts';
import { impactSnapshot, savedSoFarKwh } from './metrics.ts';
import { elapsedSavingKwh, realizedKwhFor } from './powernap.ts';
import { powerTrace, savingBucket, TRACE_STEP_MIN, type PowerTrace } from './trace.ts';

const KWH = 0.01;                 // §7.5: kWh within ±0.01
const NOV_30 = addDays(DEMO_DATE, -1);
const DEC_2 = addDays(DEMO_DATE, 1);
const MARCUS_NAP = 'nap-MR-2-slot-marcus';

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
/** Area under a per-minute kW series, in kWh. */
const area = (t: PowerTrace, key: 'realizedKw' | 'projectedKw' | 'baselineKw' | 'actualKw') =>
  sum(t.points.map((p) => p[key])) * TRACE_STEP_MIN / 60;
const pointAt = (t: PowerTrace, hhmm: string, date = DEMO_DATE) => {
  const ms = toMs(at(hhmm, date));
  const p = t.points.find((x) => x.ms === ms);
  if (!p) throw new Error(`no point at ${hhmm}`);
  return p;
};
const napOf = (s: AppState, f: (n: Nap) => boolean): Nap => {
  const n = s.naps.find(f);
  if (!n) throw new Error('no matching nap');
  return n;
};
const scannerOf = (s: AppState, id: string): Scanner => s.scanners.find((x) => x.id === id)!;
const traceNap = (t: PowerTrace, id: string) => {
  const n = t.naps.find((x) => x.napId === id);
  if (!n) throw new Error(`no trace nap ${id}`);
  return n;
};

describe('power trace on the scripted day (a-day-at-lakeside)', () => {
  let six: AppState;       // 6:00 AM, right after reset: last night's tuck-ins are still resting
  let noon: AppState;      // 12:45 PM: MR-2 resting in standby (T2), CT-1 in shutdown (T5)
  let evening: AppState;   // 7:05 PM: the day's naps are done, tonight's tuck-ins are resting

  beforeAll(() => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
    six = getState();
    advance(at('12:45'));
    noon = getState();
    advance(at('19:05'));
    evening = getState();
  }, 120_000);
  afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); });

  it('covers local midnight to midnight, one point per minute', () => {
    const t = powerTrace(evening, 'MR-2');
    expect(t.date).toBe(DEMO_DATE);
    expect(t.from).toBe(at('00:00'));
    expect(t.to).toBe(at('00:00', DEC_2));
    expect(t.points).toHaveLength(1440);
    expect(t.points[0].ms).toBe(toMs(at('00:00')));
    expect(t.points[1].ms - t.points[0].ms).toBe(60_000);
  });

  it("MR-2: the realized area of the day's naps equals their realizedKwh, T3 1.4 + T2 9.03 kWh", () => {
    const t = powerTrace(evening, 'MR-2');
    const t3 = napOf(evening, (n) => n.scannerId === 'MR-2' && n.gapStart === at('10:15'));
    const t2 = napOf(evening, (n) => n.id === MARCUS_NAP);
    expect([t3.status, t2.status]).toEqual(['completed', 'completed']);
    expect(traceNap(t, t3.id).realizedKwh).toBeCloseTo(t3.realizedKwh!, 3);
    expect(traceNap(t, t2.id).realizedKwh).toBeCloseTo(t2.realizedKwh!, 3);
    expect(traceNap(t, t3.id).realizedKwh).toBeCloseTo(1.4, 2);
    expect(traceNap(t, t2.id).realizedKwh).toBeCloseTo(9.03, 2);

    // The day's naps (began today, finished) = exactly what /impact counts for MR-2 today.
    const today = t.naps.filter((n) => n.countsOn === DEMO_DATE && (n.status === 'completed' || n.status === 'woken_early'));
    expect(today.map((n) => n.napId).sort()).toEqual([t3.id, t2.id].sort());
    expect(Math.abs(sum(today.map((n) => n.realizedKwh)) - 10.43)).toBeLessThan(KWH);
    const impact = impactSnapshot(evening, resolveAssumptions(evening.assumptions)).today.leaderboard
      .find((r) => r.scannerId === 'MR-2')!;
    expect(Math.abs(sum(today.map((n) => n.realizedKwh)) - impact.realizedKwh)).toBeLessThan(0.001);

    // The whole day's realized area adds last night's standby after midnight (00:00 → 6:25 AM,
    // 385 min at 16 − 7.4 = 8.6 kW) and the first 3 minutes of tonight's tuck-in (7:02 → 7:05 PM).
    expect(area(t, 'realizedKw')).toBeCloseTo(t.realizedKwh, 6);
    expect(Math.abs(t.realizedKwh - (8.6 * 385 / 60 + 10.43 + 8.6 * 3 / 60))).toBeLessThan(KWH);
  });

  it('CT-1 includes the midday shutdown nap, T5 1.805 kWh', () => {
    const t = powerTrace(evening, 'CT-1');
    const t5 = napOf(evening, (n) => n.scannerId === 'CT-1' && n.gapStart === at('12:00'));
    expect(t5).toMatchObject({ status: 'completed', lowPowerId: 'shutdown' });
    expect(traceNap(t, t5.id).realizedKwh).toBeCloseTo(t5.realizedKwh!, 3);
    expect(Math.abs(traceNap(t, t5.id).realizedKwh - 1.805)).toBeLessThan(KWH);
    expect(pointAt(t, '12:30')).toMatchObject({ phase: 'resting', lowPowerId: 'shutdown', baselineKw: 2.1 });
    expect(pointAt(t, '12:30').actualKw).toBeCloseTo(0.2, 9);
    expect(area(t, 'realizedKw')).toBeCloseTo(t.realizedKwh, 6);
  });

  it('a nap resting now (12:45 PM, T2) is realized up to now and projected after, adding up to its 9.03 kWh', () => {
    const t = powerTrace(noon, 'MR-2');
    const t2 = napOf(noon, (n) => n.id === MARCUS_NAP);
    expect(t2.status).toBe('napping');
    const n = traceNap(t, MARCUS_NAP);
    expect(n.realizedKwh).toBeCloseTo(8.6 * 23 / 60, 6);   // 12:22 → 12:45
    expect(n.inProgressKwh).toBeCloseTo(8.6 * 40 / 60, 6); // 12:45 → 1:25 PM
    expect(n.plannedKwh).toBe(0);
    expect(Math.abs(n.realizedKwh + n.inProgressKwh - t2.projectedKwh)).toBeLessThan(KWH);
    // The live counter on /tech and the trace say the same thing.
    expect(n.realizedKwh).toBeCloseTo(savedSoFarKwh(t2, scannerOf(noon, 'MR-2'), noon.clock.now), 3);
    // Before now the minute is realized; from now on it is projected.
    expect(pointAt(t, '12:44')).toMatchObject({ phase: 'resting', projectedKw: 0 });
    expect(pointAt(t, '12:44').realizedKw).toBeCloseTo(8.6, 9);
    expect(pointAt(t, '12:45')).toMatchObject({ phase: 'resting', realizedKw: 0 });
    expect(pointAt(t, '12:45').projectedKw).toBeCloseTo(8.6, 9);
    // Tonight's tuck-in is still a plan at 12:45 PM.
    expect(t.plannedKwh).toBeGreaterThan(0);
    expect(area(t, 'projectedKw')).toBeCloseTo(t.projectedKwh, 6);
    expect(t.projectedKwh).toBeCloseTo(t.inProgressKwh + t.plannedKwh, 9);
  });

  it('draws the engine model minute by minute: entering and waking at ready power, resting at the state kW', () => {
    const t = powerTrace(evening, 'MR-2');
    expect(pointAt(t, '10:15')).toMatchObject({ phase: 'entering', baselineKw: 16, actualKw: 16 });  // eco, enter 1 min
    expect(pointAt(t, '10:16')).toMatchObject({ phase: 'resting', lowPowerId: 'eco', actualKw: 10 });
    expect(pointAt(t, '10:30')).toMatchObject({ phase: 'waking', actualKw: 16 });
    expect(pointAt(t, '11:00')).toMatchObject({ phase: 'scanning', actualKw: 16 });                 // Priya, backfilled
    expect(pointAt(t, '12:21')).toMatchObject({ phase: 'entering', actualKw: 16 });                 // standby, enter 2 min
    expect(pointAt(t, '12:30').actualKw).toBeCloseTo(7.4, 9);
    expect(pointAt(t, '13:25')).toMatchObject({ phase: 'waking', actualKw: 16 });
    expect(pointAt(t, '13:44')).toMatchObject({ phase: 'waking' });
    expect(pointAt(t, '13:45').phase).not.toBe('waking');
    // Baseline is flat (scanKw = readyKw), and draw = baseline − realized − projected everywhere.
    for (const p of t.points) {
      expect(p.baselineKw).toBe(16);
      expect(p.actualKw).toBeCloseTo(p.baselineKw - p.realizedKw - p.projectedKw, 9);
    }
    expect(area(t, 'actualKw')).toBeCloseTo(t.actualKwh, 6);
    expect(t.baselineKwh).toBeCloseTo(16 * 24, 6);
  });

  it('splits a nap that crosses midnight between the two days (MR-1 overnight standby, T6)', () => {
    // Last night's tuck-in: 7:02 PM Nov 30 → wake 6:30 AM Dec 1, finished, 57.333 kWh.
    const t6 = napOf(evening, (n) => n.scannerId === 'MR-1' && n.kind === 'overnight' && n.gapStart < at('00:00'));
    expect(t6).toMatchObject({ status: 'completed', napStart: at('19:02', NOV_30), wakeStart: at('06:30') });
    const before = traceNap(powerTrace(evening, 'MR-1', NOV_30), t6.id);
    const after = traceNap(powerTrace(evening, 'MR-1', DEMO_DATE), t6.id);
    expect(before.realizedKwh).toBeCloseTo(5 * 298 / 60, 6);   // 7:02 PM → midnight, 11 − 6 kW
    expect(after.realizedKwh).toBeCloseTo(5 * 390 / 60, 6);    // midnight → 6:30 AM
    expect(Math.abs(before.realizedKwh + after.realizedKwh - 57.333)).toBeLessThan(KWH);
    expect(before.realizedKwh + after.realizedKwh).toBeCloseTo(t6.realizedKwh!, 3);
    expect([before.countsOn, after.countsOn]).toEqual([NOV_30, NOV_30]);   // metrics books it on Nov 30
    expect([before.restTo, after.restFrom]).toEqual([at('00:00'), at('00:00')]);

    // Tonight's tuck-in at 7:05 PM: 3 minutes realized, the rest projected, split at midnight.
    const tonight = napOf(evening, (n) => n.scannerId === 'MR-1' && n.kind === 'overnight' && n.gapStart >= at('17:00'));
    expect(tonight).toMatchObject({ status: 'napping', napStart: at('19:02'), wakeStart: at('06:30', DEC_2) });
    const today = traceNap(powerTrace(evening, 'MR-1'), tonight.id);
    const tomorrow = traceNap(powerTrace(evening, 'MR-1', DEC_2), tonight.id);
    expect(today.realizedKwh).toBeCloseTo(5 * 3 / 60, 6);
    expect(today.inProgressKwh).toBeCloseTo(5 * 295 / 60, 6);
    expect(tomorrow).toMatchObject({ realizedKwh: 0, plannedKwh: 0 });
    expect(tomorrow.inProgressKwh).toBeCloseTo(5 * 390 / 60, 6);
    const whole = today.realizedKwh + today.inProgressKwh + tomorrow.inProgressKwh;
    expect(Math.abs(whole - 57.333)).toBeLessThan(KWH);
    expect(whole).toBeCloseTo(tonight.projectedKwh, 3);
  });

  it("6:00 AM: last night's MR-2 standby is still resting, realized since midnight and booked on Nov 30", () => {
    const t = powerTrace(six, 'MR-2');
    const last = t.naps[0];
    expect(last).toMatchObject({ status: 'napping', kind: 'overnight', countsOn: NOV_30, restFrom: at('00:00'), restTo: at('06:25') });
    expect(toMs(last.readyAt)).toBe(toMs(at('06:45')));
    expect(last.realizedKwh).toBeCloseTo(8.6 * 360 / 60, 6);   // midnight → 6:00 AM
    expect(last.inProgressKwh).toBeCloseTo(8.6 * 25 / 60, 6);  // 6:00 → 6:25 AM
    // Nothing of it is in today's "Energy saved today", now or when it ends.
    const snap = impactSnapshot(six, resolveAssumptions(six.assumptions));
    expect(snap.today.leaderboard.find((r) => r.scannerId === 'MR-2')!.realizedKwh).toBe(0);
    expect(snap.today.energy.inProgressKwh).toBe(0);
  });

  it('CT-ED is always ready: a flat line at its ready power, no naps, nothing saved', () => {
    const t = powerTrace(evening, 'CT-ED');
    expect(t.alwaysReady).toBe(true);
    expect(t.naps).toEqual([]);
    expect([t.realizedKwh, t.inProgressKwh, t.plannedKwh, t.projectedKwh]).toEqual([0, 0, 0, 0]);
    for (const p of t.points) {
      expect(p).toMatchObject({ baselineKw: 2.4, actualKw: 2.4, realizedKw: 0, projectedKw: 0 });
      expect(['ready', 'scanning']).toContain(p.phase);
    }
  });

  it('every scanner: points and totals agree, and realized is never mixed into projected', () => {
    for (const s of [noon, evening]) {
      for (const sc of s.scanners) {
        const t = powerTrace(s, sc.id);
        expect(area(t, 'realizedKw')).toBeCloseTo(t.realizedKwh, 6);
        expect(area(t, 'projectedKw')).toBeCloseTo(t.projectedKwh, 6);
        expect(sum(t.naps.map((n) => n.realizedKwh))).toBeCloseTo(t.realizedKwh, 6);
        expect(sum(t.naps.map((n) => n.inProgressKwh + n.plannedKwh))).toBeCloseTo(t.projectedKwh, 6);
        const nowMs = toMs(s.clock.now);
        for (const p of t.points) {
          if (p.ms + 60_000 <= nowMs) expect(p.projectedKw, `${sc.id} ${p.ms}`).toBe(0);
          if (p.ms >= nowMs) expect(p.realizedKw, `${sc.id} ${p.ms}`).toBe(0);
        }
      }
    }
  });

  it('naps that never rested (declined, expired, vetoed) and the past part of a plan save nothing', () => {
    for (const status of ['declined', 'expired', 'vetoed'] as const) {
      const s = structuredClone(evening);
      napOf(s, (n) => n.id === MARCUS_NAP).status = status;
      const n = powerTrace(s, 'MR-2').naps.find((x) => x.napId === MARCUS_NAP);
      expect(n, status).toBeUndefined();
      expect(pointAt(powerTrace(s, 'MR-2'), '12:30')).toMatchObject({ phase: 'ready', actualKw: 16 });
    }
    // A card still on screen at 12:45 PM whose nap start (12:22) has passed: only the minutes
    // ahead are projected, as planned; the minutes before now did not happen.
    const s = structuredClone(noon);
    napOf(s, (n) => n.id === MARCUS_NAP).status = 'offered';
    const n = traceNap(powerTrace(s, 'MR-2'), MARCUS_NAP);
    expect(n.realizedKwh).toBe(0);
    expect(n.inProgressKwh).toBe(0);
    expect(n.plannedKwh).toBeCloseTo(8.6 * 40 / 60, 6);
    expect(pointAt(powerTrace(s, 'MR-2'), '12:30')).toMatchObject({ phase: 'ready', actualKw: 16 });
  });

  it('a clock between minutes splits that minute between realized and projected', () => {
    const s = structuredClone(noon);
    s.clock = { ...s.clock, now: '2026-12-01T12:45:30-06:00' };
    const t = powerTrace(s, 'MR-2');
    const n = traceNap(t, MARCUS_NAP);
    expect(n.realizedKwh).toBeCloseTo(8.6 * 23.5 / 60, 6);
    expect(n.inProgressKwh).toBeCloseTo(8.6 * 39.5 / 60, 6);
    expect(pointAt(t, '12:45').realizedKw).toBeCloseTo(4.3, 9);
    expect(pointAt(t, '12:45').projectedKw).toBeCloseTo(4.3, 9);
    expect(area(t, 'realizedKw')).toBeCloseTo(t.realizedKwh, 6);
  });

  it("with a profile wakeKwh, a running nap's trace and the /tech live counter still agree, resting and waking", () => {
    // No shipped profile sets wakeKwh, so give MR-2's standby one (0.6 kWh over its 20-minute wake).
    const withWake = (base: AppState, now: string, status: Nap['status']) => {
      const s = structuredClone(base);
      s.clock = { ...s.clock, now: at(now) };
      const mr2 = scannerOf(s, 'MR-2');
      mr2.lowPower = mr2.lowPower.map((lp) => (lp.id === 'standby' ? { ...lp, wakeKwh: 0.6 } : lp));
      const nap = napOf(s, (n) => n.id === MARCUS_NAP);
      nap.status = status;
      return { s, mr2, nap, trace: traceNap(powerTrace(s, 'MR-2'), MARCUS_NAP) };
    };
    // 12:45 PM, resting: nothing of the wake is drawn yet. 8.6 kW × 23 min = 3.297 kWh on both.
    const resting = withWake(noon, '12:45', 'napping');
    expect(resting.trace.realizedKwh).toBeCloseTo(8.6 * 23 / 60, 6);
    expect(savedSoFarKwh(resting.nap, resting.mr2, resting.s.clock.now)).toBeCloseTo(resting.trace.realizedKwh, 3);
    expect(elapsedSavingKwh(resting.nap, resting.mr2, resting.s.clock.now)).toBeCloseTo(resting.trace.realizedKwh, 9);
    // 1:30 PM, waking for 5 of 20 minutes: the full rest (63 min) less a quarter of 0.6 kWh = 8.88 kWh.
    const waking = withWake(noon, '13:30', 'waking');
    expect(waking.trace.realizedKwh).toBeCloseTo(8.6 * 63 / 60 - 0.15, 6);
    expect(savedSoFarKwh(waking.nap, waking.mr2, waking.s.clock.now)).toBeCloseTo(waking.trace.realizedKwh, 3);
    expect(elapsedSavingKwh(waking.nap, waking.mr2, waking.s.clock.now)).toBeCloseTo(waking.trace.realizedKwh, 9);
    // Once ready (1:45 PM), the counter reaches what is booked when the nap ends: 9.03 − 0.6.
    const ready = withWake(noon, '13:45', 'waking');
    expect(savedSoFarKwh(ready.nap, ready.mr2, ready.s.clock.now)).toBe(realizedKwhFor(ready.nap, ready.mr2, ready.nap.wakeStart));
    expect(ready.trace.realizedKwh).toBeCloseTo(realizedKwhFor(ready.nap, ready.mr2, ready.nap.wakeStart), 3);
  });

  it("charges a profile's wakeKwh during the wake, so a finished nap still equals realizedKwhFor", () => {
    const s = structuredClone(evening);
    const mr2 = scannerOf(s, 'MR-2');
    mr2.lowPower = mr2.lowPower.map((lp) => (lp.id === 'standby' ? { ...lp, wakeKwh: 0.6 } : lp));
    const t2 = napOf(s, (n) => n.id === MARCUS_NAP);
    const t = powerTrace(s, 'MR-2');
    expect(traceNap(t, MARCUS_NAP).realizedKwh).toBeCloseTo(realizedKwhFor(t2, mr2, t2.wakeStart), 3);
    expect(pointAt(t, '13:30').actualKw).toBeCloseTo(16 + 0.6 / (20 / 60), 9);   // 20-minute wake
    expect(area(t, 'realizedKw')).toBeCloseTo(t.realizedKwh, 6);
  });
});

describe('savingBucket', () => {
  it('books a nap by status and by whether the stretch is before or after now', () => {
    const table = (['completed', 'woken_early', 'napping', 'waking', 'accepted', 'planned', 'offered', 'declined', 'expired', 'vetoed'] as const)
      .map((st) => [st, savingBucket(st, true), savingBucket(st, false)]);
    expect(table).toEqual([
      ['completed', 'realized', 'realized'],
      ['woken_early', 'realized', 'realized'],
      ['napping', 'realized', 'inProgress'],
      ['waking', 'realized', 'inProgress'],
      ['accepted', undefined, 'inProgress'],
      ['planned', undefined, 'planned'],
      ['offered', undefined, 'planned'],
      ['declined', undefined, undefined],
      ['expired', undefined, undefined],
      ['vetoed', undefined, undefined],
    ]);
  });
});
