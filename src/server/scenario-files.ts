/**
 * Scenario files (CLAUDE.md §11): data/scenarios/*.json, parsed with zod.
 * Pure data, no store access, so both the sim.reset reducer (scenario setup)
 * and the runner (src/server/scenario.ts) can import it without a cycle.
 *
 * Files are imported statically so they are bundled into the production build.
 * To add a scenario: drop the JSON in data/scenarios/ and add it to FILES.
 *
 * Event format:
 *   { "at": "HH:mm", "actor": "Kim L." | "patient" | …, "staff": true|false,
 *     "p1"?: true, "label": "…", "action"?: { …an Action, with symbolic refs… } }
 * - `staff: true` events are not dispatched in interactive mode (the presenter clicks
 *   them); they still stop the clock and "Next event" there, and pause the clock.
 * - `p1: true` events need a P1 feature that is not built yet and are always skipped.
 * - An event without `action` is a marker: it does nothing, but the clock and
 *   "Next event" stop there.
 * - Symbolic refs (resolved by the runner at fire time, see scenario.ts):
 *   { "$token": { "patientId" } } · { "$concern": { "patientId", "category" } } ·
 *   { "$nap": { "scannerId", "nextSlotId"?, "kind"?, "at"?: "current" } } ·
 *   { "$gapDecision": { "freedSlotId" } } · { "$time": "HH:mm" | "YYYY-MM-DD HH:mm" }
 *
 * Optional `setup` changes the seed when the scenario is reset (server only, through
 * the sim.reset reducer, so it is still a dispatched action):
 *   "standby": [patientIds]  keep only these standby entries ([] = empty list).
 */
import { z } from 'zod';
import { atLocal, toMs } from '@/lib/format';
import type { ISO } from '@/lib/types';
import lakeside from '../../data/scenarios/a-day-at-lakeside.json';
import noStandby from '../../data/scenarios/no-standby.json';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const ScenarioEventSchema = z.object({
  at: z.string().regex(HHMM, 'at must be HH:mm'),
  actor: z.string().trim().min(1).max(40),
  staff: z.boolean().default(false),
  p1: z.boolean().optional(),
  label: z.string().min(1).max(200),
  action: z.record(z.string(), z.unknown()).optional(),
});

export const ScenarioSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(1000).default(''),
  setup: z.object({ standby: z.array(z.string()).optional() }).optional(),
  events: z.array(ScenarioEventSchema),
}).refine((s) => s.events.every((e, i) => i === 0 || s.events[i - 1].at <= e.at), {
  message: 'events must be in time order', path: ['events'],
});

export type ScenarioEvent = z.infer<typeof ScenarioEventSchema>;
export type Scenario = z.infer<typeof ScenarioSchema>;

const FILES: Record<string, unknown> = {
  'a-day-at-lakeside': lakeside,
  'no-standby': noStandby,
};

export const SCENARIO_NAMES = Object.keys(FILES);

const cache = new Map<string, Scenario>();

const beatCache = new Map<string, { atMs: number; beat: { at: ISO; label: string; staff: boolean } }[]>();

/**
 * The next scripted beat after `now` (`p1` events never play), for `state.scenario.next`.
 * The runner fires every event at or before now after each dispatch, so the first event
 * strictly after now is the next one. Staff beats are included in both modes: in
 * interactive mode they are where the presenter clicks.
 */
export function nextScenarioEvent(
  name: string, date: string, now: ISO, mode: 'autoplay' | 'interactive' = 'autoplay',
): { at: ISO; label: string; staff: boolean } | undefined {
  const key = `${name} ${date}`;
  let beats = beatCache.get(key);
  if (!beats) {
    const scenario = getScenario(name);
    if (!scenario) return undefined;
    beats = scenario.events.filter((ev) => !ev.p1).map((ev) => {
      const at = atLocal(date, ev.at);
      return { atMs: toMs(at), beat: { at, label: ev.label, staff: ev.staff } };
    });
    beatCache.set(key, beats);
  }
  const nowMs = toMs(now);
  // Interactive: while the clock waits on staff beats due now, name them (all of them)
  // so the presenter knows which clicks to make.
  if (mode === 'interactive') {
    const due = beats.filter((b) => b.beat.staff && b.atMs === nowMs);
    if (due.length) return { at: due[0].beat.at, label: due.map((b) => b.beat.label).join(' · '), staff: true };
  }
  return beats.find((b) => b.atMs > nowMs)?.beat;
}


/** The parsed scenario, or undefined for an unknown name. Throws if the file is malformed. */
export function getScenario(name: string): Scenario | undefined {
  if (!(name in FILES)) return undefined;
  let s = cache.get(name);
  if (!s) {
    s = ScenarioSchema.parse(FILES[name]);
    if (s.name !== name) throw new Error(`Scenario file ${name}.json has name "${s.name}"`);
    cache.set(name, s);
  }
  return s;
}
