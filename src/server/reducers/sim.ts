/**
 * Simulation reducers (CLAUDE.md §11). Time only moves forward. The time-based
 * transitions are level-based (they look at where `now` is, not at what it
 * crossed), so a jump lands in the same state as many small ticks.
 */
import { DEMO_DATE } from '@/lib/config';
import { addMinutes, toMs, toZonedISO } from '@/lib/format';
import type { AppState, ConcernStatus, ISO, Slot } from '@/lib/types';
import { DispatchError, notFound } from '../errors';
import { getScenario, nextScenarioEvent } from '../scenario-files';
import { loadSeed } from '../seed';
import type { Reducer } from './types';

const ESCALATES: ConcernStatus[] = ['new', 'triaged', 'assigned'];
const FREED: Slot['status'][] = ['moved', 'cancelled', 'no_show'];

/** `sim.jump` may move the clock at most this far ahead in one action (each minute is recomputed). */
export const MAX_JUMP_HOURS = 48;

/**
 * Where the next clock tick lands on the way to `to`: the next whole sim minute after
 * `now`, or `to` if that is sooner. Ticks then stay on the minute grid (offers, gap
 * starts and nap starts land on whole minutes) even after an odd-second start.
 */
export function nextTickAt(now: ISO, to: ISO): ISO {
  const next = (Math.floor(toMs(now) / 60_000) + 1) * 60_000;
  return next < toMs(to) ? toZonedISO(next) : to;
}

/** Reject a jump target more than MAX_JUMP_HOURS ahead (400): a long jump blocks the event loop. */
export function assertJumpInRange(now: ISO, to: ISO | undefined): void {
  if (to && toMs(to) > toMs(now) + MAX_JUMP_HOURS * 3_600_000) {
    throw new DispatchError(400, `sim.jump can move at most ${MAX_JUMP_HOURS} h ahead`);
  }
}

/** Slots with an open (not resolved) blocker concern: the exam cannot happen yet (§1 glossary). */
function blockedSlotIds(state: AppState): Set<string> {
  return new Set(state.concerns.filter((c) => c.severity === 'blocker' && c.status !== 'resolved').map((c) => c.slotId));
}

/** `state.scenario` with `next` refreshed for the clock at `now` (the runner fires everything at or before now). */
function scenarioAt(scenario: AppState['scenario'], now: ISO): AppState['scenario'] {
  if (!scenario) return scenario;
  const next = nextScenarioEvent(scenario.name, DEMO_DATE, now, scenario.mode);
  const base = { name: scenario.name, mode: scenario.mode };
  return next ? { ...base, next } : base;
}

/**
 * Set the clock to `to` and apply time-based transitions:
 * - slots: scheduled/arrived → in_progress at start; → completed at end
 *   (moved, cancelled and no-show slots are never started). A slot with an open
 *   blocker concern is not started or completed: it stays scheduled (or arrived)
 *   until the blocker is resolved;
 * - concerns: open and not yet being worked on (new, triaged, assigned) past
 *   resolve-by → escalated (§8.3). In-progress ones stay put; the board still
 *   shows them overdue from resolve-by. Concerns on a freed slot do not escalate.
 */
export function tickTo(state: AppState, to: ISO): AppState {
  if (toMs(to) < toMs(state.clock.now)) return state;
  const t = toMs(to);

  let slotsChanged = false;
  const blocked = blockedSlotIds(state);
  const slots = state.slots.map((s) => {
    if (s.status !== 'scheduled' && s.status !== 'arrived' && s.status !== 'in_progress') return s;
    if (s.status !== 'in_progress' && blocked.has(s.id)) return s;
    // A slot held by a blocker until after its window never ran: don't mark it completed.
    // (An unblocked slot always starts on an earlier tick, so normal slots are unaffected.)
    if (s.status !== 'in_progress' && toMs(s.end) <= toMs(state.clock.now)) return s;
    if (toMs(s.end) <= t) { slotsChanged = true; return { ...s, status: 'completed' as const }; }
    if (s.status !== 'in_progress' && toMs(s.start) <= t) { slotsChanged = true; return { ...s, status: 'in_progress' as const }; }
    return s;
  });

  const freedSlotIds = new Set(slots.filter((s) => FREED.includes(s.status)).map((s) => s.id));
  let concernsChanged = false;
  const concerns = state.concerns.map((c) => {
    if (!ESCALATES.includes(c.status) || freedSlotIds.has(c.slotId) || toMs(c.resolveBy) > t) return c;
    concernsChanged = true;
    return { ...c, status: 'escalated' as const };
  });

  return {
    ...state,
    clock: { ...state.clock, now: to },
    ...(state.scenario ? { scenario: scenarioAt(state.scenario, to) } : {}),
    slots: slotsChanged ? slots : state.slots,
    concerns: concernsChanged ? concerns : state.concerns,
  };
}

/**
 * Where `sim.jump` lands: the given time, else the next scripted event, else
 * +15 min; never past the next scripted event, so the runner can fire it.
 */
export function jumpTarget(now: ISO, to: ISO | undefined, nextEvent: ISO | undefined): ISO {
  const ev = nextEvent && toMs(nextEvent) > toMs(now) ? nextEvent : undefined;
  let target = to ?? ev ?? addMinutes(now, 15);
  if (ev && toMs(target) > toMs(ev)) target = ev;
  return target;
}

export const simTick: Reducer<'sim.tick'> = (state, a) => ({ state: tickTo(state, a.now) });

export const simPlay: Reducer<'sim.play'> = (state) => ({ state: { ...state, clock: { ...state.clock, playing: true } } });

export const simPause: Reducer<'sim.pause'> = (state) => ({ state: { ...state, clock: { ...state.clock, playing: false } } });

export const simSpeed: Reducer<'sim.speed'> = (state, a) => ({ state: { ...state, clock: { ...state.clock, speed: a.speed } } });

/**
 * Pure fallback for a jump in one step. The store expands `sim.jump` into ticks of
 * at most one sim minute (so engine transitions never skip) before calling this.
 */
export const simJump: Reducer<'sim.jump'> = (state, a) => {
  assertJumpInRange(state.clock.now, a.to);
  return { state: tickTo(state, jumpTarget(state.clock.now, a.to, undefined)) };
};

/**
 * Reload the seed. The store keeps `version` monotonic across resets. With a
 * scenario, apply its `setup` (e.g. no-standby empties the standby list) and record
 * it in state; the runner (src/server/scenario.ts) then plays its events.
 */
export const simReset: Reducer<'sim.reset'> = (state, a) => {
  const seed = loadSeed();
  if (!a.scenario) return { state: seed };
  const scenario = getScenario(a.scenario);
  if (!scenario) throw notFound('scenario', a.scenario);
  const keep = scenario.setup?.standby;
  return {
    state: {
      ...seed,
      ...(keep ? { standby: seed.standby.filter((e) => keep.includes(e.patientId)) } : {}),
      scenario: scenarioAt({ name: a.scenario, mode: a.mode }, seed.clock.now),
    },
  };
};
