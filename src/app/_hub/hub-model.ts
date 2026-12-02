/**
 * Pure view model for the demo hub (`/`): what the live summary, the "next beat" line
 * and the scenario picker show. No React, so it is unit-tested in hub-model.test.ts.
 */
import { fmtTime, localDate } from '@/lib/format';
import type { AppState } from '@/lib/types';

/** Presenter mode scales every rem-based size on the hub by setting the root font size (#19). */
// 16 px → 17 px: the largest step that still fits the hub at 1280×720 without scrolling (§13).
export const PRESENT_ROOT_FONT_SIZE = '106.25%';

/** Power states that count as resting on the hub: the scanner is going into, in, or coming out of a nap. */
const RESTING = new Set<AppState['scanners'][number]['power']['state']>(['entering', 'napping', 'waking']);

export type SummaryKey = 'resting' | 'concerns' | 'decisions' | 'version';
export interface SummaryItem { key: SummaryKey; label: string; value: string }

/** Scanners whose power state is entering, napping or waking. */
export function restingScannerCount(state: AppState): number {
  return state.scanners.filter((s) => RESTING.has(s.power.state)).length;
}

/** The hub's live summary tiles. Presenter mode leaves out the dev-only "State version" tile. */
export function liveSummaryItems(state: AppState, present: boolean): SummaryItem[] {
  const open = state.concerns.filter((c) => c.status !== 'resolved');
  const blockers = open.filter((c) => c.severity === 'blocker').length;
  const decisions = state.gapDecisions.filter((g) => g.status === 'open').length;
  const items: SummaryItem[] = [
    { key: 'resting', label: 'Resting (entering, napping or waking)', value: `${restingScannerCount(state)} of ${state.scanners.length}` },
    { key: 'concerns', label: 'Open concerns', value: `${open.length}${blockers ? ` (${blockers} blocker${blockers > 1 ? 's' : ''})` : ''}` },
    { key: 'decisions', label: 'Fill-or-nap decisions open', value: String(decisions) },
  ];
  if (!present) items.push({ key: 'version', label: 'State version', value: String(state.version) });
  return items;
}

export interface NextBeat { time: string; label: string; yourClick: boolean }

/**
 * The next scripted beat for the hub, from `state.scenario.next`. `yourClick` is true for a
 * staff beat in interactive mode: the clock stops there and the presenter does the click.
 */
export function nextBeat(state: AppState): NextBeat | undefined {
  const sc = state.scenario;
  if (!sc?.next) return undefined;
  return { time: fmtTime(sc.next.at), label: sc.next.label, yourClick: sc.mode === 'interactive' && sc.next.staff };
}

export interface DayBriefView { time: string; lines: string[]; sourceLabel: 'AI' | 'Template' }

/**
 * Today's day brief for the hub (§10, stored at 6:30 AM by src/server/day-brief.ts), or
 * undefined before it exists. A brief from an earlier sim day is not shown. The tag follows
 * `brief.source`: 'fallback' is the template, 'llm' and 'cache' are AI (as on /impact).
 */
export function dayBriefView(state: AppState): DayBriefView | undefined {
  const b = state.brief;
  if (!b || localDate(b.at) !== localDate(state.clock.now)) return undefined;
  return { time: fmtTime(b.at), lines: b.lines.slice(0, 5), sourceLabel: b.source === 'fallback' ? 'Template' : 'AI' };
}

/**
 * The scenario picker starts on the scenario that is running, else on the demo day, so a
 * presenter who opens the hub and presses Reset gets the scripted day. The pick then
 * survives resets (SimControls is not remounted).
 */
export function initialScenarioPick(state: AppState): string {
  return state.scenario?.name ?? 'a-day-at-lakeside';
}
