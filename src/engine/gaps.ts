/**
 * Gap finding (CLAUDE.md §7.2 steps 1–2). Pure: state and `now` in, gaps out.
 *
 * Relative imports with `.ts` and `import type` only, so scripts/gen-seed.ts can load
 * the engine with plain Node (type stripping).
 */
import { toMs } from '../lib/format.ts';
import { dateOf as localDate, isoAt as toZonedISO } from './time.ts';
import { BUSY_SLOT_STATUSES } from '../lib/types.ts';
import type { AppState, ISO, NapKind, Scanner, ScannerProfile, Slot } from '../lib/types.ts';

export interface Gap {
  scannerId: string;
  /** max(now, end of the current or previous busy interval). */
  start: ISO;
  /** Start of the next busy slot. */
  end: ISO;
  /**
   * 'overnight' when the next busy slot starts on a later local date than the gap's
   * natural start (so an unanswered tuck-in stays 'overnight' after local midnight).
   */
  kind: NapKind;
  /**
   * When the gap really opened: the end of the latest slot on this scanner that ended at or
   * before `start` (any status but moved, cancelled or no-show, so completed exams count),
   * else `start`. Unlike `start` it does not move with `now`. Used for the overnight kind,
   * the deep-nap budget date and the fleet-rule tie-break.
   */
  naturalStart: ISO;
  prevSlotId?: string;
  nextSlotId: string;
  /** openedAt of a released or open GapDecision overlapping this gap (for `conf_new_gap`). */
  openedAt?: ISO;
}

const BUSY = new Set<string>(BUSY_SLOT_STATUSES);
const FREED = new Set<string>(['moved', 'cancelled', 'no_show']);

/**
 * §7.2 step 1: a slot is busy while scheduled, arrived or in progress. QA and service
 * slots hold the scanner unless cancelled or moved. A slot with an open blocker is
 * still busy: never plan a nap on a "maybe".
 */
export function isBusySlot(slot: Slot): boolean {
  if (BUSY.has(slot.status)) return true;
  return (slot.kind === 'qa' || slot.kind === 'service') && slot.status !== 'cancelled' && slot.status !== 'moved';
}

/** Busy slots of one scanner, sorted by start (then end). */
export function busySlotsFor(slots: Slot[], scannerId: string): Slot[] {
  return slots
    .filter((s) => s.scannerId === scannerId && isBusySlot(s))
    .sort((a, b) => toMs(a.start) - toMs(b.start) || toMs(a.end) - toMs(b.end));
}

/** Does the scanner meet an exam's needs ('1.5T' | '3T' | 'wide-bore', other tags by name)? */
export function scannerMeetsNeeds(scanner: Scanner | ScannerProfile, needs: readonly string[] = []): boolean {
  return needs.every((need) => {
    if (need === '1.5T') return scanner.fieldT === 1.5;
    if (need === '3T') return scanner.fieldT === 3;
    return scanner.tags.includes(need);
  });
}

/** True if [aFrom, aTo) and [bFrom, bTo) share some time (epoch ms). */
export function overlapsMs(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  return aFrom < bTo && bFrom < aTo;
}

/** Overlapping or adjacent busy slots merged into blocks. */
interface Block { start: number; end: number; firstId: string; lastId: string }

function mergeBusy(slots: Slot[]): Block[] {
  const blocks: Block[] = [];
  for (const s of slots) {
    const start = toMs(s.start);
    const end = toMs(s.end);
    const last = blocks[blocks.length - 1];
    if (last && start <= last.end) {
      if (end >= last.end) { last.end = end; last.lastId = s.id; }
    } else {
      blocks.push({ start, end, firstId: s.id, lastId: s.id });
    }
  }
  return blocks;
}

/**
 * All gaps on one scanner from `now` up to and including the gap that ends at the first
 * busy slot on a later local date than now (the overnight gap, §7.2 step 2).
 *
 * An `in_progress` slot past its scheduled end is still scanning: the gap that would
 * start now is left out until the slot is completed.
 */
export function findGaps(state: AppState, scannerId: string, now: ISO): Gap[] {
  const nowMs = toMs(now);
  const today = localDate(now);
  const blocks = mergeBusy(busySlotsFor(state.slots, scannerId));
  const ends = state.slots
    .filter((s) => s.scannerId === scannerId && !FREED.has(s.status))
    .map((s) => toMs(s.end));
  const overrunning = state.slots.some(
    (s) => s.scannerId === scannerId && s.status === 'in_progress' && toMs(s.end) <= nowMs,
  );

  const gaps: Gap[] = [];
  let cursor = nowMs;
  let prevSlotId: string | undefined;

  for (const b of blocks) {
    if (b.end <= nowMs) { prevSlotId = b.lastId; continue; }          // in the past
    if (b.start <= nowMs) {                                            // covers now
      cursor = Math.max(cursor, b.end);
      prevSlotId = b.lastId;
      continue;
    }
    const nextDate = localDate(toZonedISO(b.start));
    const skipOverrun = overrunning && cursor === nowMs;
    if (b.start > cursor && !skipOverrun) {
      const start = toZonedISO(cursor);
      const end = toZonedISO(b.start);
      const naturalMs = ends.reduce((m, e) => (e <= cursor && e > m ? e : m), -Infinity);
      const naturalStart = Number.isFinite(naturalMs) ? toZonedISO(naturalMs) : start;
      const gap: Gap = {
        scannerId, start, end,
        kind: nextDate > localDate(naturalStart) ? 'overnight' : 'gap',
        naturalStart,
        nextSlotId: b.firstId,
      };
      if (prevSlotId) gap.prevSlotId = prevSlotId;
      const openedAt = gapOpenedAt(state, scannerId, cursor, b.start);
      if (openedAt) gap.openedAt = openedAt;
      gaps.push(gap);
    }
    cursor = Math.max(cursor, b.end);
    prevSlotId = b.lastId;
    if (nextDate > today) break;
  }
  return gaps;
}

/** openedAt of an open or released GapDecision on this scanner that overlaps the gap. */
function gapOpenedAt(state: AppState, scannerId: string, fromMs: number, toMsExcl: number): ISO | undefined {
  const d = state.gapDecisions.find(
    (g) => g.scannerId === scannerId && (g.status === 'open' || g.status === 'released_to_nap') && g.openedAt
      && overlapsMs(toMs(g.start), toMs(g.end), fromMs, toMsExcl),
  );
  return d?.openedAt;
}
