/**
 * Simulation reducers (CLAUDE.md §11). Time only moves forward. The time-based
 * transitions are level-based (they look at where `now` is, not at what it
 * crossed), so a jump lands in the same state as many small ticks.
 */
import { addMinutes, toMs } from '@/lib/format';
import type { AppState, ConcernStatus, ISO, Slot } from '@/lib/types';
import { notFound } from '../errors';
import { getScenario } from '../scenario-files';
import { loadSeed } from '../seed';
import type { Reducer } from './types';

const ESCALATES: ConcernStatus[] = ['new', 'triaged', 'assigned'];
const FREED: Slot['status'][] = ['moved', 'cancelled', 'no_show'];

/**
 * Set the clock to `to` and apply time-based transitions:
 * - slots: scheduled/arrived → in_progress at start; → completed at end
 *   (moved, cancelled and no-show slots are never started);
 * - concerns: open and not yet being worked on (new, triaged, assigned) past
 *   resolve-by → escalated (§8.3). In-progress ones stay put; the board still
 *   shows them overdue from resolve-by. Concerns on a freed slot do not escalate.
 */
export function tickTo(state: AppState, to: ISO): AppState {
  if (toMs(to) < toMs(state.clock.now)) return state;
  const t = toMs(to);

  let slotsChanged = false;
  const slots = state.slots.map((s) => {
    if (s.status !== 'scheduled' && s.status !== 'arrived' && s.status !== 'in_progress') return s;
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
export const simJump: Reducer<'sim.jump'> = (state, a) => ({
  state: tickTo(state, jumpTarget(state.clock.now, a.to, undefined)),
});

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
      scenario: { name: a.scenario, mode: a.mode },
    },
  };
};
