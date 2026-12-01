/**
 * The triage function the `concern.submit` reducer calls (see the intake flow at
 * the top of src/lib/actions.ts).
 *
 * Switched to workstream B's src/ai/fallback.ts (was the stub in fallback-stub.ts), per
 * a one-line change:
 *   export { fallbackTriage as triage } from '@/ai/fallback';
 * and keep `safeTriage` below as the guard.
 */
import {
  TriageResultSchema, type Action, type ActionOf, type DispatchResult, type TriageFn, type TriageInput, type TriageResult,
} from '@/lib/actions';
import { aiConfig } from '@/lib/config';
import type { AppState } from '@/lib/types';
import { fallbackTriage } from '@/ai/fallback';

/** Workstream B's deterministic fallback (src/ai/fallback.ts), guarded by `safeTriage`. */
export const triage: TriageFn = fallbackTriage;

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

/**
 * The one post-submit hook, called after a successful dispatch of `concern.submit` by
 * both the POST route and the scenario runner, so scripted submissions (Elena, Marcus)
 * can use the baked AI cache too (§10). Never throws and never blocks: the AI result
 * comes back later as a `concern.triaged` action. Returns the input it started with
 * (undefined when there was nothing to do), for tests.
 */
export function afterSubmit(state: AppState, action: Action, result: DispatchResult | undefined): TriageInput | undefined {
  if (action.type !== 'concern.submit' || !result?.submissionId) return undefined;
  try {
    const input = aiTriageInput(state, result.submissionId, action);
    if (input) startAiTriage(result.submissionId, input);
    return input;
  } catch (err) {
    console.error('post-submit AI triage could not start; the fallback result stands', err);
    return undefined;
  }
}
