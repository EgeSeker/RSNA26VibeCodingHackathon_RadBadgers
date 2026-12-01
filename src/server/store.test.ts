/** Store, sim reducers and the clock: version, log, ticks, jumps, reset. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { advance, loopStep, now, stopClockLoop } from './clock';
import { DispatchError } from './errors';
import { assertJumpInRange, jumpTarget, nextTickAt, simJump, tickTo } from './reducers/sim';
import { loadSeed } from './seed';
import { setNextEventProvider } from './sim-hooks';
import { dispatch, getState, resetStoreForTests, subscribe } from './store';
import { advanceTo, apply, at, ELENA_TEXT, ELENA_TOKEN, seedAt } from './test-helpers';

beforeEach(() => { resetStoreForTests(); setNextEventProvider(undefined); });
afterEach(() => { stopClockLoop(); setNextEventProvider(undefined); });

describe('sim.tick transitions (level-based)', () => {
  it('starts slots at start and completes them at end; never starts a freed slot', () => {
    const s0 = loadSeed();
    const moved = { ...s0, slots: s0.slots.map((s) => (s.id === 'MR-2-1201-0700' ? { ...s, status: 'moved' as const } : s)) };
    const s1 = tickTo(moved, at('07:05'));
    expect(s1.slots.find((s) => s.id === 'MR-1-1201-0700')!.status).toBe('in_progress');
    expect(s1.slots.find((s) => s.id === 'MR-2-1201-0700')!.status).toBe('moved');
    const s2 = tickTo(s1, at('07:45'));
    expect(s2.slots.find((s) => s.id === 'MR-1-1201-0700')!.status).toBe('completed');
    expect(s2.slots.find((s) => s.id === 'MR-1-1201-0745')!.status).toBe('in_progress');
    // A jump straight past a slot completes it.
    expect(tickTo(s0, at('09:00')).slots.find((s) => s.id === 'MR-1-1201-0700')!.status).toBe('completed');
  });

  it('escalates open concerns past resolve-by, and time never moves backwards', () => {
    const s = tickTo(loadSeed(), at('07:44'));
    expect(s.concerns.find((c) => c.id === 'c-0003')!.status).toBe('new');
    const t = tickTo(s, at('07:45'));
    expect(t.concerns.find((c) => c.id === 'c-0003')!.status).toBe('escalated');
    expect(tickTo(t, at('07:00'))).toBe(t);
  });

  it('jumpTarget: given time, else next event, else +15 min, never past the next event', () => {
    expect(jumpTarget(at('07:00'), undefined, undefined)).toBe(at('07:15'));
    expect(jumpTarget(at('07:00'), at('09:00'), undefined)).toBe(at('09:00'));
    expect(jumpTarget(at('07:00'), undefined, at('07:40'))).toBe(at('07:40'));
    expect(jumpTarget(at('07:00'), at('09:00'), at('07:40'))).toBe(at('07:40'));
    expect(jumpTarget(at('07:00'), at('07:10'), at('07:40'))).toBe(at('07:10'));
  });
});

describe('store.dispatch', () => {
  it('increments version, logs actions with actor and sim time, but not sim.tick', () => {
    const v0 = getState().version;
    dispatch({ type: 'sim.speed', speed: 300 }, 'presenter');
    dispatch({ type: 'sim.tick', now: at('06:01') }, 'clock');
    const s = getState();
    expect(s.version).toBe(v0 + 2);
    expect(s.clock).toMatchObject({ speed: 300, now: at('06:01') });
    expect(s.log).toEqual([{ at: at('06:00'), actor: 'presenter', action: { type: 'sim.speed', speed: 300 } }]);
  });

  it('returns the reducer result and leaves state unchanged on a DispatchError', () => {
    dispatch({ type: 'sim.jump', to: at('07:40') }, 'presenter');
    const { result } = dispatch({
      type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, chips: [], language: 'es',
    }, 'patient');
    expect(result!.concernIds).toEqual(['c-0006', 'c-0007']);
    const before = getState();
    expect(() => dispatch({ type: 'concern.start', concernId: 'c-9999' }, 'Omar F.')).toThrow(DispatchError);
    expect(getState()).toBe(before);
  });

  it('sim.jump steps minute by minute and stops at the next scripted event', () => {
    setNextEventProvider(() => at('07:40'));
    dispatch({ type: 'sim.jump', to: at('09:00') }, 'presenter');
    expect(getState().clock.now).toBe(at('07:40'));
    expect(getState().slots.find((s) => s.id === 'CT-1-1201-0700')!.status).toBe('completed');   // 7:00–7:25
    expect(getState().slots.find((s) => s.id === 'MR-1-1201-0700')!.status).toBe('in_progress'); // 7:00–7:45
    expect(getState().log.at(-1)!.action).toEqual({ type: 'sim.jump', to: at('07:40') });
  });

  it('sim.reset reloads the seed, keeps version monotonic, and records the scenario', () => {
    dispatch({ type: 'sim.jump', to: at('08:00') }, 'presenter');
    dispatch({ type: 'sim.play' }, 'presenter');
    const v = getState().version;
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'interactive' }, 'presenter');
    const s = getState();
    expect(s.version).toBe(v + 1);
    expect(s.clock).toEqual(loadSeed().clock);
    expect(s.scenario).toEqual({
      name: 'a-day-at-lakeside', mode: 'interactive',
      next: { at: at('06:30'), label: expect.stringContaining('Day brief'), staff: false },
    });
    expect(s.log).toHaveLength(1);
    expect(s.log[0]).toMatchObject({ at: at('06:00'), actor: 'presenter' });
  });
});

describe('clock', () => {
  it('advance() ticks at most one sim minute at a time', () => {
    const v0 = getState().version;
    expect(advance(at('06:10'))).toBe(10);
    expect(now()).toBe(at('06:10'));
    expect(getState().version).toBe(v0 + 10);
  });

  it('loopStep advances speed × real time while playing, carrying sub-second remainders', () => {
    loopStep(500);
    expect(now()).toBe(at('06:00'));                  // paused: nothing happens
    dispatch({ type: 'sim.speed', speed: 60 }, 'presenter');
    dispatch({ type: 'sim.play' }, 'presenter');
    loopStep(500);                                     // 30 sim seconds
    expect(now()).toBe('2026-12-01T06:00:30-06:00');
    dispatch({ type: 'sim.speed', speed: 1 }, 'presenter');
    loopStep(500); loopStep(500);                      // 0.5 s + 0.5 s → 1 s
    expect(now()).toBe('2026-12-01T06:00:31-06:00');
  });

  it('loopStep never passes the next scripted event', () => {
    setNextEventProvider(() => at('06:02'));
    dispatch({ type: 'sim.speed', speed: 300 }, 'presenter');
    dispatch({ type: 'sim.play' }, 'presenter');
    loopStep(2000);                                    // would be 10 sim minutes
    expect(now()).toBe(at('06:02'));
  });
});

// ── Review fixes (#10, #18, #25) ────────────────────────────────────────────

describe('whole-minute ticks (#10)', () => {
  it('nextTickAt stops at the next whole sim minute, or at the target if sooner', () => {
    expect(nextTickAt('2026-12-01T06:00:30-06:00', at('06:05'))).toBe(at('06:01'));
    expect(nextTickAt(at('06:00'), at('06:05'))).toBe(at('06:01'));
    expect(nextTickAt('2026-12-01T06:00:30-06:00', '2026-12-01T06:00:50-06:00')).toBe('2026-12-01T06:00:50-06:00');
  });

  it('advance() from an odd second ticks on whole minutes, then the remainder', () => {
    dispatch({ type: 'sim.tick', now: '2026-12-01T06:00:30-06:00' }, 'clock');
    const seen: string[] = [];
    const off = subscribe((s, a) => { if (a.type === 'sim.tick') seen.push(s.clock.now.slice(11, 19)); });
    advance('2026-12-01T06:02:10-06:00');
    off();
    expect(seen).toEqual(['06:01:00', '06:02:00', '06:02:10']);
  });

  it("a jump from an odd second still opens CT-1's midday gap on the whole minute (T5 numbers)", () => {
    dispatch({ type: 'sim.tick', now: '2026-12-01T11:50:30-06:00' }, 'clock');
    dispatch({ type: 'sim.jump', to: at('12:01') }, 'presenter');
    const n = getState().naps.find((x) => x.scannerId === 'CT-1' && x.status === 'offered')!;
    expect(n).toMatchObject({ gapStart: at('12:00'), napStart: at('12:03'), wakeStart: at('13:00'), readyAt: at('13:15') });
    expect(n.projectedKwh).toBeCloseTo(1.805, 2);
  });
});

describe('sim.jump bound (#18)', () => {
  it('refuses a target more than 48 h ahead with a 400, leaving state unchanged', () => {
    const before = getState();
    expect(() => dispatch({ type: 'sim.jump', to: '2026-12-03T06:00:01-06:00' }, 'presenter'))
      .toThrow(expect.objectContaining({ status: 400 }));
    expect(getState()).toBe(before);
    expect(() => assertJumpInRange(at('06:00'), '2026-12-03T06:00:00-06:00')).not.toThrow();
    expect(() => simJump(before, { type: 'sim.jump', to: '2026-12-04T06:00:00-06:00' }, { now: before.clock.now, actor: 'x' }))
      .toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe('open blocker holds the exam (#25)', () => {
  it("Elena's slot stays scheduled past its start and end while the pacemaker blocker is open, and starts once it is resolved", () => {
    let s = apply(seedAt('07:40'), { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    const implant = s.concerns.find((c) => c.patientId === 'pt-elena' && c.category === 'implant_device')!;
    s = advanceTo(s, '10:31');
    expect(s.slots.find((x) => x.id === 'slot-elena')!.status).toBe('scheduled');
    expect(advanceTo(s, '11:20').slots.find((x) => x.id === 'slot-elena')!.status).toBe('scheduled');
    s = apply(advanceTo(s, '10:40'), {
      type: 'concern.resolve', concernId: implant.id, outcome: 'cleared', note: 'Device record checked.', extraSetupMin: 0, by: 'Ruth P.',
    }).state;
    expect(advanceTo(s, '10:41').slots.find((x) => x.id === 'slot-elena')!.status).toBe('in_progress');
  });

  it('a blocker cleared after the exam window does not mark the never-run exam completed', () => {
    let s = apply(seedAt('07:40'), { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    const implant = s.concerns.find((c) => c.patientId === 'pt-elena' && c.category === 'implant_device')!;
    s = apply(advanceTo(s, '11:20'), {
      type: 'concern.resolve', concernId: implant.id, outcome: 'cleared', note: 'Device record checked.', extraSetupMin: 0, by: 'Ruth P.',
    }).state;
    expect(advanceTo(s, '11:21').slots.find((x) => x.id === 'slot-elena')!.status).toBe('scheduled');
  });

  it('a non-blocker open concern does not hold the exam', () => {
    const s = tickTo(loadSeed(), at('09:31'));
    expect(s.slots.find((x) => x.id === 'MR-1-1201-0930')!.status).toBe('in_progress');   // c-0001 mobility, needs_action
  });
});
