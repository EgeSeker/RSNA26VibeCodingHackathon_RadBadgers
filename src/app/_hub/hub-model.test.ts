/** Hub view model: #19 (presenter mode, resting count) and #21 (scenario picker, next beat). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import seedJson from '../../../data/seed.json';
import { fmtTime } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { initialScenarioPick, liveSummaryItems, nextBeat, restingScannerCount } from './hub-model';

const seed = seedJson as unknown as AppState;
const at = (hhmm: string) => `2026-12-01T${hhmm}:00-06:00`;

function withPower(states: Record<string, AppState['scanners'][number]['power']['state']>): AppState {
  return {
    ...seed,
    scanners: seed.scanners.map((s) => (states[s.id] ? { ...s, power: { ...s.power, state: states[s.id] } } : s)),
  };
}

describe('hub live summary (#19)', () => {
  it('counts entering, napping and waking scanners as resting, from power state alone', () => {
    const s = withPower({ 'MR-1': 'waking', 'MR-2': 'entering', 'MR-3': 'napping', 'CT-1': 'ready', 'CT-2': 'scanning', 'CT-ED': 'ready' });
    expect(restingScannerCount(s)).toBe(3);
    const resting = liveSummaryItems(s, false).find((i) => i.key === 'resting')!;
    expect(resting).toEqual({ key: 'resting', label: 'Resting (entering, napping or waking)', value: '3 of 6' });
  });

  it('a woken scanner is not resting even if its nap record is still waking', () => {
    const s = withPower({ 'MR-1': 'ready', 'MR-2': 'ready', 'MR-3': 'ready', 'CT-1': 'ready', 'CT-2': 'ready' });
    expect(restingScannerCount({ ...s, naps: s.naps.map((n) => ({ ...n, status: 'waking' as const })) })).toBe(0);
  });

  it('hides the dev-only State version tile in presenter mode', () => {
    expect(liveSummaryItems(seed, false).map((i) => i.key)).toEqual(['resting', 'concerns', 'decisions', 'version']);
    expect(liveSummaryItems(seed, true).map((i) => i.key)).toEqual(['resting', 'concerns', 'decisions']);
  });

  it('scales the whole hub in presenter mode through the root font size, not a class on <main>', () => {
    const hub = readFileSync(join(import.meta.dirname, 'hub.tsx'), 'utf8');
    expect(hub).toContain('PRESENT_ROOT_FONT_SIZE');
    expect(hub).not.toMatch(/present \? 'text-lg'/);
  });
});

describe('hub scenario picker and next beat (#21)', () => {
  it('starts the picker on the running scenario, or None when nothing runs', () => {
    expect(initialScenarioPick(seed)).toBe('a-day-at-lakeside');
    expect(initialScenarioPick({ ...seed, scenario: { name: 'no-standby', mode: 'interactive' } })).toBe('no-standby');
  });

  it('does not remount SimControls when the scenario changes, so the last pick survives a reset', () => {
    const hub = readFileSync(join(import.meta.dirname, 'hub.tsx'), 'utf8');
    expect(hub).not.toMatch(/<SimControls[^>]*\bkey=/);
    const controls = readFileSync(join(import.meta.dirname, 'sim-controls.tsx'), 'utf8');
    expect(controls).toContain('initialScenarioPick(state)');
  });

  it('shows the next beat, marked as the presenter\'s click only for staff beats in interactive mode', () => {
    expect(nextBeat(seed)).toBeUndefined();
    const next = { at: at('07:48'), label: 'Scheduler books the interpreter', staff: true };
    expect(nextBeat({ ...seed, scenario: { name: 'a-day-at-lakeside', mode: 'interactive', next } }))
      .toEqual({ time: fmtTime(at('07:48')), label: 'Scheduler books the interpreter', yourClick: true });
    expect(nextBeat({ ...seed, scenario: { name: 'a-day-at-lakeside', mode: 'autoplay', next } })!.yourClick).toBe(false);
    expect(nextBeat({ ...seed, scenario: { name: 'a-day-at-lakeside', mode: 'interactive', next: { ...next, staff: false } } })!.yourClick).toBe(false);
  });
});
