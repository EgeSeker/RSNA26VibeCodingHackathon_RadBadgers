/**
 * Day brief, template version (CLAUDE.md §10, §11 "6:30 AM Day brief"). Workstream D.
 * Pure and client-safe. At most five plain lines from the engine's plan and the open concerns;
 * every time and kWh comes from state (the engine), never from a model. The AI version may only
 * veto a nap or make it shallower (`nap.veto`); it never adds or deepens one, and it falls back
 * to these lines.
 *
 * Store it with the server-only action `ai.brief` (src/server code, e.g. at the scenario's 6:30
 * marker); `source: 'fallback'` marks it as the template.
 */
import { fmtKwh, fmtTime, toMs } from '../lib/format.ts';
import type { AppState, DayBrief, Nap } from '../lib/types.ts';
import { dateOf } from '../engine/time.ts';

const OPEN = new Set(['new', 'triaged', 'assigned', 'in_progress', 'escalated']);
const PLANNED = new Set<Nap['status']>(['planned', 'offered', 'accepted']);
const RESTING = new Set<Nap['status']>(['napping', 'waking']);

const list = (ids: string[]) =>
  ids.length <= 1 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
const uniq = (xs: string[]) => [...new Set(xs)];

export function templateBrief(state: AppState): DayBrief {
  const now = state.clock.now;
  const today = dateOf(now);
  const lines: string[] = [];

  // 1. Daytime naps the engine plans for today (projected, not saved).
  const dayNaps = state.naps.filter((n) => n.kind === 'gap' && PLANNED.has(n.status) && dateOf(n.gapStart) === today);
  if (dayNaps.length) {
    const kwh = dayNaps.reduce((s, n) => s + n.projectedKwh, 0);
    const ids = uniq(dayNaps.map((n) => n.scannerId));
    lines.push(`PowerNap plans ${dayNaps.length} ${dayNaps.length === 1 ? 'nap' : 'naps'} today on ${list(ids)}, about ${fmtKwh(kwh)} if every card is taken.`);
  } else {
    lines.push('No daytime naps are planned yet. Gaps are re-checked after every change to the schedule.');
  }

  // 2. Scanners still resting from last night, and when each is ready.
  const waking = state.naps
    .filter((n) => n.kind === 'overnight' && RESTING.has(n.status) && toMs(n.readyAt) > toMs(now))
    .sort((a, b) => toMs(a.readyAt) - toMs(b.readyAt) || a.scannerId.localeCompare(b.scannerId));
  if (waking.length) {
    lines.push(`Waking from overnight rest: ${waking.map((n) => `${n.scannerId} ready ${fmtTime(n.readyAt)}`).join(', ')}.`);
  }

  // 3. Always-ready scanners (the ED CT) never nap.
  const always = state.scanners.filter((s) => s.alwaysReady).map((s) => s.id);
  if (always.length) lines.push(`${list(always)} ${always.length === 1 ? 'stays' : 'stay'} always ready and never ${always.length === 1 ? 'naps' : 'nap'}.`);

  // 4. Open patient concerns on today's exams.
  const todaySlots = new Set(state.slots.filter((s) => dateOf(s.start) === today).map((s) => s.id));
  const open = state.concerns.filter((c) => todaySlots.has(c.slotId) && OPEN.has(c.status));
  if (open.length) {
    const blockers = open.filter((c) => c.severity === 'blocker').length;
    const first = open.reduce((a, b) => (toMs(b.resolveBy) < toMs(a.resolveBy) ? b : a));
    lines.push(`${open.length} open patient ${open.length === 1 ? 'concern' : 'concerns'} on today’s exams${blockers ? `, ${blockers} ${blockers === 1 ? 'blocker' : 'blockers'}` : ''}; the first is due by ${fmtTime(first.resolveBy)}.`);
  } else {
    lines.push('No open patient concerns on today’s exams.');
  }

  // 5. Lower confidence (L3), else the fleet rule.
  const shaky = uniq(dayNaps.filter((n) => n.confidence !== 'high').map((n) => n.scannerId));
  lines.push(shaky.length
    ? `Lower confidence on ${list(shaky)}: the exam before may run long, so check the card before accepting.`
    : 'During opening hours at least one MRI and one CT besides the ED CT stay out of power-save.');

  return { lines: lines.slice(0, 5), source: 'fallback', at: now };
}
