/**
 * The triage function the `concern.submit` reducer calls (see the intake flow at
 * the top of src/lib/actions.ts).
 *
 * INTEGRATOR: when workstream B's src/ai/fallback.ts lands, replace the stub with
 * a one-line change:
 *   export { fallbackTriage as triage } from '@/ai/fallback';
 * and keep `safeTriage` below as the guard.
 */
import {
  TriageResultSchema, type ActionOf, type TriageFn, type TriageInput, type TriageResult,
} from '@/lib/actions';
import { aiConfig } from '@/lib/config';
import type { AppState } from '@/lib/types';
import { fallbackTriageStub } from './fallback-stub';

export const triage: TriageFn = fallbackTriageStub;

/** Used when a triage function throws or returns something invalid (rule 11): route to the nurse. */
const LAST_RESORT: TriageResult = {
  language: 'en', englishText: '', emergency: false,
  concerns: [{
    category: 'other', severity: 'needs_action', ownerRole: 'nurse',
    summary: 'Patient message that needs a staff review.', suggestedActions: ['Nurse to review and route'],
    redFlags: [], extraSetupMinEstimate: 0,
  }],
  patientReply: 'Thank you for telling us. A nurse will review your message and follow up with you before your scan.',
};

/** Run `fn`, validate with zod, and never throw: a submission is never lost to a classifier bug. */
export function safeTriage(input: TriageInput, fn: TriageFn = triage): TriageResult {
  try {
    const parsed = TriageResultSchema.safeParse(fn(input));
    if (parsed.success) return parsed.data;
    console.error('triage returned an invalid result; using the last-resort route', parsed.error.issues);
  } catch (err) {
    console.error('triage threw; using the last-resort route', err);
  }
  return { ...LAST_RESORT, language: input.language, englishText: input.text };
}

/** The TriageInput of a stored submission, rebuilt from state, for the background AI call. */
export function aiTriageInput(
  state: AppState, submissionId: string, action: ActionOf<'concern.submit'>,
): TriageInput | undefined {
  const concern = state.concerns.find((c) => c.submissionId === submissionId);
  const slot = concern && state.slots.find((s) => s.id === concern.slotId);
  const scanner = slot && state.scanners.find((s) => s.id === slot.scannerId);
  if (!slot || !scanner) return undefined;
  return {
    text: action.text, chips: action.chips, language: action.language, modality: scanner.modality,
    exam: { name: slot.exam?.name ?? 'Imaging exam', contrast: slot.exam?.contrast ?? false },
  };
}

/**
 * Background AI triage after `concern.submit` (CLAUDE.md §10). With
 * AI_PROVIDER=mock (the default) nothing more happens: the fallback result stands.
 *
 * TODO(workstream B / integrator): call src/ai/triage.ts here, e.g.
 *   void aiTriage(input).then((r) => r && dispatch(
 *     { type: 'concern.triaged', submissionId, result: r.result, source: r.source }, 'ai'));
 * It must time out (10 s), validate with zod, and swallow errors (rule 11).
 */
export function startAiTriage(submissionId: string, input: TriageInput): void {
  if (aiConfig().provider === 'mock') return;
  void submissionId;
  void input;
}
