/**
 * Scenario runner (CLAUDE.md §11). Plays a scenario's timed events through
 * store.dispatch (rule 10), exactly at their sim times and in file order.
 *
 * How it hooks in:
 * - It subscribes to the store. `sim.reset { scenario, mode }` (re)loads the scenario
 *   named in state.scenario; a reset without a scenario stops it.
 * - It registers `nextEventTime` (sim-hooks), so the clock loop and `sim.jump` never
 *   step past the next event. After every dispatch it fires all events that are due
 *   (event time <= sim now). Dispatching from a store listener is allowed.
 * - Autoplay fires every event. In interactive mode `staff: true` events are still stop
 *   points (the clock and `sim.jump` stop there, and a playing clock pauses), but they
 *   are recorded without being dispatched, so the presenter performs them.
 *   `p1: true` events are always skipped (feature not built).
 * - `state.scenario.next` (the next beat, with its `staff` flag) is kept up to date by
 *   the sim reducers on every clock move (src/server/reducers/sim.ts).
 * - A scripted `concern.submit` goes through the same post-submit hook as the POST
 *   route (`afterSubmit` in src/server/triage.ts), so it can use the AI cache.
 *
 * Event actions may contain symbolic references, resolved against the state at fire
 * time (format in scenario-files.ts). An event that cannot be resolved or dispatched
 * is logged and recorded in `scenarioStatus().errors`; the day keeps playing.
 *
 * Server only. State lives on globalThis so dev hot reload keeps one runner.
 */
import { ActionSchema, type Action } from '@/lib/actions';
import { atLocal, localDate, toMs } from '@/lib/format';
import type { AppState, ISO, Nap, ScenarioMode } from '@/lib/types';
import { ensureDayBrief, resetDayBriefForTests } from './day-brief';
import { getScenario, type Scenario, type ScenarioEvent } from './scenario-files';
import { setNextEventProvider } from './sim-hooks';
import { dispatch, getState, subscribe } from './store';
import { afterSubmit } from './triage';
import { ensureWeeklySummary, resetWeeklySummaryForTests } from './weekly-summary';

export interface ScenarioError { at: ISO; label: string; error: string }

interface RunnerRuntime {
  scenario?: Scenario;
  mode: ScenarioMode;
  /** Local date the events' HH:mm refer to (the seed's demo day). */
  date: string;
  /** Index of the next event not yet fired or skipped. */
  cursor: number;
  firing: boolean;
  errors: ScenarioError[];
  fired: { at: ISO; label: string }[];
  unsubscribe?: () => void;
}

const g = globalThis as unknown as { __scanreadyScenario?: RunnerRuntime };

function rt(): RunnerRuntime {
  if (!g.__scanreadyScenario) {
    g.__scanreadyScenario = { mode: 'autoplay', date: '', cursor: 0, firing: false, errors: [], fired: [] };
  }
  return g.__scanreadyScenario;
}

// ── Event selection ─────────────────────────────────────────────────────────

/** Is this event a stop point? Every event except `p1` ones, in both modes (staff beats included). */
function plays(ev: ScenarioEvent): boolean {
  return !ev.p1;
}

/** Is this event dispatched by the runner? Staff events in interactive mode are left to the presenter. */
function dispatches(ev: ScenarioEvent, mode: ScenarioMode): boolean {
  return !(ev.staff && mode === 'interactive');
}

function eventTime(r: RunnerRuntime, ev: ScenarioEvent): ISO {
  return atLocal(r.date, ev.at);
}

/** The runner's scenario is the one in state (a store reset in tests drops it). */
function active(r: RunnerRuntime): boolean {
  const s = getState().scenario;
  return !!r.scenario && !!s && s.name === r.scenario.name;
}

/** Next playable event at or after the cursor, with its index. */
function nextPlayable(r: RunnerRuntime): { ev: ScenarioEvent; index: number; at: ISO } | undefined {
  if (!r.scenario) return undefined;
  for (let i = r.cursor; i < r.scenario.events.length; i++) {
    const ev = r.scenario.events[i];
    if (plays(ev)) return { ev, index: i, at: eventTime(r, ev) };
  }
  return undefined;
}

/** Sim time of the next scripted event (registered as the clock's nextEventTime). */
export function nextScenarioEventTime(): ISO | undefined {
  const r = rt();
  return active(r) ? nextPlayable(r)?.at : undefined;
}

// ── Symbolic references ─────────────────────────────────────────────────────

class ResolveError extends Error {}

const OPEN_NAP = new Set<Nap['status']>(['offered', 'planned']);

function resolveRef(state: AppState, key: string, spec: unknown, date: string): unknown {
  const q = (spec ?? {}) as Record<string, string | undefined>;
  switch (key) {
    case '$token': {
      const p = state.patients.find((x) => x.id === q.patientId);
      if (!p) throw new ResolveError(`no patient ${q.patientId}`);
      return p.token;
    }
    case '$concern': {
      const matches = state.concerns
        .filter((c) => c.patientId === q.patientId && c.category === q.category)
        .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt) || b.id.localeCompare(a.id));
      const c = matches.find((x) => x.status !== 'resolved') ?? matches[0];
      if (!c) throw new ResolveError(`no ${q.category} concern for ${q.patientId}`);
      return c.id;
    }
    case '$nap': {
      const now = toMs(state.clock.now);
      const nap = state.naps
        .filter((n) => n.scannerId === q.scannerId && OPEN_NAP.has(n.status)
          && (!q.nextSlotId || n.nextSlotId === q.nextSlotId)
          && (!q.kind || n.kind === q.kind)
          && (q.at !== 'current' || (n.status === 'offered' && toMs(n.gapStart) <= now)))
        .sort((a, b) => toMs(a.napStart) - toMs(b.napStart))[0];
      if (!nap) throw new ResolveError(`no open nap on ${q.scannerId} matching ${JSON.stringify(q)}`);
      return nap.id;
    }
    case '$gapDecision': {
      const d = state.gapDecisions.find((x) => x.freedSlotId === q.freedSlotId);
      if (!d) throw new ResolveError(`no gap decision for ${q.freedSlotId}`);
      return d.id;
    }
    case '$time': {
      if (typeof spec !== 'string') throw new ResolveError('$time needs "HH:mm" or "YYYY-MM-DD HH:mm"');
      const m = /^(?:(\d{4}-\d{2}-\d{2}) )?(\d{2}:\d{2})$/.exec(spec);
      if (!m) throw new ResolveError(`bad $time ${spec}`);
      return atLocal(m[1] ?? date, m[2]);
    }
    default:
      throw new ResolveError(`unknown reference ${key}`);
  }
}

/** Replace every { "$ref": spec } object in `value` with what it refers to in `state`. */
export function resolveRefs(state: AppState, value: unknown, date: string): unknown {
  if (Array.isArray(value)) return value.map((v) => resolveRefs(state, v, date));
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0][0].startsWith('$')) return resolveRef(state, entries[0][0], entries[0][1], date);
    return Object.fromEntries(entries.map(([k, v]) => [k, resolveRefs(state, v, date)]));
  }
  return value;
}

// ── Firing ──────────────────────────────────────────────────────────────────

function fire(r: RunnerRuntime, ev: ScenarioEvent, at: ISO): void {
  r.fired.push({ at, label: ev.label });
  if (!dispatches(ev, r.mode)) {
    // The presenter's beat: stop the clock here so they can click it.
    if (getState().clock.playing) {
      try { dispatch({ type: 'sim.pause' }, 'scenario'); } catch (err) { console.error('scenario pause failed', err); }
    }
    return;
  }
  if (!ev.action) return;   // marker
  try {
    const action: Action = ActionSchema.parse(resolveRefs(getState(), ev.action, r.date));
    const { state, result } = dispatch(action, ev.actor);
    afterSubmit(state, action, result);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    r.errors.push({ at, label: ev.label, error });
    console.error(`scenario event at ${ev.at} failed: ${ev.label}: ${error}`);
  }
}

/** Fire every playable event whose time has come, in order. Re-entrant calls are ignored. */
function fireDue(): void {
  const r = rt();
  if (r.firing || !active(r)) return;
  r.firing = true;
  try {
    for (;;) {
      const next = nextPlayable(r);
      if (!next || toMs(next.at) > toMs(getState().clock.now)) break;
      r.cursor = next.index + 1;
      fire(r, next.ev, next.at);
    }
  } finally {
    r.firing = false;
  }
}

/** Load the scenario named in state (after sim.reset), or stop when there is none. */
function load(state: AppState): void {
  const r = rt();
  const name = state.scenario?.name;
  const scenario = name ? getScenario(name) : undefined;
  r.scenario = scenario;
  r.mode = state.scenario?.mode ?? 'autoplay';
  r.date = localDate(state.clock.now);
  r.errors = [];
  r.fired = [];
  r.cursor = 0;
  // Events before the reset time can never fire: skip them.
  if (scenario) {
    const now = toMs(state.clock.now);
    while (r.cursor < scenario.events.length && toMs(eventTime(r, scenario.events[r.cursor])) < now) r.cursor++;
  }
}

function onDispatch(state: AppState, action: Action): void {
  if (action.type === 'sim.reset') load(state);
  fireDue();
}

/**
 * Start (or re-attach) the runner. Idempotent; called by the API routes and tests.
 * Re-subscribing every call keeps it attached after a hot reload or a store reset.
 */
export function ensureScenarioRunner(): void {
  const r = rt();
  r.unsubscribe?.();
  r.unsubscribe = subscribe(onDispatch);
  setNextEventProvider(nextScenarioEventTime);
  if (!active(r)) {
    const s = getState();
    if (s.scenario) { load(s); fireDue(); } else r.scenario = undefined;
  }
  // The 6:30 AM day brief (src/server/day-brief.ts) and the 7:05 PM AI weekly summary
  // (src/server/weekly-summary.ts) ride on this bootstrap, which every API route calls; they
  // are time-based, so they also run without a scenario.
  ensureDayBrief();
  ensureWeeklySummary();
}

/** For tests and the hub: what the runner is doing. */
export function scenarioStatus(): {
  name?: string; mode: ScenarioMode; next?: { at: ISO; label: string; staff: boolean };
  fired: { at: ISO; label: string }[]; errors: ScenarioError[];
} {
  const r = rt();
  const next = active(r) ? nextPlayable(r) : undefined;
  return {
    name: active(r) ? r.scenario!.name : undefined, mode: r.mode,
    ...(next ? { next: { at: next.at, label: next.ev.label, staff: next.ev.staff } } : {}),
    fired: [...r.fired], errors: [...r.errors],
  };
}

/** Tests only: forget the runner (and its subscription). */
export function resetScenarioRunnerForTests(): void {
  g.__scanreadyScenario?.unsubscribe?.();
  delete g.__scanreadyScenario;
  setNextEventProvider(undefined);
  resetDayBriefForTests();
  resetWeeklySummaryForTests();
}
