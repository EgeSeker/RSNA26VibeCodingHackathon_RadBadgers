/** Store, sim reducers and the clock: version, log, ticks, jumps, reset. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { advance, loopStep, now, stopClockLoop } from './clock';
import { DispatchError } from './errors';
import { jumpTarget, tickTo } from './reducers/sim';
import { loadSeed } from './seed';
import { setNextEventProvider } from './sim-hooks';
import { dispatch, getState, resetStoreForTests } from './store';
import { at, ELENA_TEXT, ELENA_TOKEN } from './test-helpers';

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
    expect(result!.concernIds).toEqual(['c-0005', 'c-0006']);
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
    expect(s.scenario).toEqual({ name: 'a-day-at-lakeside', mode: 'interactive' });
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
