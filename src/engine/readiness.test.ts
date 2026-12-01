import { describe, expect, it } from 'vitest';
import type { Concern, Slot } from '../lib/types.ts';
import { loadSeed } from '../server/seed.ts';
import { apply, at, ELENA_TEXT, ELENA_TOKEN, MARCUS_TEXT, MARCUS_TOKEN, seedAt } from '../server/test-helpers.ts';
import { blockedSlotHint, isOverdue, readinessBySlot, slotReadiness } from './readiness.ts';

const slot: Pick<Slot, 'id' | 'kind' | 'priority' | 'patientId'> = { id: 's1', kind: 'exam', priority: 'routine', patientId: 'p1' };
const NOW = '2026-12-01T09:00:00-06:00';
type C = Pick<Concern, 'slotId' | 'status' | 'severity' | 'resolveBy'>;
const concern = (over: Partial<C> = {}): C => ({
  slotId: 's1', status: 'new', severity: 'needs_action', resolveBy: '2026-12-01T10:00:00-06:00', ...over,
});
const opened = { linkOpenedAt: '2026-11-30T12:00:00-06:00' };

describe('slotReadiness (§8.4)', () => {
  it('ready: link opened, no open concerns (resolved ones do not count)', () => {
    expect(slotReadiness({ slot, concerns: [], patient: opened }, NOW)).toBe('ready');
    expect(slotReadiness({ slot, concerns: [concern({ status: 'resolved', severity: 'blocker' })], patient: opened }, NOW)).toBe('ready');
  });

  it('attention: open concerns, no blocker', () => {
    expect(slotReadiness({ slot, concerns: [concern(), concern({ severity: 'info' })], patient: opened }, NOW)).toBe('attention');
  });

  it('blocked: an open blocker', () => {
    expect(slotReadiness({ slot, concerns: [concern(), concern({ severity: 'blocker', status: 'in_progress' })], patient: opened }, NOW)).toBe('blocked');
  });

  it('overdue: any open concern at or past resolve-by beats blocked', () => {
    const late = concern({ resolveBy: NOW });
    expect(isOverdue(late, NOW)).toBe(true);
    expect(slotReadiness({ slot, concerns: [late, concern({ severity: 'blocker' })], patient: opened }, NOW)).toBe('overdue');
    expect(slotReadiness({ slot, concerns: [{ ...late, status: 'resolved' }], patient: opened }, NOW)).toBe('ready');
  });

  it('no_response: never opened the link and nothing open; never shown as ready', () => {
    expect(slotReadiness({ slot, concerns: [], patient: {} }, NOW)).toBe('no_response');
    expect(slotReadiness({ slot, concerns: [concern()], patient: {} }, NOW)).toBe('attention');
  });

  it('no link is sent for ED (alwaysReady) or STAT slots, so they never show no_response', () => {
    expect(slotReadiness({ slot, concerns: [], patient: {}, scanner: { alwaysReady: true } }, NOW)).toBe('ready');
    expect(slotReadiness({ slot: { ...slot, priority: 'stat' }, concerns: [], patient: {} }, NOW)).toBe('ready');
  });

  it('ignores other slots and treats QA, service and patient-less slots as ready', () => {
    expect(slotReadiness({ slot, concerns: [concern({ slotId: 'other', severity: 'blocker' })], patient: opened }, NOW)).toBe('ready');
    expect(slotReadiness({ slot: { ...slot, kind: 'qa', patientId: undefined }, concerns: [], patient: undefined }, NOW)).toBe('ready');
  });
});

describe('blockedSlotHint (L5)', () => {
  it("gives the slot length and the earliest open blocker's resolve-by", () => {
    const s = { id: 's1', start: '2026-12-01T10:30:00-06:00', end: '2026-12-01T11:15:00-06:00' };
    expect(blockedSlotHint(s, [concern()])).toBeUndefined();
    expect(blockedSlotHint(s, [
      concern({ severity: 'blocker', resolveBy: '2026-12-01T08:45:00-06:00' }),
      concern({ severity: 'blocker', resolveBy: '2026-12-01T08:30:00-06:00' }),
      concern({ severity: 'blocker', resolveBy: '2026-12-01T08:00:00-06:00', status: 'resolved' }),
    ])).toEqual({ gapMin: 45, clearBy: '2026-12-01T08:30:00-06:00' });
  });
});

describe('readinessBySlot on the demo seed and scenario', () => {
  it('covers every slot; never-opened links show no_response', () => {
    const state = loadSeed();
    const r = readinessBySlot(state, state.clock.now);
    expect(Object.keys(r)).toHaveLength(state.slots.length);
    expect(r['slot-elena']).toBe('no_response');   // Elena has not opened her link yet
    expect(r['slot-marcus']).toBe('ready');        // Marcus opened his link on Nov 29
  });

  it('Elena turns blocked at 7:40 (resolve-by 8:30), Marcus attention at 11:05, then ready after resolve', () => {
    let s = seedAt('07:40');
    s = apply(s, { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    expect(readinessBySlot(s, at('07:40'))['slot-elena']).toBe('blocked');
    expect(blockedSlotHint(s.slots.find((x) => x.id === 'slot-elena')!, s.concerns)).toEqual({ gapMin: 45, clearBy: at('08:30') });
    expect(readinessBySlot(s, at('08:30'))['slot-elena']).toBe('overdue');

    s = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT, language: 'en' }, 'patient').state;
    expect(readinessBySlot(s, s.clock.now)['slot-marcus']).toBe('attention');
    const c = s.concerns.find((x) => x.slotId === 'slot-marcus')!;
    s = apply(s, { type: 'concern.resolve', concernId: c.id, outcome: 'plan_in_place', extraSetupMin: 10, by: 'Dana K.' }, 'Dana K.').state;
    expect(readinessBySlot(s, s.clock.now)['slot-marcus']).toBe('ready');
  });
});
