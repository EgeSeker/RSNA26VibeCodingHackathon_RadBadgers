/** startAiTriage end to end on the real store: a cached AI result replaces the fallback in place. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Action } from '@/lib/actions';
import { stopClockLoop } from '@/server/clock';
import { dispatch, getState, resetStoreForTests } from '@/server/store';
import { MARCUS_TEXT, MARCUS_TOKEN, at } from '@/server/test-helpers';
import { afterSubmit, startAiTriage } from '@/server/triage';
import { cacheKey, resetCacheForTests } from './cache';

beforeEach(() => { resetStoreForTests(); resetCacheForTests(); });
afterAll(() => { stopClockLoop(); resetCacheForTests(); });

describe('startAiTriage', () => {
  it('applies a cached AI result as concern.triaged (source cache), with AI_PROVIDER=mock and no network', async () => {
    dispatch({ type: 'sim.jump', to: at('11:05') }, 'presenter');
    const action: Action = { type: 'concern.submit', token: MARCUS_TOKEN, chips: [], text: MARCUS_TEXT, language: 'en' };
    const { state, result } = dispatch(action, 'patient');
    const input = afterSubmit(state, action, result)!;
    resetCacheForTests({
      [cacheKey('triage', input)]: {
        language: 'en', englishText: MARCUS_TEXT, emergency: false,
        concerns: [{ category: 'claustrophobia_anxiety', severity: 'needs_action', ownerRole: 'nurse',
          summary: 'Panicked in a previous MRI; wants support.', suggestedActions: ['Nurse to call'], redFlags: [], extraSetupMinEstimate: 10 }],
        patientReply: 'Thank you for telling us. A nurse will call you before your scan.',
      },
    });
    await startAiTriage(result!.submissionId!, input);
    const c = getState().concerns.find((x) => x.submissionId === result!.submissionId)!;
    expect(c.ai).toMatchObject({ source: 'cache', summary: 'Panicked in a previous MRI; wants support.' });
    expect(c.id).toBe(result!.concernIds![0]);   // updated in place: the board card does not jump
  });

  it('does nothing without a cache entry in mock mode (the fallback stands)', async () => {
    dispatch({ type: 'sim.jump', to: at('11:05') }, 'presenter');
    const action: Action = { type: 'concern.submit', token: MARCUS_TOKEN, chips: [], text: MARCUS_TEXT, language: 'en' };
    const { state, result } = dispatch(action, 'patient');
    await startAiTriage(result!.submissionId!, afterSubmit(state, action, result)!);
    expect(getState().concerns.find((x) => x.submissionId === result!.submissionId)!.ai.source).toBe('fallback');
  });
});
