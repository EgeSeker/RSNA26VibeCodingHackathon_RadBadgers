/**
 * The in-memory store (CLAUDE.md §5, rule 10). One AppState, kept on globalThis
 * so dev hot reload and separate route bundles share one instance. No database.
 *
 * Every state change goes through `dispatch(action, actor)`:
 *   reducer → recompute(state, now) → version + 1 → append to the action log
 * (except UNLOGGED_ACTION_TYPES, i.e. sim.tick). `version` grows monotonically,
 * also across sim.reset, so pollers never miss a change.
 *
 * Server only. Browsers read through GET /api/state and write through POST /api/actions.
 */
import { UNLOGGED_ACTION_TYPES, type Action, type ActionType } from '@/lib/actions';
import { toMs } from '@/lib/format';
import type { AppState, ISO } from '@/lib/types';
import { recompute } from './recompute';
import { reduce, type DispatchResult } from './reducers';
import { assertJumpInRange, jumpTarget, nextTickAt } from './reducers/sim';
import { loadSeed } from './seed';
import { nextEventTime } from './sim-hooks';

type Listener = (state: AppState, action: Action) => void;

interface StoreRuntime { state: AppState; listeners: Set<Listener>; dispatching: boolean }

const g = globalThis as unknown as { __scanreadyStore?: StoreRuntime };

function runtime(): StoreRuntime {
  if (!g.__scanreadyStore) {
    const seed = loadSeed();
    g.__scanreadyStore = { state: recompute(seed, seed.clock.now), listeners: new Set(), dispatching: false };
  }
  return g.__scanreadyStore;
}

export function getState(): AppState {
  return runtime().state;
}

/** Called after every dispatch (e.g. by the scenario runner). Returns an unsubscribe function. */
export function subscribe(listener: Listener): () => void {
  const rt = runtime();
  rt.listeners.add(listener);
  return () => { rt.listeners.delete(listener); };
}

/** One reducer step plus recompute, at the time the action leaves the clock. */
function step(state: AppState, action: Action, actor: string): { state: AppState; result?: DispatchResult } {
  const r = reduce(state, action, { now: state.clock.now, actor });
  return { state: recompute(r.state, r.state.clock.now), result: r.result };
}

const UNLOGGED = new Set<ActionType>(UNLOGGED_ACTION_TYPES);

/**
 * Apply an action. Throws DispatchError (status 400/404/409) when it does not
 * apply; state is then unchanged. `sim.jump` is expanded into ticks on whole sim
 * minutes (nextTickAt), so time-based transitions and engine events never skip and
 * land on the minute grid; it stops at the next scripted event and is refused (400)
 * more than MAX_JUMP_HOURS ahead.
 */
export function dispatch(action: Action, actor: string): { state: AppState; result?: DispatchResult } {
  const rt = runtime();
  if (rt.dispatching) throw new Error('dispatch called from inside a reducer; dispatch from a listener or later instead');
  rt.dispatching = true;
  let next: AppState;
  let result: DispatchResult | undefined;
  try {
    const prev = rt.state;
    let logged: Action = action;
    if (action.type === 'sim.jump') {
      assertJumpInRange(prev.clock.now, action.to);
      const target = jumpTarget(prev.clock.now, action.to, nextEventTime());
      next = prev;
      while (toMs(next.clock.now) < toMs(target)) {
        next = step(next, { type: 'sim.tick', now: nextTickAt(next.clock.now, target) }, actor).state;
      }
      logged = { ...action, to: target };   // log where the jump actually landed
      next = step(next, logged, actor).state;
    } else {
      ({ state: next, result } = step(prev, action, actor));
    }
    const at: ISO = action.type === 'sim.reset' ? next.clock.now : prev.clock.now;
    next = {
      ...next,
      version: prev.version + 1,
      log: UNLOGGED.has(action.type) ? next.log : [...next.log, { at, actor, action: logged }],
    };
    rt.state = next;
  } finally {
    rt.dispatching = false;
  }
  for (const l of rt.listeners) {
    try { l(next, action); } catch (err) { console.error('store listener failed', err); }
  }
  return { state: next, result };
}

/** Tests only: drop the singleton so the next getState() reseeds. */
export function resetStoreForTests(): void {
  delete g.__scanreadyStore;
}
