/** AI text, the learning loop and settings (CLAUDE.md §8.5, §10). Pure reducers. */
import type { Reducer } from './types';

export const aiBrief: Reducer<'ai.brief'> = (state, a) => ({ state: { ...state, brief: a.brief } });

export const aiSummary: Reducer<'ai.summary'> = (state, a) => ({ state: { ...state, weeklySummary: a.summary } });

/** Adopt a prep tip: it shows in "Good to know before your scan" on the patient page. */
export const prepAdopt: Reducer<'prep.adopt'> = (state, a) => (
  state.prepTips.includes(a.tip) ? { state } : { state: { ...state, prepTips: [...state.prepTips, a.tip] } }
);

/** Edit an assumption on /about. Bounds were checked by the action schema. */
export const configSet: Reducer<'config.set'> = (state, a) => ({
  state: { ...state, assumptions: { ...state.assumptions, [a.key]: a.value } },
});
