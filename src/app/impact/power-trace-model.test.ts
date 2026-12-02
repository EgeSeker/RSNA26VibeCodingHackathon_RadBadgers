/**
 * /impact → Power trace view model. The scripted day is played through the real store; the
 * numbers on the tab must agree with the Today tab's own totals (metrics.ts) and with the
 * trace engine, and realized must never be mixed with projected (rule 7).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveAssumptions } from '@/lib/config';
import { fmtKwh, toMs } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { energyTotals, impactSnapshot, napsOn } from '@/engine/metrics';
import { powerTrace } from '@/engine/trace';
import { advance, stopClockLoop } from '@/server/clock';
import { ensureScenarioRunner, resetScenarioRunnerForTests } from '@/server/scenario';
import { dispatch, getState, resetStoreForTests } from '@/server/store';
import { at } from '@/server/test-helpers';
import { impactView } from './impact-model';
import { DEFAULT_TRACE_SCANNER, niceAxis, powerTraceView, tickLabel } from './power-trace-model';

const kwhIn = (text: string) => Number(text.replace(' kWh', ''));

describe('power trace view on the scripted day', () => {
  let six: AppState;       // 6:00 AM, right after sim.reset: last night's tuck-ins still resting
  let noon: AppState;
  let evening: AppState;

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

  it('offers all six scanners and opens on MRI 2', () => {
    const v = powerTraceView(evening, DEFAULT_TRACE_SCANNER);
    expect(v.options.map((o) => o.id)).toEqual(evening.scanners.map((s) => s.id));
    expect(v.options).toHaveLength(6);
    expect(v).toMatchObject({ scannerId: 'MR-2', title: 'MRI 2 · 3T', dayLabel: 'Tue, Dec 1', isMri: true, alwaysReady: false });
    expect(powerTraceView(evening, 'nope').scannerId).toBe(evening.scanners[0].id);
  });

  it('MR-2 at 7:05 PM: "Saved today" is T3 + T2 = 10.43 kWh, as on the Today tab; the chart area is said apart', () => {
    const v = powerTraceView(evening, 'MR-2');
    // The headline is metrics.ts's own booking for MR-2: T3 1.4 + T2 9.03 kWh, $1.36, 4.1 kg CO2.
    expect(v.saved).toEqual({ kwh: '10.4 kWh', usd: '$1.36', co2: '4.1 kg CO2' });
    const board = impactSnapshot(evening, resolveAssumptions(evening.assumptions)).today.leaderboard.find((r) => r.scannerId === 'MR-2')!;
    expect(board.realizedKwh).toBeCloseTo(10.43, 2);
    // Projected, booked the same way: tonight's whole tuck-in is accepted and not finished.
    const booked = energyTotals(napsOn(evening, evening.clock.now.slice(0, 10)).filter((n) => n.scannerId === 'MR-2'));
    expect(v.projected).toEqual({ inProgress: fmtKwh(booked.inProgressKwh), planned: fmtKwh(booked.plannedKwh) });
    // The chart's area, by the minute: kWh only, each part says where it is booked.
    expect(v.byMinute.rested).toBe('66.04 kWh');
    expect(v.byMinute.rows.map((m) => [m.label, m.value])).toEqual([
      ['Began today and finished', '10.43 kWh'],
      ['After midnight, from last night’s rest', '55.18 kWh'],
      ['Resting tonight, so far', '0.43 kWh'],
    ]);
    expect(v.byMinute.rows[0].hint).toContain('10.43 kWh');
    expect(v.byMinute.rows[1].hint).toBe('Booked on Mon, Nov 30, the day it began, so it is not in today’s “Saved today”.');
    // Tonight's tuck-in ends tomorrow and is booked on today's date, not "on the Today tab once it ends".
    expect(v.byMinute.rows[2].hint).toBe('Ends after midnight, and is then booked on Tue, Dec 1, the day it began, not on the day it ends.');
    expect(v.byMinute.ahead).toMatchObject({ label: 'Still ahead before midnight', value: '42.28 kWh' });
    expect(v.byMinute.ahead.hint).toContain('55.2 kWh more falls after midnight');
  });

  it('every scanner: "Saved today" and "Still projected today" add up to the Today tab across the fleet', () => {
    for (const s of [six, noon, evening]) {
      const snap = impactSnapshot(s, resolveAssumptions(s.assumptions));
      const hero = impactView({ ...s, history: [] });
      const fleet = { saved: 0, inProgress: 0, planned: 0 };
      for (const sc of s.scanners) {
        const v = powerTraceView(s, sc.id);
        const t = powerTrace(s, sc.id);
        const booked = energyTotals(napsOn(s, t.date).filter((n) => n.scannerId === sc.id));
        expect(v.saved.kwh, sc.id).toBe(fmtKwh(booked.realizedKwh));
        expect(v.projected, sc.id).toEqual({ inProgress: fmtKwh(booked.inProgressKwh), planned: fmtKwh(booked.plannedKwh) });
        // Per scanner, "Saved today" is the Today tab's leaderboard row.
        expect(booked.realizedKwh, sc.id).toBeCloseTo(snap.today.leaderboard.find((r) => r.scannerId === sc.id)!.realizedKwh, 9);
        fleet.saved += booked.realizedKwh;
        fleet.inProgress += booked.inProgressKwh;
        fleet.planned += booked.plannedKwh;
        // The by-the-minute rows add up to the solid area; "began today and finished" is "Saved today".
        const rows = v.byMinute.rows.reduce((sum, m) => sum + kwhIn(m.value), 0);
        expect(Math.abs(rows - t.realizedKwh), sc.id).toBeLessThan(0.02);    // 2-decimal rounding of up to 4 rows
        expect(v.byMinute.rested).toBe(fmtKwh(t.realizedKwh, 2));
        expect(Math.abs(kwhIn(v.byMinute.rows[0].value) - booked.realizedKwh), sc.id).toBeLessThan(0.006);
        expect(v.byMinute.ahead.value).toBe(fmtKwh(t.projectedKwh, 2));
      }
      // Summed over the fleet, these are the Today tab's own numbers.
      expect(fleet.saved).toBeCloseTo(snap.today.energy.realizedKwh, 9);
      expect(fleet.inProgress).toBeCloseTo(snap.today.energy.inProgressKwh, 9);
      expect(fleet.planned).toBeCloseTo(snap.today.energy.plannedKwh, 9);
      expect(hero.hero.kwh).toBe(fmtKwh(fleet.saved));
      expect(hero.projected).toEqual({ inProgress: fmtKwh(fleet.inProgress), planned: fmtKwh(fleet.planned) });
    }
  });

  it('6:00 AM, right after reset: last night’s rest is still running, and is never promised to today', () => {
    const v = powerTraceView(six, 'MR-2');
    expect(v.nowLabel).toBe('Now 6:00 AM');
    expect(v.saved).toEqual({ kwh: '0.0 kWh', usd: '$0.00', co2: '0.0 kg CO2' });
    expect(impactView({ ...six, history: [] }).hero.kwh).toBe('0.0 kWh');
    // Midnight → 6:00 AM in standby: 360 min × (16 − 7.4) kW / 60 = 51.60 kWh, booked on Nov 30.
    const running = v.byMinute.rows.find((m) => m.label === 'Resting since last night, so far');
    expect(running).toEqual({
      label: 'Resting since last night, so far', value: '51.60 kWh',
      hint: 'Booked on Mon, Nov 30, the day it began, once it ends. It never counts in today’s “Saved today”.',
    });
    expect(v.byMinute.rows.map((m) => m.label)).not.toContain('Resting now, so far');
    expect(v.byMinute.rows.some((m) => m.hint.includes('once the nap ends, later today'))).toBe(false);
    expect(v.rows[0]).toMatchObject({ resting: 'midnight – 6:25 AM', status: 'Resting now', saved: '51.60 kWh', bookedOn: 'Mon, Nov 30' });
  });

  it('at 12:45 PM MR-2 is resting: the minutes before now are drawn as saved, after as projected', () => {
    const v = powerTraceView(noon, 'MR-2');
    expect(v.nowLabel).toBe('Now 12:45 PM');
    // T2 began today and ends today: its minutes so far count in "Saved today" once it ends.
    expect(v.byMinute.rows.find((m) => m.label === 'Resting now, so far')).toEqual({
      label: 'Resting now, so far', value: '3.30 kWh', hint: 'Counted in “Saved today” once the nap ends, later today.',
    });
    const p = (hhmm: string) => v.points.find((x) => x.ms === toMs(at(hhmm)))!;
    expect(p('12:30')).toMatchObject({ draw: 7.4, planned: null, baseline: 16, saved: [7.4, 16], projected: [7.4, 7.4], phase: 'Standby' });
    expect(p('12:50')).toMatchObject({ draw: null, planned: 7.4, saved: [16, 16], projected: [7.4, 16], phase: 'Standby · planned' });
    expect(p('12:45')).toMatchObject({ draw: null, planned: 7.4 });       // now, on the minute
    expect(p('12:44')).toMatchObject({ draw: 7.4, planned: null });
    expect(p('13:30').phase).toBe('Waking up · planned');
    expect(p('12:21').phase).toBe('Entering standby');
    expect(v.rows.find((r) => r.napId === 'nap-MR-2-slot-marcus')).toMatchObject({
      state: 'Standby', resting: '12:22 PM – 1:25 PM', status: 'Resting now', saved: '3.30 kWh', projected: '5.73 kWh',
    });
    expect(v.rows[0]).toMatchObject({ resting: 'midnight – 6:25 AM', status: 'Finished', bookedOn: 'Mon, Nov 30' });
  });

  it('CT-ED: a flat line, always ready, nothing saved or projected', () => {
    const v = powerTraceView(evening, 'CT-ED');
    expect(v.alwaysReady).toBe(true);
    expect(v.rows).toEqual([]);
    expect(v.saved.kwh).toBe('0.0 kWh');
    expect(v.projected).toEqual({ inProgress: '0.0 kWh', planned: '0.0 kWh' });
    expect([v.byMinute.rested, v.byMinute.ahead.value]).toEqual(['0.00 kWh', '0.00 kWh']);
    expect(v.ariaLabel).toContain('Always ready, never power-saves');
    expect(new Set(v.points.map((p) => p.draw ?? p.planned))).toEqual(new Set([2.4]));
  });

  it('time axis: midnight to midnight, a tick every 3 hours', () => {
    const v = powerTraceView(evening, 'CT-1');
    expect(v.ticks).toHaveLength(9);
    expect(v.ticks[0]).toBe(v.fromMs);
    expect(v.ticks[8]).toBe(v.endMs);
    expect(v.ticks.map(tickLabel)).toEqual(['12 AM', '3 AM', '6 AM', '9 AM', '12 PM', '3 PM', '6 PM', '9 PM', '12 AM']);
    expect(v.yTicks).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
  });
});

describe('niceAxis', () => {
  it.each([
    [16, 20, [0, 5, 10, 15, 20]],
    [18, 20, [0, 5, 10, 15, 20]],
    [11, 12.5, [0, 2.5, 5, 7.5, 10, 12.5]],
    [2.1, 2.5, [0, 0.5, 1, 1.5, 2, 2.5]],
    [2.6, 3, [0, 1, 2, 3]],
  ])('%f kW → top %f', (kw, max, ticks) => {
    expect(niceAxis(kw)).toEqual({ max, ticks });
  });
});
