/**
 * /impact → Power trace view model. The scripted day is played through the real store; the
 * numbers on the tab must agree with the Today tab's own totals (metrics.ts) and with the
 * trace engine, and realized must never be mixed with projected (rule 7).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveAssumptions } from '@/lib/config';
import { fmtKwh, toMs } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { impactSnapshot } from '@/engine/metrics';
import { powerTrace } from '@/engine/trace';
import { advance, stopClockLoop } from '@/server/clock';
import { ensureScenarioRunner, resetScenarioRunnerForTests } from '@/server/scenario';
import { dispatch, getState, resetStoreForTests } from '@/server/store';
import { at } from '@/server/test-helpers';
import { impactView } from './impact-model';
import { DEFAULT_TRACE_SCANNER, niceAxis, powerTraceView, tickLabel } from './power-trace-model';

const kwhIn = (text: string) => Number(text.replace(' kWh', ''));

describe('power trace view on the scripted day', () => {
  let noon: AppState;
  let evening: AppState;

  beforeAll(() => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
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

  it('MR-2 at 7:05 PM: realized 66.0 kWh = 10.43 (the Today tab) + 55.18 after midnight + 0.43 resting now', () => {
    const v = powerTraceView(evening, 'MR-2');
    expect(v.realized).toEqual({ kwh: '66.0 kWh', usd: '$8.59', co2: '26.0 kg CO2' });
    expect(v.matches.map((m) => [m.label, m.value])).toEqual([
      ['Naps that began today and finished', '10.43 kWh'],
      ['After midnight, from last night’s rest', '55.18 kWh'],
      ['Resting now, so far', '0.43 kWh'],
    ]);
    expect(v.countedToday).toBe('10.43 kWh');
    expect(v.matches[0].hint).toContain('10.43 kWh');
    expect(v.matches[1].hint).toContain('Mon, Nov 30');
    // Projected: the rest of tonight's tuck-in before midnight; the part after midnight is said apart.
    expect(v.projected).toEqual({ total: '42.3 kWh', inProgress: '42.3 kWh', planned: '0.0 kWh', afterMidnight: '55.2 kWh' });
  });

  it('every scanner: the rows add up to the realized number, and "began today" matches the Today tab', () => {
    for (const s of [noon, evening]) {
      const snap = impactSnapshot(s, resolveAssumptions(s.assumptions));
      let countedSum = 0;
      for (const sc of s.scanners) {
        const v = powerTraceView(s, sc.id);
        const t = powerTrace(s, sc.id);
        const rows = v.matches.reduce((sum, m) => sum + kwhIn(m.value), 0);
        expect(Math.abs(rows - t.realizedKwh), sc.id).toBeLessThan(0.02);    // 2-decimal rounding of up to 3 rows
        expect(v.matches[0].value, sc.id).toBe(v.countedToday);
        countedSum += kwhIn(v.countedToday);
        expect(v.realized.kwh).toBe(fmtKwh(t.realizedKwh));
        expect(v.projected.total).toBe(fmtKwh(t.projectedKwh));
      }
      // Summed over the fleet, "began today and finished" is the Today tab's hero number.
      expect(Math.abs(countedSum - snap.today.saved.kwh)).toBeLessThan(0.03);
      expect(impactView({ ...s, history: [] }).hero.kwh).toBe(fmtKwh(snap.today.saved.kwh));
    }
  });

  it('at 12:45 PM MR-2 is resting: the minutes before now are drawn as saved, after as projected', () => {
    const v = powerTraceView(noon, 'MR-2');
    expect(v.nowLabel).toBe('Now 12:45 PM');
    expect(v.matches.find((m) => m.label === 'Resting now, so far')?.value).toBe('3.30 kWh');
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
    expect(v.realized.kwh).toBe('0.0 kWh');
    expect(v.projected.total).toBe('0.0 kWh');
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
