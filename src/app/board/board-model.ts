/**
 * Pure helpers for the staff concerns board (/board). Workstream B.
 * Columns, filters, header counts and the countdown words. No clock reads: pass `now`.
 */
import { isOverdue } from '@/engine/readiness';
import { STAFF_BY_ROLE } from '@/lib/config';
import { addDays, fmtDay, fmtDuration, fmtTime, localDate, minutesBetween, toMs } from '@/lib/format';
import { compareConcernsForBoard } from '@/lib/rules';
import {
  SLOT_FREEING_OUTCOMES, type Concern, type ConcernCategory, type ConcernSeverity, type ISO, type ResolutionOutcome, type Role,
} from '@/lib/types';

export const COLUMNS = ['new', 'assigned', 'in_progress', 'resolved'] as const;
export type Column = (typeof COLUMNS)[number];
export const COLUMN_LABEL: Record<Column, string> = {
  new: 'New', assigned: 'Assigned', in_progress: 'In progress', resolved: 'Resolved',
};

/**
 * Column per status (types.ts CONCERN_STATUSES): new and triaged → New; escalated →
 * Assigned if someone has it, else New (it pulses either way).
 */
export function columnOf(c: Pick<Concern, 'status' | 'assignee'>): Column {
  switch (c.status) {
    case 'new': case 'triaged': return 'new';
    case 'assigned': return 'assigned';
    case 'in_progress': return 'in_progress';
    case 'resolved': return 'resolved';
    case 'escalated': return c.assignee ? 'assigned' : 'new';
  }
}

/** Overdue or escalated: the card pulses and every role sees it (§8.3). */
export function needsAttention(c: Concern, now: ISO): boolean {
  return c.status !== 'resolved' && (c.status === 'escalated' || isOverdue(c, now));
}

export const FILTERS = ['all', 'mine', 'unassigned', 'overdue'] as const;
export type Filter = (typeof FILTERS)[number];
export const FILTER_LABEL: Record<Filter, string> = { all: 'All', mine: 'Mine', unassigned: 'Unassigned', overdue: 'Overdue' };

/**
 * Filter for the role switcher's person. "Mine" = assignee is that role's staff name
 * (config.ts). A role filter keeps that role's concerns plus anything escalated or
 * overdue, which every role must see (§8.3).
 */
export function matchesFilter(c: Concern, filter: Filter, role: Role, roleFilter: Role | 'all', now: ISO): boolean {
  if (roleFilter !== 'all' && c.ownerRole !== roleFilter && !needsAttention(c, now)) return false;
  switch (filter) {
    case 'all': return true;
    case 'mine': return c.assignee === STAFF_BY_ROLE[role].name;
    case 'unassigned': return c.status !== 'resolved' && !c.assignee;
    case 'overdue': return needsAttention(c, now);
  }
}

/** Board order inside each column: §8.3 order for open cards, newest resolution first for Resolved. */
export function sortForColumn(column: Column, list: Concern[]): Concern[] {
  if (column !== 'resolved') return [...list].sort(compareConcernsForBoard);
  return [...list].sort((a, b) => toMs(b.resolution?.at ?? b.createdAt) - toMs(a.resolution?.at ?? a.createdAt) || a.id.localeCompare(b.id));
}

export function boardColumns(concerns: Concern[], pass: (c: Concern) => boolean): Record<Column, Concern[]> {
  const out: Record<Column, Concern[]> = { new: [], assigned: [], in_progress: [], resolved: [] };
  for (const c of concerns) if (pass(c)) out[columnOf(c)].push(c);
  for (const col of COLUMNS) out[col] = sortForColumn(col, out[col]);
  return out;
}

export interface BoardCounts { open: number; unassigned: number; overdue: number; blockers: number; resolved: number }

export function boardCounts(concerns: Concern[], now: ISO): BoardCounts {
  const open = concerns.filter((c) => c.status !== 'resolved');
  return {
    open: open.length,
    unassigned: open.filter((c) => !c.assignee).length,
    overdue: open.filter((c) => needsAttention(c, now)).length,
    blockers: open.filter((c) => c.severity === 'blocker').length,
    resolved: concerns.length - open.length,
  };
}

/** 'Due 1:10 PM · 2 h left' style parts. Negative minutes = overdue. */
export function minutesLeft(resolveBy: ISO, now: ISO): number {
  return Math.floor(minutesBetween(now, resolveBy));
}

export function countdownText(resolveBy: ISO, now: ISO): string {
  const m = minutesLeft(resolveBy, now);
  return m > 0 ? `${fmtDuration(m)} left` : m === 0 ? 'due now' : `overdue ${fmtDuration(-m)}`;
}

/** '2:10 PM' for a slot on the same day as `now`, else 'Thu, Dec 3 · 10:30 AM' (rebooked slots). */
export function slotTimeText(slotStart: ISO, now: ISO): string {
  return localDate(slotStart) === localDate(now) ? fmtTime(slotStart) : `${fmtDay(slotStart)} · ${fmtTime(slotStart)}`;
}

/**
 * When a past event happened, for a card line: '3:05 PM' today, 'yesterday 3:05 PM', else
 * 'Sat, Nov 28, 3:05 PM'. Seeded concerns resolved on an earlier day would otherwise read
 * like a time later today.
 */
export function stampText(iso: ISO, now: ISO): string {
  const day = localDate(iso);
  const today = localDate(now);
  if (day === today) return fmtTime(iso);
  if (day === addDays(today, -1)) return `yesterday ${fmtTime(iso)}`;
  return `${fmtDay(iso)}, ${fmtTime(iso)}`;
}

/** 'in 3 h 5 min' / 'started 10 min ago'. */
export function timeToScanText(slotStart: ISO, now: ISO): string {
  const m = Math.round(minutesBetween(now, slotStart));
  return m >= 0 ? `in ${fmtDuration(m)}` : `${fmtDuration(-m)} ago`;
}

// ── Words ───────────────────────────────────────────────────────────────────

export const CATEGORY_LABEL: Record<ConcernCategory, string> = {
  implant_device: 'Implant or device', metal_foreign_body: 'Metal or foreign body',
  pregnancy_breastfeeding: 'Pregnancy or breastfeeding', contrast_allergy: 'Contrast allergy',
  kidney_function: 'Kidney function', sedation_medication: 'Sedation or medication',
  claustrophobia_anxiety: 'Claustrophobia or anxiety', pain_positioning: 'Pain or positioning',
  mobility_transfer: 'Mobility or transfer', language_interpreter: 'Interpreter',
  prep_instructions: 'Prep instructions', logistics: 'Logistics', other: 'Other',
};

export const SEVERITY_LABEL: Record<ConcernSeverity, string> = { blocker: 'Blocker', needs_action: 'Needs action', info: 'Info' };

export const ROLE_LABEL: Record<Role, string> = {
  nurse: 'Nurse', technologist: 'Technologist', radiologist: 'Radiologist', scheduler: 'Scheduler',
};

export const OUTCOME_LABEL: Record<ResolutionOutcome, string> = {
  cleared: 'Cleared', plan_in_place: 'Plan in place', info_given: 'Info given', moved_scanner: 'Moved to another scanner',
  rescheduled: 'Rescheduled', exam_changed: 'Exam changed', cancelled: 'Cancelled',
};

/** Outcomes that free the slot and open a fill-or-nap decision (L4). */
export function freesSlot(outcome: ResolutionOutcome): boolean {
  return (SLOT_FREEING_OUTCOMES as readonly string[]).includes(outcome);
}

/** Categories where AI and rules must never be read as clearance (rule 5). */
export { SAFETY_CATEGORIES } from '@/ai/fallback';

/** Small tag from ai.source (§10). */
export function sourceTag(source: Concern['ai']['source']): string {
  return source === 'fallback' ? 'offline rules' : 'AI';
}
