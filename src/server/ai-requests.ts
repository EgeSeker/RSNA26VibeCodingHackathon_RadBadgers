/**
 * A record of the background AI text requests the server makes (the 6:30 AM day brief, the
 * 7:05 PM weekly summary), for `npm run bake-ai` and tests. Server only.
 *
 * The bake needs the exact input the running app builds, because the AI cache is keyed by a
 * hash of it (src/ai/cache.ts). Rather than rebuilding that input itself, the bake subscribes
 * here while it replays a scenario and records what the server's own hooks asked for, the way
 * it records triage inputs through the post-submit hook.
 *
 * Observers are called synchronously and must not throw; a throwing observer is logged and
 * ignored, so a request is never lost to one.
 */
import type { ISO } from '@/lib/types';

export interface AiTextRequest {
  job: 'brief' | 'summary';
  /** Sim time the input was taken (and the time the result is stamped with). */
  at: ISO;
  input: unknown;
  /** cacheKey(job, input): the key the app looks up. */
  key: string;
}

type Observer = (r: AiTextRequest) => void;

const g = globalThis as unknown as { __scanreadyAiRequestObservers?: Set<Observer> };
const observers = (): Set<Observer> => (g.__scanreadyAiRequestObservers ??= new Set());

/** Called by the server hooks just before they start an AI text call. */
export function noteAiRequest(r: AiTextRequest): void {
  for (const o of observers()) {
    try { o(r); } catch (err) { console.error('AI request observer failed', err); }
  }
}

/** Watch AI text requests. Returns an unsubscribe function. */
export function observeAiRequests(fn: Observer): () => void {
  observers().add(fn);
  return () => { observers().delete(fn); };
}
