/**
 * #13: one post-submit hook (afterSubmit in src/server/triage.ts) for both the POST
 * route and the scenario runner, so scripted submissions can use the AI cache (§10).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '@/lib/actions';

const calls = vi.hoisted(() => [] as { type: string; submissionId?: string }[]);

vi.mock('./triage', async (importOriginal) => {
  const real = await importOriginal<typeof import('./triage')>();
  return {
    ...real,
    afterSubmit: (...args: Parameters<typeof real.afterSubmit>) => {
      const [, action, result] = args;
      calls.push({ type: action.type, submissionId: result?.submissionId });
      return real.afterSubmit(...args);
    },
  };
});

const { POST } = await import('@/app/api/actions/route');
const { advance, stopClockLoop } = await import('./clock');
const { ensureScenarioRunner, resetScenarioRunnerForTests } = await import('./scenario');
const { dispatch, getState, resetStoreForTests } = await import('./store');
const { afterSubmit } = await import('./triage');
const { ELENA_TEXT, ELENA_TOKEN, MARCUS_TEXT, MARCUS_TOKEN, at } = await import('./test-helpers');

beforeEach(() => { calls.length = 0; resetStoreForTests(); resetScenarioRunnerForTests(); });
afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); });

describe('afterSubmit', () => {
  it('builds the AI triage input from state for a concern.submit, and does nothing for other actions', () => {
    dispatch({ type: 'sim.jump', to: at('07:40') }, 'presenter');
    const action: Action = { type: 'concern.submit', token: ELENA_TOKEN, chips: [], text: ELENA_TEXT, language: 'es' };
    const { state, result } = dispatch(action, 'patient');
    expect(afterSubmit(state, action, result)).toMatchObject({
      text: ELENA_TEXT, language: 'es', modality: 'MR', exam: { contrast: false },
    });
    expect(afterSubmit(state, { type: 'sim.pause' }, undefined)).toBeUndefined();
  });

  it('is called by the scenario runner for the scripted submission (Elena, 7:40 AM)', () => {
    ensureScenarioRunner();
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'interactive' }, 'presenter');
    advance(at('07:41'));
    const submits = calls.filter((c) => c.type === 'concern.submit');
    expect(submits).toEqual([{ type: 'concern.submit', submissionId: 'sub-0006' }]);
    expect(getState().concerns.some((c) => c.submissionId === 'sub-0006')).toBe(true);
  }, 60_000);

  it('is called by POST /api/actions after a submission', async () => {
    const res = await POST(new Request('http://localhost:3101/api/actions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor: 'patient', action: { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT } }),
    }));
    expect(res.status).toBe(200);
    expect(calls).toEqual([{ type: 'concern.submit', submissionId: 'sub-0006' }]);
  });
});
