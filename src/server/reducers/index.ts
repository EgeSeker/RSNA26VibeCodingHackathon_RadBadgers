/**
 * One reducer per action type (CLAUDE.md §6). `ReducerMap` makes TypeScript fail
 * if an action in ActionSchema has no reducer.
 */
import type { Action } from '@/lib/actions';
import type { AppState } from '@/lib/types';
import {
  concernAssign, concernEscalate, concernFeedback, concernReply, concernResolve, concernStart, concernSubmit,
  concernTriaged, patientOpen,
} from './concerns';
import { aiBrief, aiSummary, configSet, prepAdopt } from './misc';
import { napAccept, napDecline, napVeto, napWake } from './naps';
import { simJump, simPause, simPlay, simReset, simSpeed, simTick } from './sim';
import { gapRelease, slotAddon, slotBackfill, slotCancel, slotExtend, slotMove } from './slots';
import type { Reduced, ReducerCtx, ReducerMap } from './types';

export const REDUCERS: ReducerMap = {
  'concern.submit': concernSubmit,
  'patient.open': patientOpen,
  'concern.feedback': concernFeedback,
  'concern.triaged': concernTriaged,
  'concern.assign': concernAssign,
  'concern.start': concernStart,
  'concern.reply': concernReply,
  'concern.resolve': concernResolve,
  'concern.escalate': concernEscalate,
  'slot.cancel': slotCancel,
  'slot.move': slotMove,
  'slot.extend': slotExtend,
  'slot.backfill': slotBackfill,
  'slot.addon': slotAddon,
  'gap.release': gapRelease,
  'nap.accept': napAccept,
  'nap.decline': napDecline,
  'nap.wake': napWake,
  'nap.veto': napVeto,
  'ai.brief': aiBrief,
  'ai.summary': aiSummary,
  'prep.adopt': prepAdopt,
  'config.set': configSet,
  'sim.play': simPlay,
  'sim.pause': simPause,
  'sim.speed': simSpeed,
  'sim.jump': simJump,
  'sim.reset': simReset,
  'sim.tick': simTick,
};

/** Apply one action. Pure: never mutates `state`. Throws DispatchError on a bad reference. */
export function reduce(state: AppState, action: Action, ctx: ReducerCtx): Reduced {
  const reducer = REDUCERS[action.type] as (s: AppState, a: Action, c: ReducerCtx) => Reduced;
  return reducer(state, action, ctx);
}

export type { DispatchResult, Reduced, ReducerCtx } from './types';
