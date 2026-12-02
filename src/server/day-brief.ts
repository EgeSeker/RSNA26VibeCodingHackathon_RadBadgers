/**
 * The 6:30 AM day brief (CLAUDE.md §10, §11). Server only.
 *
 * A store listener: after any dispatch, if the sim is at or past 6:30 AM local and no
 * brief from that local day is stored, it builds one and stores it with the server-only
 * action `ai.brief` through store.dispatch (rule 10). It never dispatches from inside a
 * reducer: the store calls listeners after the action is applied.
 *
 * The check is level-based (where `now` is, not what it crossed), like the sim reducers:
 * - clock loop: fires on the 6:30 tick (ticks stop on every whole sim minute);
 * - scenario: the 6:30 "Day brief" event in a-day-at-lakeside.json is a label-only marker,
 *   so the clock and `sim.jump` stop at 6:30 and the brief lands right there;
 * - `sim.jump` past 6:30 without a scenario: the store applies the whole jump first, so the
 *   brief is built from the state where the jump lands and is stamped with that time;
 * - `sim.reset`: the seed has no brief, so the hub is empty until 6:30 comes again;
 * - a new sim day gets a new brief at its own 6:30. Before 6:30 nothing happens.
 *
 * Attached by ensureScenarioRunner() (src/server/scenario.ts), which every API route
 * calls, so it runs with or without a scenario and survives a dev hot reload.
 */
import { DayBriefSchema } from '@/lib/actions';
import { localDate, localHHmm } from '@/lib/format';
import type { AppState, DayBrief } from '@/lib/types';
import { templateBrief } from '@/ai/brief-template';
import { dispatch, getState, subscribe } from './store';

/** Local sim time of the day brief (§10, §11), 'HH:mm'. */
export const DAY_BRIEF_AT = '06:30';

interface BriefRuntime {
  unsubscribe?: () => void;
  /** Local day whose brief could not be built; not retried until the next sim.reset. */
  failedDay?: string;
}

const g = globalThis as unknown as { __scanreadyDayBrief?: BriefRuntime };

function rt(): BriefRuntime {
  if (!g.__scanreadyDayBrief) g.__scanreadyDayBrief = {};
  return g.__scanreadyDayBrief;
}

/** Is a brief due? The sim is at or past 6:30 on its local day and no brief from that day is stored. Pure. */
export function briefDue(state: AppState): boolean {
  const now = state.clock.now;
  if (localHHmm(now) < DAY_BRIEF_AT) return false;
  return !state.brief || localDate(state.brief.at) !== localDate(now);
}

/**
 * THE ONE SEAM for the day brief's text. Today it is workstream D's template
 * (`templateBrief` in src/ai/brief-template.ts, `source: 'fallback'`).
 *
 * For the LLM brief (src/ai/brief.ts, cached, number-grounded with src/ai/grounding.ts),
 * change only this function: keep storing the template first (fallback first, never wait
 * for a model, §10), then start the model call and, when it returns and passes grounding,
 * dispatch a second `ai.brief` with `source: 'llm' | 'cache'` (and any `nap.veto`), the same
 * way startAiTriage in src/server/triage.ts does for triage. It must never throw.
 */
export function produceBrief(state: AppState): DayBrief {
  const brief = DayBriefSchema.parse(templateBrief(state));
  dispatch({ type: 'ai.brief', brief }, 'ai');
  return brief;
}

/**
 * Reads the live state, not the listener's argument: another listener (the scenario runner)
 * may already have dispatched after this action, and a stale state would brief twice.
 */
function onDispatch(action: { type: string }): void {
  const r = rt();
  if (action.type === 'sim.reset') r.failedDay = undefined;
  const state = getState();
  if (!briefDue(state)) return;
  const day = localDate(state.clock.now);
  if (r.failedDay === day) return;
  try {
    produceBrief(state);
  } catch (err) {
    r.failedDay = day;
    console.error(`day brief for ${day} could not be stored; the hub shows none until the next reset`, err);
  }
}

/**
 * Attach the 6:30 brief to the store, and catch up at once if the sim is already past 6:30
 * with no brief (e.g. after a hot reload). Idempotent; re-subscribing on every call keeps it
 * attached after a hot reload or a store reset in tests.
 */
export function ensureDayBrief(): void {
  const r = rt();
  r.unsubscribe?.();
  r.unsubscribe = subscribe((_state, action) => onDispatch(action));
  onDispatch({ type: 'attach' });
}

/** Tests only: detach the listener and forget any failure. */
export function resetDayBriefForTests(): void {
  g.__scanreadyDayBrief?.unsubscribe?.();
  delete g.__scanreadyDayBrief;
}
