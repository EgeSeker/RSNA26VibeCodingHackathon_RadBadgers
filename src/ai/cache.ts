/**
 * AI result cache (CLAUDE.md §10): keyed by a hash of (job, input). Server only.
 *
 * Starts from `data/ai-cache.json` when that file exists (baked results for the
 * scripted scenario, so the demo is instant and identical on every run, even with
 * AI_PROVIDER=mock and no network). Live results are added in memory for the life
 * of the server process. Shape of the file: `{ "<key>": <result>, ... }`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = join(process.cwd(), 'data', 'ai-cache.json');

/** Stable JSON: object keys sorted, so the same input always hashes the same. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export function cacheKey(job: string, input: unknown): string {
  return `${job}:${createHash('sha256').update(stableJson(input)).digest('hex').slice(0, 32)}`;
}

let memory: Map<string, unknown> | undefined;
function store(): Map<string, unknown> {
  if (memory) return memory;
  memory = new Map();
  try {
    if (existsSync(FILE)) {
      const baked = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, unknown>;
      for (const [k, v] of Object.entries(baked)) memory.set(k, v);
    }
  } catch (err) {
    console.warn('[ai:cache] could not read data/ai-cache.json; starting empty', err instanceof Error ? err.message : err);
  }
  return memory;
}

export function cacheGet(key: string): unknown {
  return store().get(key);
}

export function cacheSet(key: string, value: unknown): void {
  store().set(key, value);
}

/** Everything cached so far, for a bake script to write to data/ai-cache.json. */
export function cacheEntries(): Record<string, unknown> {
  return Object.fromEntries(store());
}

/** Tests only. */
export function resetCacheForTests(entries: Record<string, unknown> = {}): void {
  memory = new Map(Object.entries(entries));
}
