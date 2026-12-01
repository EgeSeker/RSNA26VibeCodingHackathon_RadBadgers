import type { Action, ActionOf, ActionType, DispatchResult } from '@/lib/actions';
import type { AppState, ISO } from '@/lib/types';

/** What every reducer gets besides state and action. `now` is sim time (rule 8). */
export interface ReducerCtx { now: ISO; actor: string }

/** Extra data a dispatch returns to the caller (POST /api/actions → `result`). Defined in src/lib/actions.ts. */
export type { DispatchResult };

export interface Reduced { state: AppState; result?: DispatchResult }

/** A reducer for one action type: pure, (state, action, ctx) → new state. Never mutates its input. */
export type Reducer<T extends ActionType> = (state: AppState, action: ActionOf<T>, ctx: ReducerCtx) => Reduced;

export type ReducerMap = { [T in ActionType]: Reducer<T> };
export type { Action };

/** Replace the item with `id` by fn(item). Returns the same array if nothing matched. */
export function updateById<T extends { id: string }>(items: T[], id: string, fn: (item: T) => T): T[] {
  return items.map((it) => (it.id === id ? fn(it) : it));
}
