/**
 * TEMPORARY stand-in for `src/engine/readiness.ts` (workstream B, on `shambavi/headsup`,
 * not yet on main). Same names, signatures and rules as Shambavi's file (§8.4):
 * overdue > blocked > attention > no_response > ready; QA, service and patient-less
 * slots are always ready; ED (alwaysReady) and STAT slots never get no_response.
 *
 * When her branch is merged: delete this file and change imports to '@/engine/readiness'.
 */
import { toMs } from '@/lib/format';
import type { AppState, Concern, ISO, Readiness, Slot } from '@/lib/types';

const isOpen = (c: Pick<Concern, 'status'>) => c.status !== 'resolved';

export function readinessBySlot(
  state: Pick<AppState, 'slots' | 'concerns' | 'patients' | 'scanners'>, now: ISO,
): Record<string, Readiness> {
  const out: Record<string, Readiness> = {};
  for (const slot of state.slots) {
    if (slot.kind !== 'exam' || !slot.patientId) { out[slot.id] = 'ready'; continue; }
    const open = state.concerns.filter((c) => c.slotId === slot.id && isOpen(c));
    const scanner = state.scanners.find((s) => s.id === slot.scannerId);
    const patient = state.patients.find((p) => p.id === slot.patientId);
    if (open.some((c) => toMs(c.resolveBy) <= toMs(now))) out[slot.id] = 'overdue';
    else if (open.some((c) => c.severity === 'blocker')) out[slot.id] = 'blocked';
    else if (open.length) out[slot.id] = 'attention';
    else if (!(scanner?.alwaysReady || slot.priority === 'stat') && !patient?.linkOpenedAt) out[slot.id] = 'no_response';
    else out[slot.id] = 'ready';
  }
  return out;
}

export function blockedSlotHint(
  slot: Pick<Slot, 'id' | 'start' | 'end'>,
  concerns: readonly Pick<Concern, 'slotId' | 'status' | 'severity' | 'resolveBy'>[],
): { gapMin: number; clearBy: ISO } | undefined {
  const blockers = concerns.filter((c) => c.slotId === slot.id && isOpen(c) && c.severity === 'blocker');
  if (!blockers.length) return undefined;
  const clearBy = blockers.map((c) => c.resolveBy).sort((a, b) => toMs(a) - toMs(b))[0];
  return { gapMin: Math.round((toMs(slot.end) - toMs(slot.start)) / 60_000), clearBy };
}
