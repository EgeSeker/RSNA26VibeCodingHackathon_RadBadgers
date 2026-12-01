/**
 * Small pure rules shared across workstreams, so two people never implement
 * the same rule differently. Owned by workstream A. No clock reads: pass `now`.
 */
import { LATE_RESOLVE_GRACE_MIN, RESOLVE_BY_OFFSET_MIN } from './config.ts';
import { addMinutes, toMs } from './format.ts';
import type { ConcernSeverity, ISO } from './types.ts';

/**
 * Resolve-by for a new concern (§8.3): slot start minus 120 / 60 / 15 min for
 * blocker / needs_action / info. If that time has already passed at `now`,
 * use now + 15 min and mark it late.
 */
export function resolveByFor(slotStart: ISO, severity: ConcernSeverity, now: ISO): { resolveBy: ISO; late: boolean } {
  const due = addMinutes(slotStart, -RESOLVE_BY_OFFSET_MIN[severity]);
  if (toMs(due) > toMs(now)) return { resolveBy: due, late: false };
  return { resolveBy: addMinutes(now, LATE_RESOLVE_GRACE_MIN), late: true };
}
