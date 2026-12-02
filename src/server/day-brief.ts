/**
 * The 6:30 AM day brief (CLAUDE.md §10, §11). Server only.
 *
 * A store listener: after any dispatch, if the sim is at or past 6:30 AM local and no
 * brief from that local day is stored, it builds one and stores it with the server-only
 * action `ai.brief` through store.dispatch (rule 10). It never dispatches from inside a
 * reducer: the store calls listeners after the action is applied.
 *
 * Template first, AI second (§10 "fallback first and swap"): `produceBrief` stores workstream
 * D's template at once, then starts the LLM brief (src/ai/brief.ts) in the background. When
 * that returns (from data/ai-cache.json or the in-memory cache, or from the model when
 * AI_PROVIDER=anthropic), a second `ai.brief` replaces the template (source 'cache' or 'llm'),
 * followed by any `nap.veto` for naps that are still planned or offered at that moment. With
 * AI_PROVIDER=mock and no cache entry nothing more happens: the template stands.
 *
 * The check is level-based (where `now` is, not what it crossed), like the sim reducers:
 * - clock loop: fires on the 6:30 tick (ticks stop on every whole sim minute);
 * - scenario: the 6:30 "Day brief" event in a-day-at-lakeside.json is a label-only marker,
 *   so the clock and `sim.jump` stop at 6:30 and the brief lands right there;
 * - `sim.jump` past 6:30 without a scenario: the store applies the whole jump first, so the
 *   brief is built from the state where the jump lands and is stamped with that time;
 * - `sim.reset`: the seed has no brief, so the hub is empty until 6:30 comes again. An AI
 *   brief still on its way from before the reset is dropped;
 * - a new sim day gets a new brief at its own 6:30. Before 6:30 nothing happens.
 *
 * Attached by ensureScenarioRunner() (src/server/scenario.ts), which every API route
 * calls, so it runs with or without a scenario and survives a dev hot reload.
 */
import { DayBriefSchema } from '@/lib/actions';
import { localDate, localHHmm } from '@/lib/format';
import type { AppState, DayBrief, ISO } from '@/lib/types';
import { aiBrief, briefCacheKey, briefInput, type AiBriefResult, type BriefInput } from '@/ai/brief';
import { templateBrief } from '@/ai/brief-template';
import { noteAiRequest } from './ai-requests';
import { dispatch, getState, subscribe } from './store';

/** Local sim time of the day brief (§10, §11), 'HH:mm'. */
export const DAY_BRIEF_AT = '06:30';

/** The background AI brief: src/ai/brief.ts `aiBrief`, or a stand-in set by tests. */
export type BriefAi = (input: BriefInput, at: ISO) => Promise<AiBriefResult | null>;

interface BriefRuntime {
  unsubscribe?: () => void;
  /** Local day whose brief could not be built; not retried until the next sim.reset. */
  failedDay?: string;
  /** Bumped by every sim.reset, so an AI brief started before a reset is never applied after it. */
  generation: number;
  /** Tests only: replaces aiBrief. */
  ai?: BriefAi;
}

const g = globalThis as unknown as { __scanreadyDayBrief?: BriefRuntime };

function rt(): BriefRuntime {
  if (!g.__scanreadyDayBrief) g.__scanreadyDayBrief = { generation: 0 };
  return g.__scanreadyDayBrief;
}

/** Is a brief due? The sim is at or past 6:30 on its local day and no brief from that day is stored. Pure. */
export function briefDue(state: AppState): boolean {
  const now = state.clock.now;
  if (localHHmm(now) < DAY_BRIEF_AT) return false;
  return !state.brief || localDate(state.brief.at) !== localDate(now);
}

/**
 * THE ONE SEAM for the day brief's text. Stores workstream D's template
 * (`templateBrief` in src/ai/brief-template.ts, `source: 'fallback'`) at once, then starts the
 * LLM brief in the background (`startAiBrief`); it never waits for a model (§10). Throws only
 * if the template itself cannot be stored (the listener then gives up for the day).
 */
export function produceBrief(state: AppState): DayBrief {
  const brief = DayBriefSchema.parse(templateBrief(state));
  dispatch({ type: 'ai.brief', brief }, 'ai');
  void startAiBrief();
  return brief;
}

/**
 * Start the LLM brief for the template stored right now (src/ai/brief.ts: cache first, then
 * the model when AI_PROVIDER=anthropic; grounded and fenced). The input is built from the live
 * state after the template was stored, which is the state the bake records too. When the
 * result arrives it is applied only if that template is still the stored brief and no
 * sim.reset came in between: a second `ai.brief` (source 'cache' or 'llm'), then a `nap.veto`
 * for each veto whose nap is still planned or offered. Never throws; failures are logged and
 * the template stands (rule 11). Returns the promise for tests; callers fire and forget.
 */
export function startAiBrief(): Promise<void> {
  try {
    const r = rt();
    const state = getState();
    const template = state.brief;
    if (!template || template.source !== 'fallback') return Promise.resolve();
    const generation = r.generation;
    const input = briefInput(state);
    noteAiRequest({ job: 'brief', at: template.at, input, key: briefCacheKey(input) });
    const run: BriefAi = r.ai ?? ((i, at) => aiBrief(i, at));
    return run(input, template.at)
      .then((result) => { if (result) applyAiBrief(result, template, generation); })
      .catch((err) => { console.warn('[ai:brief] result not applied; the template stands', err instanceof Error ? err.message : err); });
  } catch (err) {
    console.warn('[ai:brief] could not start; the template stands', err instanceof Error ? err.message : err);
    return Promise.resolve();
  }
}

/** Store the AI brief in place of `template`, then its vetoes, if the template is still current. */
function applyAiBrief(result: AiBriefResult, template: DayBrief, generation: number): void {
  const current = getState().brief;
  if (rt().generation !== generation || !current || current.source !== 'fallback' || current.at !== template.at) return;
  const brief = DayBriefSchema.safeParse(result.brief);
  if (!brief.success) {
    console.warn('[ai:brief] result is not a valid brief; the template stands');
    return;
  }
  dispatch({ type: 'ai.brief', brief: brief.data }, 'ai');
  for (const v of result.vetoes) {
    const nap = getState().naps.find((n) => n.id === v.napId);
    if (!nap || (nap.status !== 'planned' && nap.status !== 'offered')) continue;
    try {
      dispatch({ type: 'nap.veto', napId: v.napId, mode: v.mode, reason: v.reason }, 'ai');
    } catch (err) {
      console.warn(`[ai:brief] veto of ${v.napId} not applied`, err instanceof Error ? err.message : err);
    }
  }
}

/**
 * Reads the live state, not the listener's argument: another listener (the scenario runner)
 * may already have dispatched after this action, and a stale state would brief twice.
 */
function onDispatch(action: { type: string }): void {
  const r = rt();
  if (action.type === 'sim.reset') { r.failedDay = undefined; r.generation += 1; }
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

/** Tests only: replace the background AI brief (undefined restores src/ai/brief.ts). */
export function setBriefAiForTests(ai?: BriefAi): void {
  rt().ai = ai;
}

/** Tests only: detach the listener and forget any failure (and any stand-in AI). */
export function resetDayBriefForTests(): void {
  g.__scanreadyDayBrief?.unsubscribe?.();
  delete g.__scanreadyDayBrief;
}
