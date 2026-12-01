'use client';
/**
 * useAppState: the one way client components read and change state.
 *
 *   const { state, version, error, dispatch } = useAppState();
 *   if (!state) return <Skeleton />;
 *   await dispatch({ type: 'concern.assign', concernId, assignee: 'Dana K.' }, 'Dana K.');
 *
 *   // History (trends, leaderboard) or the action log are sent only on request:
 *   const { state } = useAppState({ include: ['history'] });
 *
 * - Polls GET /api/state?v=<version> every POLL_MS (1 s). One shared poller per
 *   include-set, however many components use it. Polling pauses while the tab is
 *   hidden and refetches at once when it comes back.
 * - `state.history` and `state.log` are [] unless you asked for them in `include`.
 * - `dispatch(action, actor)` POSTs to /api/actions and refetches right after.
 *   It never throws: it resolves { ok: false, error } on a 4xx/5xx or a network
 *   error. `actor` is the staff name (STAFF_BY_ROLE[role].name) or 'patient'.
 * - All times in `state` are sim time; use state.clock.now, never the wall clock (rule 8).
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { ActionInput } from '@/lib/actions';
import { POLL_MS } from '@/lib/config';
import type { AppState } from '@/lib/types';

type Include = 'history' | 'log';

export interface AppStateSnapshot { state: AppState | null; version: number; error?: string }

export interface DispatchOutcome { ok: boolean; error?: string; result?: unknown }

interface Poller {
  key: string;
  include: Include[];
  snapshot: AppStateSnapshot;
  listeners: Set<() => void>;
  timer?: ReturnType<typeof setTimeout>;
  inflight: boolean;
  refetchQueued: boolean;
}

const pollers = new Map<string, Poller>();
const EMPTY: AppStateSnapshot = { state: null, version: 0 };

function keyOf(include: readonly Include[] = []): string {
  return [...new Set(include)].sort().join(',');
}

function getPoller(key: string): Poller {
  let p = pollers.get(key);
  if (!p) {
    p = {
      key, include: key ? (key.split(',') as Include[]) : [], snapshot: EMPTY,
      listeners: new Set(), inflight: false, refetchQueued: false,
    };
    pollers.set(key, p);
  }
  return p;
}

function publish(p: Poller, snapshot: AppStateSnapshot) {
  p.snapshot = snapshot;
  for (const l of p.listeners) l();
}

function isHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function schedule(p: Poller, delayMs = POLL_MS) {
  if (p.timer) clearTimeout(p.timer);
  p.timer = undefined;
  if (!p.listeners.size || isHidden()) return;
  p.timer = setTimeout(() => { void fetchState(p); }, delayMs);
}

async function fetchState(p: Poller): Promise<void> {
  if (p.inflight) { p.refetchQueued = true; return; }
  p.inflight = true;
  try {
    const params = new URLSearchParams();
    if (p.snapshot.state) params.set('v', String(p.snapshot.version));
    if (p.include.length) params.set('include', p.include.join(','));
    const res = await fetch(`/api/state?${params}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`State request failed (${res.status})`);
    const body = (await res.json()) as { unchanged?: true; version: number; state?: Partial<AppState> };
    if (body.unchanged) {
      if (p.snapshot.error) publish(p, { ...p.snapshot, error: undefined });
    } else if (body.state) {
      const state = { history: [], log: [], ...body.state } as AppState;
      publish(p, { state, version: body.version });
    }
  } catch (err) {
    publish(p, { ...p.snapshot, error: err instanceof Error ? err.message : 'Could not reach the server' });
  } finally {
    p.inflight = false;
    if (p.refetchQueued) {
      p.refetchQueued = false;
      void fetchState(p);
    } else {
      schedule(p);
    }
  }
}

let visibilityHooked = false;
function hookVisibility() {
  if (visibilityHooked || typeof document === 'undefined') return;
  visibilityHooked = true;
  document.addEventListener('visibilitychange', () => {
    for (const p of pollers.values()) {
      if (isHidden()) schedule(p);          // clears the timer
      else if (p.listeners.size) void fetchState(p);
    }
  });
}

/** Refetch every active poller now (after a dispatch). */
function refetchAll() {
  for (const p of pollers.values()) if (p.listeners.size) void fetchState(p);
}

/** POST one action. Usable outside React too. */
export async function dispatchAction(action: ActionInput, actor: string): Promise<DispatchOutcome> {
  try {
    const res = await fetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor, action }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; result?: unknown };
    if (!res.ok || !body.ok) return { ok: false, error: body.error ?? `Request failed (${res.status})` };
    return { ok: true, result: body.result ?? undefined };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not reach the server' };
  } finally {
    refetchAll();
  }
}

export function useAppState(opts?: { include?: Include[] }): AppStateSnapshot & {
  dispatch: (action: ActionInput, actor: string) => Promise<DispatchOutcome>;
} {
  const key = keyOf(opts?.include);

  const subscribe = useCallback((onChange: () => void) => {
    const p = getPoller(key);
    hookVisibility();
    p.listeners.add(onChange);
    if (p.listeners.size === 1) void fetchState(p);
    return () => {
      p.listeners.delete(onChange);
      if (!p.listeners.size && p.timer) { clearTimeout(p.timer); p.timer = undefined; }
    };
  }, [key]);

  const snapshot = useSyncExternalStore(subscribe, () => getPoller(key).snapshot, () => EMPTY);
  return { ...snapshot, dispatch: dispatchAction };
}
