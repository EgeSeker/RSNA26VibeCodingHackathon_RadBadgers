/**
 * Hand-written fixtures for building screens before the engine exists.
 * Values come from the golden tests (CLAUDE.md §7.5) and the scenario (§11).
 * For development and tests only: screens in the demo read real state.
 */
import type { GapDecision, Nap } from './types.ts';

/** T1: MR-2 lunch nap before Marcus (2:10 PM), no extra setup. As planned at 11:00 AM. */
export const FIXTURE_NAP_T1: Nap = {
  id: 'nap-MR-2-slot-marcus',
  scannerId: 'MR-2', lowPowerId: 'standby', kind: 'gap',
  gapStart: '2026-12-01T12:20:00-06:00', nextSlotId: 'slot-marcus',
  napStart: '2026-12-01T12:22:00-06:00', wakeStart: '2026-12-01T13:35:00-06:00', readyAt: '2026-12-01T13:55:00-06:00',
  projectedKwh: 10.463, confidence: 'high',
  reasons: ['deepest_saving'],
  status: 'planned',
};

/** T2: the same nap after the nurse records a comfort plan with +10 min setup (11:20 AM, L2). */
export const FIXTURE_NAP_T2: Nap = {
  ...FIXTURE_NAP_T1,
  wakeStart: '2026-12-01T13:25:00-06:00', readyAt: '2026-12-01T13:45:00-06:00',
  projectedKwh: 9.03,
  reasons: ['deepest_saving', 'extra_setup_10'],
};

/** T2 as the card on /tech at 12:20 PM. */
export const FIXTURE_NAP_T2_OFFERED: Nap = {
  ...FIXTURE_NAP_T2, status: 'offered', offeredAt: '2026-12-01T12:20:00-06:00',
};

/**
 * Elena's freed MR-2 slot (8:20 AM, outcome `rescheduled`), as the fill-or-nap card
 * shows it at 8:26 AM: Priya fits, earliest start 10:50 AM (§9: 8:26 + 130 min notice
 * = 10:36 arrival, + 10 min prep = 10:46, next 5-min mark = 10:50).
 */
export const FIXTURE_GAP_DECISION_ELENA: GapDecision = {
  id: 'gd-slot-elena',
  freedSlotId: 'slot-elena', scannerId: 'MR-2',
  start: '2026-12-01T10:15:00-06:00', end: '2026-12-01T11:30:00-06:00',
  candidates: [{
    patientId: 'pt-priya', examName: 'MRI brain', durationMin: 25,
    earliestArrival: '2026-12-01T10:36:00-06:00', proposedStart: '2026-12-01T10:50:00-06:00',
  }],
  status: 'open',
  openedAt: '2026-12-01T08:20:00-06:00',
};
