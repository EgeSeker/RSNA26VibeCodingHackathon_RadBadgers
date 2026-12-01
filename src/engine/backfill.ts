/**
 * Backfill for freed slots (CLAUDE.md §9, L4): "fill it or nap it". Fill beats nap, always.
 * Pure: state, gap and `now` in, ranked candidates out.
 */
import { BACKFILL_GRID_MIN } from '../lib/config.ts';
import { toMs } from '../lib/format.ts';
import { dateOf as localDate, isoAt as toZonedISO } from './time.ts';
import type { Assumptions } from '../lib/config.ts';
import type { AppState, GapDecision, ISO, Slot } from '../lib/types.ts';
import { busySlotsFor, scannerMeetsNeeds } from './gaps.ts';

const MIN = 60_000;

/**
 * First BACKFILL_GRID_MIN mark at or after `ms`. Grid marks on the epoch equal marks on the
 * local clock for every whole-hour or 15-minute UTC offset (America/Chicago included).
 */
function ceilToGrid(ms: number): number {
  const step = BACKFILL_GRID_MIN * MIN;
  return Math.ceil(ms / step) * step;
}

const PRIORITY_RANK = { urgent: 0, routine: 1 } as const;

/**
 * Standby patients who can take the gap (§9): same modality; needs met ('1.5T' / '3T' vs
 * fieldT, other needs vs tags); no open concerns; earliestArrival = now + noticeMin;
 * proposedStart = first grid mark at or after max(gap start, earliestArrival + PREP_LEAD_MIN);
 * the exam ends by gap end. Ranked urgent first, then longest waiting.
 */
export function backfillCandidates(
  state: AppState, gap: { scannerId: string; start: ISO; end: ISO }, now: ISO, a: Assumptions,
): GapDecision['candidates'] {
  const scanner = state.scanners.find((s) => s.id === gap.scannerId);
  if (!scanner) return [];
  const nowMs = toMs(now);
  const gapStartMs = toMs(gap.start);
  const gapEndMs = toMs(gap.end);

  const hasOpenConcern = (patientId: string) => state.concerns.some((c) => c.patientId === patientId && c.status !== 'resolved');

  return state.standby
    .filter((e) => e.modality === scanner.modality && scannerMeetsNeeds(scanner, e.needs) && !hasOpenConcern(e.patientId))
    .map((e) => {
      const arrivalMs = nowMs + e.noticeMin * MIN;
      const startMs = ceilToGrid(Math.max(gapStartMs, arrivalMs + a.PREP_LEAD_MIN * MIN));
      return { e, arrivalMs, startMs };
    })
    .filter(({ e, startMs }) => startMs + e.durationMin * MIN <= gapEndMs)
    .sort((x, y) => PRIORITY_RANK[x.e.priority] - PRIORITY_RANK[y.e.priority] || toMs(x.e.waitingSince) - toMs(y.e.waitingSince))
    .map(({ e, arrivalMs, startMs }) => ({
      patientId: e.patientId, examName: e.examName, durationMin: e.durationMin,
      earliestArrival: toZonedISO(arrivalMs), proposedStart: toZonedISO(startMs),
    }));
}

/**
 * Bounds of the gap left when `freedSlot` is taken off its scanner (L4):
 * start = max(now, end of the previous busy slot that day, or the freed slot's start if
 * there is none), end = start of the next busy slot that day (or the freed slot's end).
 * Undefined when nothing is left (the freed time is already past).
 */
export function freedGapFor(state: AppState, freedSlot: Slot, now: ISO): { start: ISO; end: ISO } | undefined {
  const day = localDate(freedSlot.start);
  const fs = toMs(freedSlot.start);
  const fe = toMs(freedSlot.end);
  const others = busySlotsFor(state.slots, freedSlot.scannerId)
    .filter((s) => s.id !== freedSlot.id && localDate(s.start) === day);

  let startMs = fs;
  const before = others.filter((s) => toMs(s.start) < fs);
  if (before.length) startMs = Math.max(...before.map((s) => toMs(s.end)));
  startMs = Math.max(startMs, toMs(now));

  const after = others.filter((s) => toMs(s.start) >= fs).map((s) => toMs(s.start));
  const endMs = after.length ? Math.min(...after) : fe;

  if (endMs <= startMs) return undefined;
  return { start: toZonedISO(startMs), end: toZonedISO(endMs) };
}
