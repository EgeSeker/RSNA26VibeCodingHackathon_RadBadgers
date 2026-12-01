/**
 * Memoized time-zone helpers for the engine. The engine runs after every action and
 * every sim minute, and Intl time-zone formatting was ~90% of its cost. Results depend
 * only on the input (fixed DEMO_TZ), so caching keeps the engine pure and deterministic.
 */
import { atLocal, localDate, localHHmm, toZonedISO } from '../lib/format.ts';
import type { ISO } from '../lib/types.ts';

const MAX_ENTRIES = 50_000;

function memo<K, V>(fn: (k: K) => V): (k: K) => V {
  const cache = new Map<K, V>();
  return (k: K) => {
    let v = cache.get(k);
    if (v === undefined) {
      if (cache.size >= MAX_ENTRIES) cache.clear();
      v = fn(k);
      cache.set(k, v);
    }
    return v;
  };
}

/** Epoch ms → ISO in DEMO_TZ. */
export const isoAt: (ms: number) => ISO = memo((ms: number) => toZonedISO(ms));
/** Local date 'YYYY-MM-DD' of an ISO time. */
export const dateOf: (iso: ISO) => string = memo((iso: ISO) => localDate(iso));
/** Local wall time 'HH:mm' of an ISO time. */
export const hhmmOf: (iso: ISO) => string = memo((iso: ISO) => localHHmm(iso));
const atLocalMemo = memo((key: string) => atLocal(key.slice(0, 10), key.slice(11)));
/** Local wall time on a date → ISO (`hhmm` may be '24:00'). */
export const localAt = (date: string, hhmm: string): ISO => atLocalMemo(`${date} ${hhmm}`);
