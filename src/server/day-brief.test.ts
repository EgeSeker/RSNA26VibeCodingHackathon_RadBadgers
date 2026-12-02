/**
 * The 6:30 AM day brief (src/server/day-brief.ts, CLAUDE.md §10, §11): stored once per sim
 * day through `ai.brief`, in the scripted day, without a scenario, after a jump, and again
 * after sim.reset; nothing at all happens while the clock stays before 6:30.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppState, LoggedAction } from '@/lib/types';
import { templateBrief } from '@/ai/brief-template';
import { advance, loopStep, stopClockLoop } from './clock';
import { briefDue, ensureDayBrief, resetDayBriefForTests } from './day-brief';
import { ensureScenarioRunner, resetScenarioRunnerForTests } from './scenario';
import { dispatch, getState, resetStoreForTests } from './store';
import { at, seedAt } from './test-helpers';

const briefsInLog = (s: AppState): LoggedAction[] =>
  s.log.filter((l) => (l.action as { type: string }).type === 'ai.brief');

/** Fresh store and runner (which attaches the brief hook), reset into a scenario or none. */
function start(scenario?: string, mode: 'autoplay' | 'interactive' = 'autoplay'): void {
  resetStoreForTests();
  resetScenarioRunnerForTests();
  ensureScenarioRunner();
  dispatch({ type: 'sim.reset', ...(scenario ? { scenario } : {}), mode }, 'presenter');
}

beforeEach(() => { resetStoreForTests(); resetScenarioRunnerForTests(); });
afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); });

describe('briefDue (pure)', () => {
  const seed = seedAt('06:00');
  const brief = (iso: string) => ({ lines: ['x'], source: 'fallback' as const, at: iso });

  it('is due from 6:30 AM local until a brief from the same local day is stored', () => {
    expect(briefDue(seed)).toBe(false);
    expect(briefDue(seedAt('06:29'))).toBe(false);
    expect(briefDue(seedAt('06:30'))).toBe(true);
    expect(briefDue(seedAt('19:00'))).toBe(true);
    expect(briefDue({ ...seedAt('09:00'), brief: brief(at('06:30')) })).toBe(false);
  });

  it('is due again on the next sim day at 6:30, not before', () => {
    const yesterday = brief(at('06:30'));
    const nextDay = (hhmm: string) => ({ ...seed, clock: { ...seed.clock, now: at(hhmm, '2026-12-02') }, brief: yesterday });
    expect(briefDue(nextDay('06:00'))).toBe(false);
    expect(briefDue(nextDay('06:30'))).toBe(true);
  });
});

describe('the 6:30 AM brief in the scripted day (autoplay)', () => {
  it('is stored at 6:30 from the template, once, and kept through the morning', () => {
    start('a-day-at-lakeside');
    advance(at('06:29'));
    expect(getState().brief).toBeUndefined();

    advance(at('06:30'));
    const s = getState();
    expect(s.brief).toEqual({ ...templateBrief(s), at: at('06:30') });
    expect(s.brief!.source).toBe('fallback');
    expect(s.brief!.lines.length).toBeGreaterThanOrEqual(1);
    expect(s.brief!.lines.length).toBeLessThanOrEqual(5);
    // §11: MR-1 is waking from its overnight standby (T6) and CT-ED stays always ready.
    expect(s.brief!.lines.join('\n')).toContain('MR-1 ready 6:45 AM');
    expect(s.brief!.lines.join('\n')).toContain('CT-ED stays always ready');
    expect(briefsInLog(s)).toEqual([{ at: at('06:30'), actor: 'ai', action: { type: 'ai.brief', brief: s.brief } }]);

    // Elena's scripted submission at 7:40 dispatches from inside the runner: still one brief.
    advance(at('08:00'));
    expect(getState().concerns.some((c) => c.patientId === 'pt-elena')).toBe(true);
    expect(briefsInLog(getState())).toHaveLength(1);
    expect(getState().brief!.at).toBe(at('06:30'));
  }, 60_000);

  it('lands at 6:30 when the playing clock reaches the 6:30 marker', () => {
    start('a-day-at-lakeside');
    dispatch({ type: 'sim.speed', speed: 300 }, 'presenter');
    dispatch({ type: 'sim.play' }, 'presenter');
    // 300× · 2 s = 10 sim min a step; the loop never steps past the 6:30 marker.
    for (let i = 0; i < 10 && getState().clock.now < at('06:30'); i++) loopStep(2000);
    expect(getState().clock.now).toBe(at('06:30'));
    expect(getState().brief).toMatchObject({ at: at('06:30'), source: 'fallback' });
  });

  it('is there when a "Next event" jump stops at the 6:30 marker (interactive)', () => {
    start('a-day-at-lakeside', 'interactive');
    dispatch({ type: 'sim.jump' }, 'presenter');
    expect(getState().clock.now).toBe(at('06:30'));
    expect(getState().brief).toMatchObject({ at: at('06:30') });
  });
});

describe('sim.reset', () => {
  it('clears the brief, and a new one is stored when the clock reaches 6:30 again', () => {
    start('a-day-at-lakeside');
    advance(at('06:45'));
    expect(getState().brief).toBeDefined();

    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
    expect(getState().clock.now).toBe(at('06:00'));
    expect(getState().brief).toBeUndefined();
    expect(briefsInLog(getState())).toEqual([]);

    advance(at('06:29'));
    expect(getState().brief).toBeUndefined();
    advance(at('06:30'));
    expect(getState().brief).toMatchObject({ at: at('06:30'), source: 'fallback' });
    expect(briefsInLog(getState())).toHaveLength(1);
  });
});

describe('without a scenario', () => {
  it('is stored at 6:30 by the clock alone', () => {
    start();
    expect(getState().scenario).toBeUndefined();
    advance(at('06:30'));
    expect(getState().brief).toMatchObject({ at: at('06:30'), source: 'fallback' });
  });

  it('a jump past 6:30 gets the brief where it lands, built from the state there', () => {
    start();
    dispatch({ type: 'sim.jump', to: at('09:00') }, 'presenter');
    const s = getState();
    expect(s.clock.now).toBe(at('09:00'));
    expect(s.brief).toEqual({ ...templateBrief(s), at: at('09:00') });
    expect(briefsInLog(s)).toHaveLength(1);
  });

  it('catches up when attached after 6:30 with no brief (e.g. a dev hot reload)', () => {
    start();
    resetDayBriefForTests();
    dispatch({ type: 'sim.jump', to: at('07:00') }, 'presenter');
    expect(getState().brief).toBeUndefined();
    ensureDayBrief();
    expect(getState().brief).toMatchObject({ at: at('07:00') });
  });
});

describe('before 6:30', () => {
  it('changes nothing at all while the clock stays before 6:30', () => {
    const run = (withBrief: boolean): AppState => {
      start('a-day-at-lakeside');
      if (!withBrief) resetDayBriefForTests();
      advance(at('06:10'));
      dispatch({ type: 'sim.jump', to: at('06:29') }, 'presenter');
      expect(getState().clock.now).toBe(at('06:29'));
      return getState();
    };
    const without = run(false);
    const withHook = run(true);
    expect(withHook.brief).toBeUndefined();
    expect(briefsInLog(withHook)).toEqual([]);
    expect(withHook).toEqual(without);
  });
});
