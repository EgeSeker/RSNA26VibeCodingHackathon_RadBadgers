/**
 * Hook points the integrator fills in, kept on globalThis so dev hot reload and
 * separate route bundles see the same registration.
 *
 * nextEventTime: the scenario runner (src/server/scenario.ts)
 * registers a provider that returns the sim time of its next scripted event.
 * The clock loop and `sim.jump` clamp to it, so time never jumps past an event.
 */
import type { ISO } from '@/lib/types';

type NextEventProvider = () => ISO | undefined;

const g = globalThis as unknown as { __scanreadyNextEvent?: NextEventProvider };

export function setNextEventProvider(fn: NextEventProvider | undefined): void {
  g.__scanreadyNextEvent = fn;
}

/** Sim time of the next scripted event, or undefined when no scenario is playing. */
export function nextEventTime(): ISO | undefined {
  try {
    return g.__scanreadyNextEvent?.();
  } catch {
    return undefined;
  }
}
