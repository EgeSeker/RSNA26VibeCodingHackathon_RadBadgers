/**
 * Pure helpers for the tech console (CLAUDE.md §4 `/tech/[scannerId]`, L6).
 * State and `now` in, view data out. No clock reads, no React.
 */
import { realizedKwhFor } from '@/engine/powernap';
import { localDate, minutesBetween, toMs } from '@/lib/format';
import type { AppState, Concern, ISO, Nap, NapRefusal, Patient, Scanner, Slot } from '@/lib/types';
import { PLAN_NAME } from '@/components/shared/nap-copy';

const LIVE: ReadonlySet<Nap['status']> = new Set(['offered', 'accepted', 'napping', 'waking']);

export type ConsoleView =
  | { kind: 'nap'; nap: Nap }
  | { kind: 'why_not'; refusal: NapRefusal }
  | { kind: 'always_ready' }
  | { kind: 'none' };

/**
 * What the left side of the console shows, most urgent first:
 * a live nap (offered / accepted / napping / waking) → "Why not?" for the gap the
 * scanner is in now → the next planned nap → nothing.
 */
export function consoleView(state: AppState, scanner: Scanner, now: ISO): ConsoleView {
  const mine = state.naps.filter((n) => n.scannerId === scanner.id);
  const byStart = (a: Nap, b: Nap) => toMs(a.napStart) - toMs(b.napStart);
  const live = mine.filter((n) => LIVE.has(n.status)).sort(byStart)[0];
  if (live) return { kind: 'nap', nap: live };
  const t = toMs(now);
  const refusal = (state.refusals ?? [])
    .filter((r) => r.scannerId === scanner.id && toMs(r.gapStart) <= t && t < toMs(r.gapEnd))[0];
  if (refusal) return { kind: 'why_not', refusal };
  if (scanner.alwaysReady) return { kind: 'always_ready' };
  const planned = mine.filter((n) => n.status === 'planned').sort(byStart)[0];
  if (planned) return { kind: 'nap', nap: planned };
  return { kind: 'none' };
}

/**
 * kWh saved so far in a nap that is resting or waking. Uses the engine's realizedKwhFor
 * so the number has one source (rule 7).
 * TODO(metrics): switch to `savedSoFarKwh` from src/engine/metrics.ts when it lands.
 */
export function savedSoFarKwh(nap: Nap, scanner: Scanner, now: ISO): number {
  if (nap.status === 'completed' || nap.status === 'woken_early') return nap.realizedKwh ?? 0;
  if (nap.status !== 'napping' && nap.status !== 'waking') return 0;
  const until = toMs(now) < toMs(nap.wakeStart) ? now : nap.wakeStart;
  return realizedKwhFor(nap, scanner, until);
}

/** The most recent nap on this scanner that finished today, for a one-line note. */
export function lastFinishedNap(state: AppState, scannerId: string, now: ISO): Nap | undefined {
  const today = localDate(now);
  return state.naps
    .filter((n) => n.scannerId === scannerId && (n.status === 'completed' || n.status === 'woken_early')
      && localDate(n.readyAt) === today)
    .sort((a, b) => toMs(b.readyAt) - toMs(a.readyAt))[0];
}

export interface NextPatient { slot: Slot; patient?: Patient; minutesAway: number; openConcerns: number }

/** The next exam on this scanner that has not finished: in progress, arrived, or scheduled. */
export function nextPatient(state: AppState, scannerId: string, now: ISO): NextPatient | undefined {
  const slot = state.slots
    .filter((s) => s.scannerId === scannerId && s.kind === 'exam'
      && ['scheduled', 'arrived', 'in_progress'].includes(s.status) && toMs(s.end) > toMs(now))
    .sort((a, b) => toMs(a.start) - toMs(b.start))[0];
  if (!slot) return undefined;
  const patient = slot.patientId ? state.patients.find((p) => p.id === slot.patientId) : undefined;
  const openConcerns = state.concerns.filter((c) => c.slotId === slot.id && c.status !== 'resolved').length;
  return { slot, patient, minutesAway: Math.round(minutesBetween(now, slot.start)), openConcerns };
}

const OUTCOME_TEXT: Record<NonNullable<Concern['resolution']>['outcome'], string> = {
  cleared: 'cleared',
  plan_in_place: 'plan in place',
  info_given: 'information given',
  moved_scanner: 'moved to another scanner',
  rescheduled: 'rescheduled',
  exam_changed: 'exam changed',
  cancelled: 'cancelled',
};

export interface PrepItem { id: string; text: string; by: string }

/**
 * L6 heads-up: one checklist line per resolved concern on the slot, from templates.
 * Marcus → 'Comfort plan: allow 10 extra minutes'.
 */
export function prepChecklist(state: AppState, slotId: string): PrepItem[] {
  return state.concerns
    .filter((c) => c.slotId === slotId && c.status === 'resolved' && c.resolution)
    .map((c) => {
      const r = c.resolution!;
      const plan = PLAN_NAME[c.category];
      const head = plan.charAt(0).toUpperCase() + plan.slice(1);
      const text = r.extraSetupMin > 0
        ? `${head}: allow ${r.extraSetupMin} extra minutes`
        : `${head}: ${OUTCOME_TEXT[r.outcome]}`;
      return { id: c.id, text, by: r.by };
    });
}
