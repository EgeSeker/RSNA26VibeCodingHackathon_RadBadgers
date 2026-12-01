/**
 * Slot readiness (CLAUDE.md §8.4, L5). Workstream B. Pure: no clock reads, no I/O.
 * Juhi's /day and the board consume these; keep names and signatures stable.
 *
 *   ready        no open concerns                         (check, green)
 *   attention    open concerns, no blocker                (alert, amber)
 *   blocked      an open blocker                          (stop, red)
 *   overdue      any open concern past its resolve-by     (red, pulsing)
 *   no_response  the patient never opened the link        (question mark, gray, never green)
 *
 * Precedence: overdue > blocked > attention > no_response > ready. A patient who
 * sent a concern has opened the link, so no_response only replaces `ready`.
 * Slots on `alwaysReady` scanners (ED) and `stat` slots never get no_response:
 * no link is sent for them (Patient.linkOpenedAt).
 */
import { toMs } from '../lib/format.ts';
import type { AppState, Concern, ISO, Patient, Readiness, Scanner, Slot } from '../lib/types.ts';

/** Concern statuses that still need staff work. */
export const OPEN_CONCERN_STATUSES = ['new', 'triaged', 'assigned', 'in_progress', 'escalated'] as const;

export function isOpenConcern(c: Pick<Concern, 'status'>): boolean {
  return c.status !== 'resolved';
}

/** Open and past its resolve-by at `now`. */
export function isOverdue(c: Pick<Concern, 'status' | 'resolveBy'>, now: ISO): boolean {
  return isOpenConcern(c) && toMs(c.resolveBy) <= toMs(now);
}

export interface SlotReadinessInput {
  slot: Pick<Slot, 'id' | 'kind' | 'priority' | 'patientId'>;
  /** Concerns of any slot; only this slot's are used. */
  concerns: readonly Pick<Concern, 'slotId' | 'status' | 'severity' | 'resolveBy'>[];
  patient?: Pick<Patient, 'linkOpenedAt'>;
  scanner?: Pick<Scanner, 'alwaysReady'>;
}

/** Readiness of one slot at `now` (§8.4). QA, service and patient-less slots are always `ready`. */
export function slotReadiness({ slot, concerns, patient, scanner }: SlotReadinessInput, now: ISO): Readiness {
  if (slot.kind !== 'exam' || !slot.patientId) return 'ready';
  const open = concerns.filter((c) => c.slotId === slot.id && isOpenConcern(c));
  if (open.some((c) => isOverdue(c, now))) return 'overdue';
  if (open.some((c) => c.severity === 'blocker')) return 'blocked';
  if (open.length) return 'attention';
  const noLinkSent = scanner?.alwaysReady || slot.priority === 'stat';
  if (!noLinkSent && !patient?.linkOpenedAt) return 'no_response';
  return 'ready';
}

/** Readiness for every slot in state, by slot id. */
export function readinessBySlot(
  state: Pick<AppState, 'slots' | 'concerns' | 'patients' | 'scanners'>, now: ISO,
): Record<string, Readiness> {
  const patients = new Map(state.patients.map((p) => [p.id, p]));
  const scanners = new Map(state.scanners.map((s) => [s.id, s]));
  const bySlot = new Map<string, Concern[]>();
  for (const c of state.concerns) {
    const list = bySlot.get(c.slotId);
    if (list) list.push(c); else bySlot.set(c.slotId, [c]);
  }
  const out: Record<string, Readiness> = {};
  for (const slot of state.slots) {
    out[slot.id] = slotReadiness({
      slot, concerns: bySlot.get(slot.id) ?? [],
      patient: slot.patientId ? patients.get(slot.patientId) : undefined,
      scanner: scanners.get(slot.scannerId),
    }, now);
  }
  return out;
}

/**
 * L5 hint for a blocked slot on /day: "becomes a 45-min gap if not cleared by 8:30 AM".
 * `clearBy` is the earliest resolve-by among the slot's open blockers. A prompt to
 * resolve early, never a nap plan. Undefined when the slot has no open blocker.
 */
export function blockedSlotHint(
  slot: Pick<Slot, 'id' | 'start' | 'end'>,
  concerns: readonly Pick<Concern, 'slotId' | 'status' | 'severity' | 'resolveBy'>[],
): { gapMin: number; clearBy: ISO } | undefined {
  const blockers = concerns.filter((c) => c.slotId === slot.id && isOpenConcern(c) && c.severity === 'blocker');
  if (!blockers.length) return undefined;
  const clearBy = blockers.map((c) => c.resolveBy).sort((a, b) => toMs(a) - toMs(b))[0];
  return { gapMin: Math.round((toMs(slot.end) - toMs(slot.start)) / 60_000), clearBy };
}

/** Plain labels for badges (§13: icon + label + color, never color alone). */
export const READINESS_LABEL: Record<Readiness, string> = {
  ready: 'Ready',
  attention: 'Attention',
  blocked: 'Blocked',
  overdue: 'Overdue',
  no_response: 'No response',
};
