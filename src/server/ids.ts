/**
 * Deterministic IDs, derived from state (docs/DECISIONS.md: actions carry no new
 * IDs, so scenario replays and the AI cache stay stable).
 */
import { localDate, localHHmm } from '@/lib/format';
import type { ISO } from '@/lib/types';

/**
 * Next `<prefix>-NNNN` after the highest numeric suffix already used.
 * nextSeqId(['c-0001', 'c-0004'], 'c') → 'c-0005'.
 */
export function nextSeqId(ids: Iterable<string | undefined>, prefix: string, width = 4): string {
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  for (const id of ids) {
    const m = id ? re.exec(id) : null;
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(width, '0')}`;
}

/** Slot ID in the seed's format: '<scannerId>-<MMDD>-<HHmm>' (local time). */
export function slotIdFor(scannerId: string, start: ISO): string {
  const date = localDate(start);
  return `${scannerId}-${date.slice(5).replace('-', '')}-${localHHmm(start).replace(':', '')}`;
}

/** `base` if unused, else `base-b`, `base-c` … */
export function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 1; i < 26; i++) {
    const id = `${base}-${String.fromCharCode(97 + i)}`;
    if (!taken.has(id)) return id;
  }
  return `${base}-${taken.size}`;
}
