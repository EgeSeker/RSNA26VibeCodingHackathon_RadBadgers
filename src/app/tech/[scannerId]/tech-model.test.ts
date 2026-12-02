import { describe, expect, it } from 'vitest';
import type { AppState } from '@/lib/types';
import { MARCUS_TEXT, MARCUS_TOKEN, advanceTo, apply, seedAt } from '@/server/test-helpers';
import { consoleView, nextPatient, prepChecklist, savedSoFarKwh } from './tech-model';

const scanner = (s: AppState, id: string) => s.scanners.find((x) => x.id === id)!;

function marcusWithComfortPlan(): AppState {
  let s = apply(seedAt('11:05'), { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT }, 'patient').state;
  const c = s.concerns.find((x) => x.slotId === 'slot-marcus' && x.status !== 'resolved')!;
  s = advanceTo(s, '11:20');
  return apply(s, {
    type: 'concern.resolve', concernId: c.id, outcome: 'plan_in_place', note: 'Comfort plan agreed.', extraSetupMin: 10, by: 'Dana K.',
  }, 'Dana K.').state;
}

describe('tech console', () => {
  it('L6: Marcus heads-up shows the comfort plan', () => {
    const s = advanceTo(marcusWithComfortPlan(), '13:50');
    const next = nextPatient(s, 'MR-2', s.clock.now)!;
    expect(next.slot.id).toBe('slot-marcus');
    expect(next.patient?.displayName).toBe('Marcus B.');
    expect(next.openConcerns).toBe(0);
    expect(prepChecklist(s, 'slot-marcus')).toEqual([
      { id: expect.any(String), text: 'Comfort plan: allow 10 extra minutes', by: 'Dana K.' },
    ]);
  });

  it('MR-2 at 12:20 shows the offered T2 card; accepting it makes the counter tick', () => {
    let s = advanceTo(marcusWithComfortPlan(), '12:20');
    const view = consoleView(s, scanner(s, 'MR-2'), s.clock.now);
    expect(view.kind).toBe('nap');
    if (view.kind !== 'nap') return;
    expect(view.nap).toMatchObject({ id: 'nap-MR-2-slot-marcus', status: 'offered' });
    s = apply(s, { type: 'nap.accept', napId: view.nap.id }, 'Omar F.').state;
    s = advanceTo(s, '12:50');
    const nap = s.naps.find((n) => n.id === view.nap.id)!;
    expect(nap.status).toBe('napping');
    // (16.0 − 7.4) kW × 28 min / 60 = 4.013 kWh
    expect(savedSoFarKwh(nap, scanner(s, 'MR-2'), s.clock.now)).toBeCloseTo(4.013, 2);
  });

  it('a gap whose nap the day brief vetoed shows "Removed by the day brief" until the gap ends', () => {
    const napId = 'nap-MR-1-MR-1-1201-1300';
    let s = apply(seedAt('06:30'), { type: 'nap.veto', napId, mode: 'veto', reason: 'The exam before may run long.' }, 'ai').state;
    for (const t of ['11:50', '12:10', '12:59']) {
      s = advanceTo(s, t);
      const view = consoleView(s, scanner(s, 'MR-1'), s.clock.now);
      expect(view.kind, t).toBe('vetoed');
      if (view.kind === 'vetoed') expect(view).toMatchObject({ nap: { id: napId }, gapEnd: '2026-12-01T13:00:00-06:00' });
    }
    s = advanceTo(s, '13:05');
    expect(consoleView(s, scanner(s, 'MR-1'), s.clock.now).kind).not.toBe('vetoed');
  });

  it('CT-ED is always ready: no card, a calm explanation instead (T7)', () => {
    const s = seedAt('10:00');
    const view = consoleView(s, scanner(s, 'CT-ED'), s.clock.now);
    expect(['why_not', 'always_ready']).toContain(view.kind);
    if (view.kind === 'why_not') expect(view.refusal.code).toBe('always_ready');
  });
});
