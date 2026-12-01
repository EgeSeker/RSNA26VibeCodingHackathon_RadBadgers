/**
 * Schedule helpers the reducers share. Gap bounds and backfill starts come from
 * the engine (src/engine/backfill.ts), so the reducer and the fill-or-nap card
 * never compute them two ways.
 */
import { BACKFILL_GRID_MIN } from '@/lib/config';
import { toMs, toZonedISO } from '@/lib/format';
import { BUSY_SLOT_STATUSES, type AppState, type ISO, type Slot } from '@/lib/types';

export { freedGapFor } from '@/engine/backfill';
export { scannerMeetsNeeds } from '@/engine/gaps';

/**
 * Can this slot still be freed, extended or started? (scheduled, arrived, in progress).
 * Narrower than the engine's isBusySlot, which also keeps QA and service slots busy.
 */
export function isBusy(slot: Slot): boolean {
  return (BUSY_SLOT_STATUSES as readonly string[]).includes(slot.status);
}

/** First BACKFILL_GRID_MIN mark at or after `iso` (Chicago offsets are whole hours). */
export function ceilToGrid(iso: ISO, gridMin = BACKFILL_GRID_MIN): ISO {
  const step = gridMin * 60_000;
  return toZonedISO(Math.ceil(toMs(iso) / step) * step);
}

/** Busy slots on a scanner that overlap [from, to). */
export function busyOverlaps(state: AppState, scannerId: string, from: ISO, to: ISO): Slot[] {
  return state.slots.filter((s) => s.scannerId === scannerId && isBusy(s)
    && toMs(s.start) < toMs(to) && toMs(s.end) > toMs(from));
}
