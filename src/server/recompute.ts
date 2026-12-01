/**
 * Derived state, refreshed after every action and tick (CLAUDE.md §7.2: "on
 * every tick and after every action"). Pure: (state, now) → state.
 *
 * Order matters:
 *   1. Fill-or-nap decisions (L4, §9): fresh gap bounds and backfill candidates
 *      for open decisions, and auto-release after FILL_DECISION_TIMEOUT_MIN.
 *      This runs first because an open decision blocks naps on that gap
 *      (fill beats nap: refusal `gap_decision_open`).
 *   2. PowerNap (§7.2–§7.3): plan, offers, lifecycle of accepted naps, realized
 *      kWh, scanner power states and the "Why not?" refusals.
 */
import { backfillCandidates, freedGapFor } from '@/engine/backfill';
import { advanceNaps } from '@/engine/powernap';
import { resolveAssumptions, type Assumptions } from '@/lib/config';
import { minutesBetween } from '@/lib/format';
import type { AppState, GapDecision, ISO } from '@/lib/types';

/** Refresh one open decision at `now`, or release it to PowerNap. */
function refreshDecision(state: AppState, g: GapDecision, now: ISO, a: Assumptions): GapDecision {
  if (g.status !== 'open') return g;
  // An unanswered decision releases its time to PowerNap (§7.1 FILL_DECISION_TIMEOUT_MIN).
  if (g.openedAt && minutesBetween(g.openedAt, now) >= a.FILL_DECISION_TIMEOUT_MIN) {
    return { ...g, status: 'released_to_nap', decidedBy: 'auto' };
  }
  const freed = state.slots.find((s) => s.id === g.freedSlotId);
  const bounds = freed ? freedGapFor(state, freed, now) : { start: g.start, end: g.end };
  // Nothing of the gap is left: nothing to fill, nothing to nap.
  if (!bounds) return { ...g, candidates: [], status: 'released_to_nap', decidedBy: 'auto' };
  const candidates = backfillCandidates(state, { scannerId: g.scannerId, ...bounds }, now, a);
  return { ...g, start: bounds.start, end: bounds.end, candidates };
}

export function recompute(state: AppState, now: ISO): AppState {
  const a = resolveAssumptions(state.assumptions);
  const gapDecisions = state.gapDecisions.some((g) => g.status === 'open')
    ? state.gapDecisions.map((g) => refreshDecision(state, g, now, a))
    : state.gapDecisions;
  const withDecisions: AppState = { ...state, gapDecisions };
  const { naps, scanners, refusals } = advanceNaps(withDecisions, now, a);
  return { ...withDecisions, naps, scanners, refusals };
}
