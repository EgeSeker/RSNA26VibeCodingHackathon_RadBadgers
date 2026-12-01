/**
 * The sim clock (CLAUDE.md §11, rule 8). This is the ONLY file in src/ that may
 * read wall-clock time (`npm run check:clock` enforces it).
 *
 * - now(): sim time, from state.clock.now. Everything else uses this.
 * - A real-time loop (every SIM_TICK_MS = 500 ms, created once and kept on
 *   globalThis) advances sim time by speed × elapsed real time while playing,
 *   in sim.tick steps that stop at every whole sim minute, and never past the next
 *   scripted event (nextEventTime, provided by the scenario runner).
 * - wallClockMs(): real time, for things that must not follow the sim
 *   (rate limiting).
 */
import { SIM_TICK_MS } from '@/lib/config';
import { toMs, toZonedISO } from '@/lib/format';
import type { ISO } from '@/lib/types';
import { nextTickAt } from './reducers/sim';
import { nextEventTime } from './sim-hooks';
import { dispatch, getState } from './store';

export { nextEventTime, setNextEventProvider } from './sim-hooks';

/** Real elapsed time beyond this per loop step is dropped (laptop sleep, debugger). */
const MAX_REAL_STEP_MS = 2_000;

interface ClockRuntime {
  timer?: ReturnType<typeof setInterval>;
  lastWallMs: number;
  /** Sim milliseconds not yet applied (state times have whole seconds). */
  carrySimMs: number;
  /** The loop body; reassigned on every module load so hot reload picks up new code. */
  step: () => void;
}

const g = globalThis as unknown as { __scanreadyClock?: ClockRuntime };

/** Real wall-clock milliseconds. Only for rate limiting and the loop below, never for sim logic. */
export function wallClockMs(): number {
  return Date.now();
}

/** Current sim time. */
export function now(): ISO {
  return getState().clock.now;
}

/**
 * Advance sim time to `to` with sim.tick steps that stop at every whole sim minute
 * (nextTickAt), so time-based transitions never skip and engine events (gap starts,
 * offers) land on the minute grid even when the loop's steps fall on odd seconds.
 * Returns the number of ticks dispatched.
 */
export function advance(to: ISO): number {
  let ticks = 0;
  while (toMs(now()) < toMs(to)) {
    const next = nextTickAt(now(), to);
    try {
      dispatch({ type: 'sim.tick', now: next }, 'clock');
    } catch (err) {
      console.error('sim.tick failed; clock stopped at', now(), err);
      break;
    }
    ticks++;
  }
  return ticks;
}

/**
 * One loop step: `elapsedRealMs` of real time at the current speed, clamped to
 * the next scripted event. Exported for tests.
 */
export function loopStep(elapsedRealMs: number): void {
  const rt = clockRuntime();
  const { clock } = getState();
  if (!clock.playing) { rt.carrySimMs = 0; return; }
  const simMs = Math.min(elapsedRealMs, MAX_REAL_STEP_MS) * clock.speed + rt.carrySimMs;
  const wholeSec = Math.floor(simMs / 1000) * 1000;
  rt.carrySimMs = simMs - wholeSec;
  const fromMs = toMs(clock.now);
  let targetMs = fromMs + wholeSec;
  const ev = nextEventTime();
  if (ev && toMs(ev) > fromMs && targetMs > toMs(ev)) {
    targetMs = toMs(ev);
    rt.carrySimMs = 0;
  }
  if (targetMs > fromMs) advance(toZonedISO(targetMs));
}

function clockRuntime(): ClockRuntime {
  if (!g.__scanreadyClock) g.__scanreadyClock = { lastWallMs: wallClockMs(), carrySimMs: 0, step: () => {} };
  return g.__scanreadyClock;
}

function realStep(): void {
  const rt = clockRuntime();
  const wall = wallClockMs();
  const elapsed = wall - rt.lastWallMs;
  rt.lastWallMs = wall;
  loopStep(elapsed);
}

/** Start the real-time loop once per process. Called lazily by the API routes. */
export function ensureClockLoop(): void {
  const rt = clockRuntime();
  rt.step = realStep;
  if (rt.timer) return;
  rt.lastWallMs = wallClockMs();
  rt.timer = setInterval(() => {
    try { g.__scanreadyClock?.step(); } catch (err) { console.error('clock loop step failed', err); }
  }, SIM_TICK_MS);
  // Do not keep a process (or a test worker) alive just for the clock.
  (rt.timer as { unref?: () => void }).unref?.();
}

export function stopClockLoop(): void {
  const rt = g.__scanreadyClock;
  if (rt?.timer) clearInterval(rt.timer);
  if (rt) rt.timer = undefined;
}
