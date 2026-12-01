/** Helpers for the server tests: run reducers the way the store does, at a given sim time. */
import { ActionSchema, type ActionInput } from '@/lib/actions';
import { atLocal } from '@/lib/format';
import { DEMO_DATE } from '@/lib/config';
import type { AppState, ISO } from '@/lib/types';
import { recompute } from './recompute';
import { reduce, type DispatchResult } from './reducers';
import { tickTo } from './reducers/sim';
import { loadSeed } from './seed';

/** Demo-day local time → ISO, e.g. at('07:40'). */
export const at = (hhmm: string, date = DEMO_DATE): ISO => atLocal(date, hhmm);

/** Seed state with the clock moved to `hhmm` (time-based transitions applied). */
export function seedAt(hhmm: string): AppState {
  return recompute(tickTo(loadSeed(), at(hhmm)), at(hhmm));
}

/** Parse (fills zod defaults), reduce, recompute: the store's path without version and log. */
export function apply(state: AppState, input: ActionInput, actor = 'tester'): { state: AppState; result?: DispatchResult } {
  const action = ActionSchema.parse(input);
  const r = reduce(state, action, { now: state.clock.now, actor });
  return { state: recompute(r.state, r.state.clock.now), result: r.result };
}

/** Move the clock forward (time-based transitions plus recompute). */
export function advanceTo(state: AppState, hhmm: string): AppState {
  return recompute(tickTo(state, at(hhmm)), at(hhmm));
}

export const ELENA_TOKEN = 'k7q2m9xa';
export const MARCUS_TOKEN = 'r3x8p2wd';
export const ELENA_TEXT = 'Tengo un marcapasos desde 2019 y necesito un intérprete.';
export const MARCUS_TEXT = 'I panicked in my last MRI.';
