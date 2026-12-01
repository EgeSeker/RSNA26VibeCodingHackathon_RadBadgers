/**
 * HeadsUp reducers: the concern lifecycle (CLAUDE.md §8) and the intake flow
 * written at the top of src/lib/actions.ts. Pure: (state, action, ctx) → new state.
 */
import type { TriageConcern, TriageInput, TriageResult } from '@/lib/actions';
import { resolveByFor } from '@/lib/rules';
import { toMs } from '@/lib/format';
import {
  SLOT_FREEING_OUTCOMES, type AiSource, type AppState, type Concern, type ISO, type Patient, type Slot,
} from '@/lib/types';
import { conflict, notFound } from '../errors';
import { isBusy } from '../gap-helpers';
import { nextSeqId } from '../ids';
import { safeTriage } from '../triage';
import { chipLabels } from '../fallback-stub';
import { freeSlot } from './slots';
import { updateById, type Reducer } from './types';

function getConcern(state: AppState, concernId: string): Concern {
  const c = state.concerns.find((x) => x.id === concernId);
  if (!c) throw notFound('concern', concernId);
  return c;
}

function getOpenConcern(state: AppState, concernId: string): Concern {
  const c = getConcern(state, concernId);
  if (c.status === 'resolved') throw conflict(`Concern ${concernId} is already resolved`);
  return c;
}

function patientByToken(state: AppState, token: string): Patient {
  const p = state.patients.find((x) => x.token === token);
  if (!p) throw notFound('patient link', token);
  return p;
}

/** The patient's next exam: status scheduled or arrived, earliest start. */
export function nextExamSlot(state: AppState, patientId: string): Slot | undefined {
  return state.slots
    .filter((s) => s.patientId === patientId && s.kind === 'exam' && (s.status === 'scheduled' || s.status === 'arrived'))
    .sort((a, b) => toMs(a.start) - toMs(b.start))[0];
}

function withLinkOpened(state: AppState, patientId: string, now: ISO): AppState['patients'] {
  return updateById(state.patients, patientId, (p) => (p.linkOpenedAt ? p : { ...p, linkOpenedAt: now }));
}

/** Build one Concern from one triage result item. Emergency → escalated, nurse (§10). */
function concernFrom(
  tc: TriageConcern, result: TriageResult,
  base: { id: string; submissionId: string; slot: Slot; patientId: string; rawText: string; createdAt: ISO; source: AiSource },
): Concern {
  const { resolveBy, late } = resolveByFor(base.slot.start, tc.severity, base.createdAt);
  return {
    id: base.id, submissionId: base.submissionId, slotId: base.slot.id, patientId: base.patientId,
    createdAt: base.createdAt, source: 'patient',
    rawText: base.rawText, language: result.language, englishText: result.englishText,
    category: tc.category, severity: tc.severity,
    ownerRole: result.emergency ? 'nurse' : tc.ownerRole,
    resolveBy, ...(late ? { late: true } : {}),
    status: result.emergency ? 'escalated' : 'new',
    ...(result.emergency ? { emergency: true } : {}),
    ai: {
      summary: tc.summary, suggestedActions: tc.suggestedActions, redFlags: tc.redFlags,
      replyDraft: result.patientReply, source: base.source, extraSetupMinEstimate: tc.extraSetupMinEstimate,
    },
  };
}

// ── Patient ─────────────────────────────────────────────────────────────────

export const patientOpen: Reducer<'patient.open'> = (state, a, ctx) => {
  const p = patientByToken(state, a.token);
  return { state: { ...state, patients: withLinkOpened(state, p.id, ctx.now) } };
};

/**
 * Intake: look up the slot by token, run the fallback triage at once, and create
 * one Concern per result concern sharing one submissionId. A retried submit with
 * a submissionId that already exists returns the existing concerns (idempotent).
 */
export const concernSubmit: Reducer<'concern.submit'> = (state, a, ctx) => {
  const patient = patientByToken(state, a.token);
  if (a.submissionId) {
    const existing = state.concerns.filter((c) => c.submissionId === a.submissionId);
    if (existing.length) {
      if (existing[0].patientId !== patient.id) throw conflict(`Submission ${a.submissionId} belongs to another patient`);
      return { state, result: { submissionId: a.submissionId, concernIds: existing.map((c) => c.id) } };
    }
  }
  const slot = nextExamSlot(state, patient.id);
  if (!slot) throw conflict('This patient has no upcoming exam');
  const scanner = state.scanners.find((s) => s.id === slot.scannerId);
  if (!scanner) throw notFound('scanner', slot.scannerId);

  const input: TriageInput = {
    text: a.text, chips: a.chips, language: a.language, modality: scanner.modality,
    exam: { name: slot.exam?.name ?? 'Imaging exam', contrast: slot.exam?.contrast ?? false },
  };
  const result = safeTriage(input);
  const submissionId = a.submissionId ?? nextSeqId(state.concerns.map((c) => c.submissionId), 'sub');
  const rawText = a.text.trim() ? a.text : chipLabels(a.chips, a.language);

  const ids: string[] = [];
  const created: Concern[] = [];
  const allIds = state.concerns.map((c) => c.id);
  for (const tc of result.concerns) {
    const id = nextSeqId([...allIds, ...ids], 'c');
    ids.push(id);
    created.push(concernFrom(tc, result, {
      id, submissionId, slot, patientId: patient.id, rawText, createdAt: ctx.now, source: 'fallback',
    }));
  }
  return {
    state: { ...state, patients: withLinkOpened(state, patient.id, ctx.now), concerns: [...state.concerns, ...created] },
    result: { submissionId, concernIds: ids },
  };
};

// ── AI result (server only) ─────────────────────────────────────────────────

/**
 * Has staff (or the patient) acted on this concern since it was created? Status other
 * than 'new', an assignee, an approved reply, patient feedback, or a role re-route by
 * `concern.assign` (found in the action log, because a re-route without an assignee
 * leaves status 'new' and the concern has no field that remembers the original role).
 */
function staffTouched(state: AppState, c: Concern): boolean {
  if (c.status !== 'new' || c.assignee || c.reply || c.feedback) return true;
  return state.log.some((entry) => {
    const act = entry.action as { type?: unknown; concernId?: unknown; ownerRole?: unknown } | null;
    return !!act && act.type === 'concern.assign' && act.concernId === c.id && act.ownerRole !== undefined;
  });
}

/**
 * Replace the fallback concerns of one submission with the AI result. Concerns
 * staff have touched (see staffTouched) are kept as they
 * are, and result items of the same category are skipped. Untouched concerns
 * whose category the AI also found are updated in place (same ID, so the board
 * card and the patient tracker do not jump); the rest are removed. New
 * categories get fresh IDs. Resolve-by keeps the original submit time.
 */
export const concernTriaged: Reducer<'concern.triaged'> = (state, a) => {
  const group = state.concerns.filter((c) => c.submissionId === a.submissionId);
  if (!group.length) throw notFound('submission', a.submissionId);
  const first = group[0];
  const slot = state.slots.find((s) => s.id === first.slotId);
  if (!slot) throw notFound('slot', first.slotId);

  const touched = group.filter((c) => staffTouched(state, c));
  const untouched = group.filter((c) => !touched.includes(c));
  const keptCategories = new Set(touched.map((c) => c.category));
  const reusable = [...untouched];

  const replacements = new Map<string, Concern>();   // old id → updated concern (in place)
  const added: Concern[] = [];
  const takenIds = state.concerns.map((c) => c.id);
  for (const tc of a.result.concerns) {
    if (keptCategories.has(tc.category)) continue;
    keptCategories.add(tc.category);
    const reuseIdx = reusable.findIndex((c) => c.category === tc.category);
    const reuse = reuseIdx >= 0 ? reusable.splice(reuseIdx, 1)[0] : undefined;
    const id = reuse?.id ?? nextSeqId([...takenIds, ...added.map((c) => c.id)], 'c');
    const c = concernFrom(tc, a.result, {
      id, submissionId: a.submissionId, slot, patientId: first.patientId, rawText: first.rawText,
      createdAt: first.createdAt, source: a.source,
    });
    if (reuse) replacements.set(reuse.id, c);
    else added.push(c);
  }
  const removed = new Set(reusable.map((c) => c.id));
  const concerns = state.concerns
    .filter((c) => !removed.has(c.id))
    .map((c) => replacements.get(c.id) ?? c);
  return {
    state: { ...state, concerns: [...concerns, ...added] },
    result: { submissionId: a.submissionId, concernIds: [...replacements.keys(), ...added.map((c) => c.id)] },
  };
};

// ── Staff ───────────────────────────────────────────────────────────────────

/**
 * Claim or route. With an assignee: status 'assigned' (an escalated concern
 * stays escalated so it keeps pulsing; one in progress stays in progress), and
 * `assignedAt` is set the first time. A role change without an assignee hands
 * it back to the new role's queue.
 */
export const concernAssign: Reducer<'concern.assign'> = (state, a, ctx) => {
  const c = getOpenConcern(state, a.concernId);
  const roleChanged = a.ownerRole !== undefined && a.ownerRole !== c.ownerRole;
  const next: Concern = { ...c, ownerRole: a.ownerRole ?? c.ownerRole };
  if (a.assignee) {
    next.assignee = a.assignee;
    next.assignedAt = c.assignedAt ?? ctx.now;
    if (c.status === 'new' || c.status === 'triaged' || c.status === 'assigned') next.status = 'assigned';
  } else if (roleChanged) {
    delete next.assignee;
    if (c.status === 'assigned' || c.status === 'in_progress') next.status = 'new';
  }
  return { state: { ...state, concerns: updateById(state.concerns, c.id, () => next) } };
};

/** Start work. Whoever starts an unassigned concern becomes its assignee. */
export const concernStart: Reducer<'concern.start'> = (state, a, ctx) => {
  const c = getOpenConcern(state, a.concernId);
  const next: Concern = { ...c, status: 'in_progress', assignee: c.assignee ?? ctx.actor, assignedAt: c.assignedAt ?? ctx.now };
  return { state: { ...state, concerns: updateById(state.concerns, c.id, () => next) } };
};

/** Staff-approved reply to the patient (rule 5: a person approves every patient-facing message). */
export const concernReply: Reducer<'concern.reply'> = (state, a, ctx) => {
  const c = getConcern(state, a.concernId);
  return {
    state: {
      ...state,
      concerns: updateById(state.concerns, c.id, (x) => ({ ...x, reply: { text: a.text, approvedBy: a.approvedBy, at: ctx.now } })),
    },
  };
};

/**
 * Record the resolution. `extraSetupMin` is the hand-off to PowerNap (L2).
 * Outcomes rescheduled / moved_scanner / cancelled free the slot and open a
 * fill-or-nap GapDecision (L4).
 */
export const concernResolve: Reducer<'concern.resolve'> = (state, a, ctx) => {
  const c = getOpenConcern(state, a.concernId);
  let next: AppState = {
    ...state,
    concerns: updateById(state.concerns, c.id, (x) => ({
      ...x, status: 'resolved',
      resolution: { outcome: a.outcome, note: a.note, extraSetupMin: a.extraSetupMin, by: a.by, at: ctx.now },
    })),
  };
  let gapDecisionId: string | undefined;
  const slot = next.slots.find((s) => s.id === c.slotId);
  if ((SLOT_FREEING_OUTCOMES as readonly string[]).includes(a.outcome) && slot && isBusy(slot)) {
    const freed = freeSlot(next, slot.id, a.outcome === 'cancelled' ? 'cancelled' : 'moved', ctx.now);
    next = freed.state;
    gapDecisionId = freed.gapDecisionId;
  }
  return { state: next, result: { slotId: c.slotId, ...(gapDecisionId ? { gapDecisionId } : {}) } };
};

export const concernEscalate: Reducer<'concern.escalate'> = (state, a) => {
  const c = getOpenConcern(state, a.concernId);
  return { state: { ...state, concerns: updateById(state.concerns, c.id, (x) => ({ ...x, status: 'escalated' })) } };
};

export const concernFeedback: Reducer<'concern.feedback'> = (state, a) => {
  const c = getConcern(state, a.concernId);
  const feedback = { helpful: a.helpful, ...(a.comment ? { comment: a.comment } : {}) };
  return { state: { ...state, concerns: updateById(state.concerns, c.id, (x) => ({ ...x, feedback })) } };
};
