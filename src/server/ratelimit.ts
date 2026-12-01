/**
 * In-memory token bucket per client key, for the public POST actions (rule 15).
 * Uses real time passed in by the caller (clock.wallClockMs()), never sim time:
 * a paused or 300× sim must not change how fast a phone may submit.
 */
export interface RateLimitOptions { capacity: number; refillPerMin: number }

/** 20 actions per minute per client IP, bursts up to 20. */
export const PUBLIC_RATE_LIMIT: RateLimitOptions = { capacity: 20, refillPerMin: 20 };

/**
 * 120 public actions per minute in total, whatever the client key. Without a trusted
 * proxy the client sets X-Forwarded-For itself, so the per-IP bucket alone can be
 * bypassed by rotating the header; this bucket caps the whole public surface.
 */
export const PUBLIC_GLOBAL_RATE_LIMIT: RateLimitOptions = { capacity: 120, refillPerMin: 120 };

/** Bucket key for the global limit. Client keys are prefixed, so no header value can collide with it. */
export const GLOBAL_RATE_KEY = 'global';

interface Bucket { tokens: number; atMs: number }

const MAX_KEYS = 5_000;
const g = globalThis as unknown as { __scanreadyBuckets?: Map<string, Bucket> };

function buckets(): Map<string, Bucket> {
  if (!g.__scanreadyBuckets) g.__scanreadyBuckets = new Map();
  return g.__scanreadyBuckets;
}

/** Take one token for `key`. Returns whether the request may proceed, and when to retry if not. */
export function takeToken(
  key: string, nowMs: number, opts: RateLimitOptions = PUBLIC_RATE_LIMIT,
): { ok: boolean; retryAfterSec: number } {
  const map = buckets();
  const perMs = opts.refillPerMin / 60_000;
  const prev = map.get(key);
  const tokens = prev ? Math.min(opts.capacity, prev.tokens + (nowMs - prev.atMs) * perMs) : opts.capacity;
  if (!prev && map.size >= MAX_KEYS) map.clear();   // crude bound on memory
  if (tokens < 1) {
    map.set(key, { tokens, atMs: nowMs });
    return { ok: false, retryAfterSec: Math.ceil((1 - tokens) / perMs / 1000) };
  }
  map.set(key, { tokens: tokens - 1, atMs: nowMs });
  return { ok: true, retryAfterSec: 0 };
}

/** Client key from proxy headers ('client:<ip>'); 'client:local' when there are none (dev on one machine). */
export function clientKey(headers: Headers): string {
  const fwd = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return `client:${fwd || headers.get('x-real-ip')?.trim() || 'local'}`;
}

/** Tests only. */
export function resetRateLimitsForTests(): void {
  g.__scanreadyBuckets?.clear();
}
