/**
 * The end-of-day AI weekly summary (CLAUDE.md §8.5, §10, L7). Server only.
 *
 * Trigger: a store listener, like the day brief (src/server/day-brief.ts). After any dispatch,
 * once the sim is at or past 7:05 PM local (WEEKLY_SUMMARY_AT, the scripted day's last beat,
 * "End of day: results on /impact") and no AI summary was requested for that local day, it
 * takes the summary input from the live state (`summaryInput`, the same numbers /impact's
 * template prints) and starts the LLM summary (src/ai/summary.ts) in the background, once per
 * sim day. A fixed sim time, not "when /impact opens", so the scripted day's input is the same
 * on every run and `npm run bake-ai` can bake it (data/ai-cache.json).
 *
 * Only an AI result is stored: when one returns (source 'cache' or 'llm') it is dispatched with
 * the server-only action `ai.summary`. Nothing is stored for the template: /impact computes it
 * live on every poll (src/app/impact/impact-model.ts), and also falls back to it when the stored
 * AI text no longer matches the numbers on screen (a later nap, an edited price on /about).
 * With AI_PROVIDER=mock and no cache entry nothing happens at all.
 *
 * `sim.reset` forgets the request (the seed has no summary), and a result still on its way
 * from before the reset is dropped. Never throws; failures are logged (rule 11).
 * Attached by ensureScenarioRunner() (src/server/scenario.ts), like the day brief.
 */
import { WeeklySummarySchema } from '@/lib/actions';
import { resolveAssumptions } from '@/lib/config';
import { localDate, localHHmm } from '@/lib/format';
import type { AppState, ISO, WeeklySummary } from '@/lib/types';
import { impactSnapshot } from '@/engine/metrics';
import { aiSummary, summaryCacheKey } from '@/ai/summary';
import { summaryInput, type SummaryInput } from '@/ai/summary-template';
import { noteAiRequest } from './ai-requests';
import { dispatch, getState, subscribe } from './store';

/** Local sim time of the end-of-day summary, 'HH:mm': the scripted day's /impact beat (§11). */
export const WEEKLY_SUMMARY_AT = '19:05';

/** The background AI summary: src/ai/summary.ts `aiSummary`, or a stand-in set by tests. */
export type SummaryAi = (input: SummaryInput, at: ISO) => Promise<WeeklySummary | null>;

interface SummaryRuntime {
  unsubscribe?: () => void;
  /** Local day whose summary was already requested. */
  requestedDay?: string;
  /** Bumped by every sim.reset, so a summary started before a reset is never stored after it. */
  generation: number;
  /** Tests only: replaces aiSummary. */
  ai?: SummaryAi;
}

const g = globalThis as unknown as { __scanreadyWeeklySummary?: SummaryRuntime };

function rt(): SummaryRuntime {
  if (!g.__scanreadyWeeklySummary) g.__scanreadyWeeklySummary = { generation: 0 };
  return g.__scanreadyWeeklySummary;
}

/**
 * Is a summary request due? The sim is at or past 7:05 PM on its local day, none was requested
 * for that day, and no AI summary from that day is stored. Pure.
 */
export function summaryDue(state: AppState, requestedDay?: string): boolean {
  const now = state.clock.now;
  if (localHHmm(now) < WEEKLY_SUMMARY_AT) return false;
  const day = localDate(now);
  if (requestedDay === day) return false;
  const s = state.weeklySummary;
  return !(s && s.source !== 'fallback' && localDate(s.at) === day);
}

/** The summary input for the live state: the numbers /impact's template prints. Pure. */
export function weeklySummaryInput(state: AppState): SummaryInput {
  const a = resolveAssumptions(state.assumptions);
  return summaryInput(impactSnapshot(state, a), a);
}

/**
 * Start the LLM summary for the live state. When it returns an AI result (and no sim.reset
 * came in between) it is stored with `ai.summary`. Never throws. Returns the promise for tests.
 */
export function startAiSummary(): Promise<void> {
  try {
    const r = rt();
    const state = getState();
    const generation = r.generation;
    const at = state.clock.now;
    const input = weeklySummaryInput(state);
    noteAiRequest({ job: 'summary', at, input, key: summaryCacheKey(input) });
    const run: SummaryAi = r.ai ?? ((i, t) => aiSummary(i, t));
    return run(input, at).then((summary) => {
      if (!summary || rt().generation !== generation) return;
      const parsed = WeeklySummarySchema.safeParse(summary);
      if (!parsed.success || parsed.data.source === 'fallback') {
        console.warn('[ai:summary] result is not an AI summary; /impact keeps the template');
        return;
      }
      dispatch({ type: 'ai.summary', summary: parsed.data }, 'ai');
    }).catch((err) => {
      console.warn('[ai:summary] result not stored; /impact keeps the template', err instanceof Error ? err.message : err);
    });
  } catch (err) {
    console.warn('[ai:summary] could not start; /impact keeps the template', err instanceof Error ? err.message : err);
    return Promise.resolve();
  }
}

/** Reads the live state, not the listener's argument (another listener may have dispatched since). */
function onDispatch(action: { type: string }): void {
  const r = rt();
  if (action.type === 'sim.reset') { r.requestedDay = undefined; r.generation += 1; }
  const state = getState();
  if (!summaryDue(state, r.requestedDay)) return;
  r.requestedDay = localDate(state.clock.now);
  void startAiSummary();
}

/**
 * Attach the end-of-day summary to the store, and catch up at once if the sim is already past
 * 7:05 PM (e.g. after a hot reload). Idempotent, like ensureDayBrief.
 */
export function ensureWeeklySummary(): void {
  const r = rt();
  r.unsubscribe?.();
  r.unsubscribe = subscribe((_state, action) => onDispatch(action));
  onDispatch({ type: 'attach' });
}

/** Tests only: replace the background AI summary (undefined restores src/ai/summary.ts). */
export function setSummaryAiForTests(ai?: SummaryAi): void {
  rt().ai = ai;
}

/** Tests only: detach the listener and forget the request (and any stand-in AI). */
export function resetWeeklySummaryForTests(): void {
  g.__scanreadyWeeklySummary?.unsubscribe?.();
  delete g.__scanreadyWeeklySummary;
}
