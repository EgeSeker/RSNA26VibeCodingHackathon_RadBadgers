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
import type { AppState } from '@/lib/types';
import { fallbackTriage } from '@/ai/fallback';
import { aiTriage } from '@/ai/triage';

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
 * Background AI triage after `concern.submit` (CLAUDE.md §10), via src/ai/triage.ts:
 * the baked or in-memory cache first, then the model when AI_PROVIDER=anthropic
 * (10 s timeout, one retry, zod-validated, guarded). On success it dispatches
 * `concern.triaged`; on any failure the fallback result stands (rule 11).
 * With AI_PROVIDER=mock only the cache is used, so nothing goes over the network.
 * Returns the promise for tests; callers fire and forget.
 */
export function startAiTriage(submissionId: string, input: TriageInput): Promise<void> {
  return aiTriage(input).then(async (r) => {
    if (!r) return;
    // Lazy import: the store imports the reducers, which import this file.
    const { dispatch } = await import('./store');
    dispatch({ type: 'concern.triaged', submissionId, result: r.result, source: r.source }, 'ai');
  }).catch((err) => {
    console.warn('[ai:triage] result not applied; the fallback stands', err instanceof Error ? err.message : err);
  });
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
