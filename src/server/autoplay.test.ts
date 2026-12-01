/**
 * End to end: the scripted demo day plays hands-free through the real store, clock
 * and scenario runner, one sim minute at a time, with no timers (CLAUDE.md §11, M2).
 * Checks the scenario beats, the golden numbers (T2, T3, T5, T6, T8), and that
 * PowerNap never delays a patient (§12: must be 0).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMinutes, toMs } from '@/lib/format';
import type { AppState, Nap, Scanner } from '@/lib/types';
import { advance, loopStep, stopClockLoop } from './clock';
import { ensureScenarioRunner, resetScenarioRunnerForTests, scenarioStatus } from './scenario';
import { dispatch, getState, resetStoreForTests } from './store';
import { at } from './test-helpers';

const RESTING = new Set<Scanner['power']['state']>(['entering', 'napping', 'waking']);
const MARCUS_NAP = 'nap-MR-2-slot-marcus';

interface DayRun {
  snapshots: Map<string, AppState>;
  /** Exam slots that were due while their scanner was in a nap state. */
  delays: string[];
  ctEdNapped: boolean;
  thrown?: unknown;
}

/** Reset with a scenario in autoplay, then advance minute by minute to `until`, recording every minute. */
function playDay(scenario: string, until: string, snapAt: string[]): DayRun {
  resetStoreForTests();
  resetScenarioRunnerForTests();
  ensureScenarioRunner();
  dispatch({ type: 'sim.reset', scenario, mode: 'autoplay' }, 'presenter');

  const run: DayRun = { snapshots: new Map(), delays: [], ctEdNapped: false };
  const want = new Set(snapAt);
  try {
    for (let t = at('06:00'); toMs(t) < toMs(at(until));) {
      t = addMinutes(t, 1);
      advance(t);
      const s = getState();
      const hhmm = t.slice(11, 16);
      if (want.has(hhmm)) run.snapshots.set(hhmm, s);
      const nowMs = toMs(s.clock.now);
      for (const slot of s.slots) {
        if (slot.kind !== 'exam' || !['scheduled', 'arrived', 'in_progress'].includes(slot.status)) continue;
        if (toMs(slot.start) > nowMs || nowMs >= toMs(slot.end)) continue;
        const sc = s.scanners.find((x) => x.id === slot.scannerId)!;
        if (RESTING.has(sc.power.state)) run.delays.push(`${slot.id} at ${hhmm} (${sc.id} ${sc.power.state})`);
      }
      if (s.naps.some((n) => n.scannerId === 'CT-ED')) run.ctEdNapped = true;
    }
  } catch (err) {
    run.thrown = err;
  }
  return run;
}

const nap = (s: AppState, id: string): Nap => {
  const n = s.naps.find((x) => x.id === id);
  if (!n) throw new Error(`no nap ${id}`);
  return n;
};
const napWhere = (s: AppState, f: (n: Nap) => boolean): Nap => {
  const n = s.naps.find(f);
  if (!n) throw new Error('no matching nap');
  return n;
};

describe('autoplay: a-day-at-lakeside, 6:00 AM → 7:05 PM', () => {
  let run: DayRun;
  let end: AppState;

  beforeAll(() => {
    run = playDay('a-day-at-lakeside', '19:05', ['06:45', '07:41', '10:36', '11:19', '11:21', '12:10', '12:15', '12:20', '12:41', '13:00', '19:01']);
    end = getState();
  }, 120_000);
  afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); });

  it('plays every event without an exception or a failed event, and pauses at 7:05 PM', () => {
    expect(run.thrown).toBeUndefined();
    expect(scenarioStatus().errors).toEqual([]);
    expect(end.clock).toMatchObject({ now: at('19:05'), playing: false });
    expect(scenarioStatus().next).toBeUndefined();
    expect(end.scenario).toEqual({ name: 'a-day-at-lakeside', mode: 'autoplay' });   // no beat left
  });

  it('MR-1 wakes from its seeded overnight standby and is ready at 6:45 AM with 57.333 kWh (T6)', () => {
    const n = napWhere(run.snapshots.get('06:45')!, (x) => x.scannerId === 'MR-1' && x.kind === 'overnight' && x.gapStart < at('06:00'));
    expect(n).toMatchObject({ status: 'completed', wakeStart: at('06:30'), readyAt: at('06:45') });
    expect(n.realizedKwh).toBeCloseTo(57.333, 2);
  });

  it("splits Elena's message: implant (blocker, technologist, resolve-by 8:30) and interpreter (scheduler)", () => {
    const elena = run.snapshots.get('07:41')!.concerns.filter((c) => c.patientId === 'pt-elena');
    expect(elena.map((c) => [c.category, c.ownerRole, c.severity])).toEqual([
      ['implant_device', 'technologist', 'blocker'],
      ['language_interpreter', 'scheduler', 'needs_action'],
    ]);
    expect(elena[0].resolveBy).toBe(at('08:30'));
    const final = end.concerns.filter((c) => c.patientId === 'pt-elena');
    expect(final.every((c) => c.status === 'resolved')).toBe(true);
    expect(final.find((c) => c.category === 'implant_device')!.resolution).toMatchObject({ outcome: 'rescheduled', by: 'Ruth P.', at: at('08:20') });
  });

  it("frees Elena's slot, rebooks her on MR-1 Thursday, and fills the time with Priya at 10:50 AM (slot rescued)", () => {
    expect(end.slots.find((s) => s.id === 'slot-elena')!.status).toBe('moved');
    expect(end.slots.find((s) => s.patientId === 'pt-elena' && s.scannerId === 'MR-1')).toMatchObject({
      start: '2026-12-03T10:30:00-06:00', status: 'scheduled',
    });
    expect(end.gapDecisions.find((g) => g.freedSlotId === 'slot-elena')).toMatchObject({ status: 'filled', decidedBy: 'Kim L.' });
    const priya = run.snapshots.get('10:36')!.slots.find((s) => s.patientId === 'pt-priya')!;
    expect(priya).toMatchObject({ scannerId: 'MR-2', start: at('10:50'), end: at('11:15'), backfilledFrom: 'slot-elena' });
  });

  it('MR-2 leftover gap: eco nap 10:16–10:30, ready 10:35, 1.4 kWh realized (T3)', () => {
    const n = napWhere(end, (x) => x.scannerId === 'MR-2' && x.gapStart === at('10:15'));
    expect(n).toMatchObject({ lowPowerId: 'eco', status: 'completed', napStart: at('10:16'), wakeStart: at('10:30'), readyAt: at('10:35') });
    expect(n.realizedKwh).toBeCloseTo(1.4, 2);
  });

  it("Marcus's comfort plan (+10 min) moves the planned lunch nap from ready 1:55 PM to 1:45 PM (L2, T1 → T2)", () => {
    const before = nap(run.snapshots.get('11:19')!, MARCUS_NAP);
    expect(before).toMatchObject({ status: 'planned', lowPowerId: 'standby', readyAt: at('13:55'), wakeStart: at('13:35') });
    expect(before.projectedKwh).toBeCloseTo(10.463, 2);
    const after = nap(run.snapshots.get('11:21')!, MARCUS_NAP);
    expect(after).toMatchObject({ status: 'planned', readyAt: at('13:45'), wakeStart: at('13:25') });
    expect(after.reasons).toContain('extra_setup_10');
    expect(end.concerns.find((c) => c.patientId === 'pt-marcus')).toMatchObject({
      category: 'claustrophobia_anxiety', ownerRole: 'nurse', status: 'resolved', assignee: 'Dana K.',
    });
  });

  it('MR-2 lunch nap: standby 12:22 PM, wake 1:25 PM, 9.03 kWh realized (T2)', () => {
    const n = nap(end, MARCUS_NAP);
    expect(n).toMatchObject({ lowPowerId: 'standby', status: 'completed', napStart: at('12:22'), wakeStart: at('13:25'), readyAt: at('13:45') });
    expect(n.realizedKwh).toBeCloseTo(9.03, 2);
  });

  it('CT-1 shutdown nap 12:03 PM–1:00 PM, 1.805 kWh (T5); CT-2 refused by the fleet rule 12:10–12:20', () => {
    const n = napWhere(end, (x) => x.scannerId === 'CT-1' && x.gapStart === at('12:00'));
    expect(n).toMatchObject({ lowPowerId: 'shutdown', status: 'completed', napStart: at('12:03'), wakeStart: at('13:00'), readyAt: at('13:15') });
    expect(n.realizedKwh).toBeCloseTo(1.805, 2);
    for (const hhmm of ['12:10', '12:15', '12:20']) {
      const s = run.snapshots.get(hhmm)!;
      expect(s.refusals!.some((r) => r.scannerId === 'CT-2' && r.code === 'fleet_rule'), hhmm).toBe(true);
      expect(s.naps.some((x) => x.scannerId === 'CT-2' && ['offered', 'accepted', 'napping'].includes(x.status)), hhmm).toBe(false);
    }
    expect(run.snapshots.get('13:00')!.scanners.find((s) => s.id === 'CT-1')!.power.state).toBe('waking');
  });

  it('routes the 12:40 STAT CT to CT-2 (ready) while CT-1 keeps napping; CT-ED never naps', () => {
    const s = run.snapshots.get('12:41')!;
    const stat = s.slots.find((x) => x.id.startsWith('addon-'))!;
    expect(stat.exam?.name).toBe('CT head (stroke protocol)');
    expect(stat).toMatchObject({ scannerId: 'CT-2', start: at('12:40'), end: at('12:55') });
    expect(s.scanners.find((x) => x.id === 'CT-1')!.power.state).toBe('napping');
    expect(run.ctEdNapped).toBe(false);
  });

  it('7:00 PM tuck-ins: MR-1 standby with wake 6:30 AM; MR-3 (on call) eco; MR-2, CT-1, CT-2 tucked in', () => {
    const s = run.snapshots.get('19:01')!;
    const tuck = (id: string) => napWhere(s, (x) => x.scannerId === id && x.kind === 'overnight' && x.gapStart >= at('17:00'));
    expect(tuck('MR-1')).toMatchObject({
      lowPowerId: 'standby', napStart: at('19:02'), wakeStart: '2026-12-02T06:30:00-06:00', readyAt: '2026-12-02T06:45:00-06:00',
    });
    expect(['accepted', 'napping']).toContain(tuck('MR-1').status);
    expect(tuck('MR-1').projectedKwh).toBeCloseTo(57.333, 2);
    expect(tuck('MR-3').lowPowerId).toBe('eco');
    for (const id of ['MR-2', 'CT-1', 'CT-2', 'MR-3']) expect(['accepted', 'napping']).toContain(tuck(id).status);
    expect(s.naps.some((x) => x.scannerId === 'CT-ED')).toBe(false);
  });

  it('causes zero patient delays: no exam was due while its scanner was entering, napping or waking', () => {
    expect(run.delays).toEqual([]);
  });
});

describe('autoplay: no-standby (T8)', () => {
  let run: DayRun;
  beforeAll(() => { run = playDay('no-standby', '11:20', ['08:21', '10:16']); }, 120_000);
  afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); });

  it('the freed gap has no candidates, is released, and MR-2 takes an eco nap 10:16–11:10, 5.4 kWh', () => {
    expect(run.thrown).toBeUndefined();
    expect(scenarioStatus().errors).toEqual([]);
    expect(run.snapshots.get('08:21')!.gapDecisions[0]).toMatchObject({ status: 'open', candidates: [] });
    const end = getState();
    expect(end.gapDecisions[0]).toMatchObject({ status: 'released_to_nap', decidedBy: 'Kim L.' });
    const offered = napWhere(run.snapshots.get('10:16')!, (x) => x.scannerId === 'MR-2' && x.gapStart === at('10:15'));
    expect(offered).toMatchObject({ lowPowerId: 'eco', napStart: at('10:16'), wakeStart: at('11:10'), readyAt: at('11:15') });
    expect(offered.projectedKwh).toBeCloseTo(5.4, 2);
    expect(offered.reasons).toContain('shallow_preferred');
    const done = napWhere(end, (x) => x.id === offered.id);
    expect(done.status).toBe('completed');
    expect(done.realizedKwh).toBeCloseTo(5.4, 2);
    expect(end.clock.playing).toBe(false);
    expect(run.delays).toEqual([]);
  });
});

describe('interactive mode', () => {
  afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); });

  it('plays patient events but does not dispatch staff events, so the presenter performs them', () => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'interactive' }, 'presenter');
    advance(at('08:00'));
    const s = getState();
    const elena = s.concerns.filter((c) => c.patientId === 'pt-elena');
    expect(elena).toHaveLength(2);
    expect(elena.every((c) => c.status === 'new')).toBe(true);
    // Staff beats are still stop points: the next one is Omar's 8:02 click (8:00 is already past).
    const next = { at: at('08:02'), label: expect.stringContaining('Omar F. starts'), staff: true };
    expect(scenarioStatus().next).toMatchObject(next);
    // While the clock waits at 8:00, the hub names the click due now (Omar's 8:00 beat).
    expect(s.scenario!.next).toMatchObject({ at: at('08:00'), label: expect.stringContaining('Omar F.'), staff: true });
    expect(scenarioStatus().fired.map((f) => f.label)).toContain('Scheduler Kim L. takes the interpreter request');
    expect(scenarioStatus().errors).toEqual([]);
  }, 60_000);

  it('sim.jump and a playing clock stop at every staff beat, and the clock pauses there (#11, #24)', () => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'interactive' }, 'presenter');
    const stops: string[] = [];
    for (let i = 0; i < 4; i++) {
      dispatch({ type: 'sim.jump' }, 'presenter');
      stops.push(getState().clock.now.slice(11, 16));
    }
    expect(stops).toEqual(['06:30', '07:40', '07:48', '08:00']);
    expect(getState().concerns.filter((c) => c.patientId === 'pt-elena').every((c) => c.status === 'new')).toBe(true);
    expect(getState().scenario!.next).toMatchObject({ at: at('08:00'), staff: true });

    // Playing: the clock runs past the 6:30 marker, then pauses itself at the 7:48 staff beat.
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'interactive' }, 'presenter');
    dispatch({ type: 'sim.speed', speed: 300 }, 'presenter');
    dispatch({ type: 'sim.play' }, 'presenter');
    for (let i = 0; i < 40 && getState().clock.playing; i++) loopStep(2000);
    expect(getState().clock).toMatchObject({ now: at('07:48'), playing: false });
    expect(getState().log.at(-1)).toMatchObject({ actor: 'scenario', action: { type: 'sim.pause' } });
    // The presenter clicks the beat, then plays on.
    expect(getState().concerns.find((c) => c.patientId === 'pt-elena' && c.category === 'language_interpreter')!.status).toBe('new');
    expect(scenarioStatus().errors).toEqual([]);
  }, 60_000);

  it('autoplay keeps state.scenario.next on the next beat', () => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
    expect(getState().scenario!.next).toMatchObject({ at: at('06:30'), staff: false });
    dispatch({ type: 'sim.jump', to: at('07:45') }, 'presenter');
    dispatch({ type: 'sim.jump', to: at('07:45') }, 'presenter');
    expect(getState().clock.now).toBe(at('07:40'));
    expect(getState().scenario!.next).toEqual({ at: at('07:48'), label: 'Scheduler Kim L. takes the interpreter request', staff: true });
  }, 60_000);

  it('sim.jump stops at the next scripted event and fires it', () => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
    dispatch({ type: 'sim.jump' }, 'presenter');
    expect(getState().clock.now).toBe(at('06:30'));
    dispatch({ type: 'sim.jump', to: at('09:00') }, 'presenter');
    expect(getState().clock.now).toBe(at('07:40'));
    expect(getState().concerns.some((c) => c.patientId === 'pt-elena')).toBe(true);
  }, 60_000);

  it('rejects an unknown scenario name', () => {
    expect(() => dispatch({ type: 'sim.reset', scenario: 'nope', mode: 'autoplay' }, 'presenter'))
      .toThrow(expect.objectContaining({ status: 404 }));
  });
});

describe('interactive mode names every click due now', () => {
  it('at 7:48 the hub names all three of Kim L.\'s beats, and at 11:20 the comfort plan', () => {
    resetStoreForTests();
    resetScenarioRunnerForTests();
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'interactive' }, 'presenter');
    while (getState().clock.now !== at('07:48')) dispatch({ type: 'sim.jump' }, 'presenter');
    const next = getState().scenario!.next!;
    expect(next).toMatchObject({ at: at('07:48'), staff: true });
    expect(next.label).toContain('takes the interpreter request');
    expect(next.label).toContain('approved reply');
    expect(next.label).toContain('books the interpreter');
    while (getState().clock.now !== at('11:20')) dispatch({ type: 'sim.jump' }, 'presenter');
    expect(getState().scenario!.next!.label).toContain('Comfort plan');
    expect(scenarioStatus().errors).toEqual([]);
  }, 60_000);
});
