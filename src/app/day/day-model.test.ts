import { describe, expect, it } from 'vitest';
import type { AppState } from '@/lib/types';
import { ELENA_TEXT, ELENA_TOKEN, MARCUS_TEXT, MARCUS_TOKEN, advanceTo, apply, seedAt } from '@/server/test-helpers';
import { vetoSentences } from '@/components/shared/nap-copy';
import { dayLanes, dayWindow, hourTicks, pct } from './day-model';

const lane = (s: AppState, id: string) => dayLanes(s, s.clock.now).find((l) => l.scanner.id === id)!;
const marcusNap = (s: AppState) => lane(s, 'MR-2').naps.find((n) => n.nap.id === 'nap-MR-2-slot-marcus')!;

describe('day board model', () => {
  it('window 6 AM–8 PM with hour ticks', () => {
    const w = dayWindow(seedAt('09:00').clock.now);
    expect(pct(w, '2026-12-01T06:00:00-06:00')).toBe(0);
    expect(pct(w, '2026-12-01T13:00:00-06:00')).toBe(50);
    expect(pct(w, '2026-12-01T22:00:00-06:00')).toBe(100);
    const ticks = hourTicks(w);
    expect(ticks[0]).toEqual({ left: 0, label: '6 AM' });
    expect(ticks.at(-1)).toEqual({ left: 100, label: '8 PM' });
  });

  it('L2: the MR-2 lunch nap moves from ready 1:55 PM to 1:45 PM when the comfort plan is added', () => {
    let s = seedAt('11:05');
    const before = marcusNap(s);
    expect(before.readyLabel).toBe('Ready 1:55 PM');
    expect(before.tentative).toBe(true);

    s = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT }, 'patient').state;
    const c = s.concerns.find((x) => x.slotId === 'slot-marcus' && x.status !== 'resolved')!;
    s = advanceTo(s, '11:20');
    s = apply(s, {
      type: 'concern.resolve', concernId: c.id, outcome: 'plan_in_place', note: 'Comfort plan agreed.', extraSetupMin: 10, by: 'Dana K.',
    }, 'Dana K.').state;
    const after = marcusNap(s);
    expect(after.readyLabel).toBe('Ready 1:45 PM · 10 min earlier');
    expect(after.readyLeft).toBeLessThan(before.readyLeft);
    expect(after.wakeLeft).toBeLessThan(before.wakeLeft);
  });

  it('L5: Elena\'s blocked slot is hatched with "becomes a 45-min gap if not cleared by 8:30 AM"', () => {
    const s = apply(seedAt('07:40'), { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    const bar = lane(s, 'MR-2').slots.find((b) => b.slot.id === 'slot-elena')!;
    expect(bar.readiness).toBe('blocked');
    expect(bar.hint).toBe('Becomes a 45-min gap if not cleared by 8:30 AM');
  });

  it('no markers for the always-ready ED CT, and no naps there', () => {
    const l = lane(seedAt('12:00'), 'CT-ED');
    expect(l.naps).toEqual([]);
    expect(l.whyNot).toEqual([]);
  });

  it('a nap the day brief vetoed leaves a "Why not?" marker on its gap, from reason codes (§13)', () => {
    const napId = 'nap-MR-1-MR-1-1201-1300';
    let s = seedAt('06:30');
    expect(s.naps.find((n) => n.id === napId)?.status).toBe('planned');
    expect(lane(s, 'MR-1').whyNot.some((m) => m.code === 'brief_veto')).toBe(false);
    s = apply(s, { type: 'nap.veto', napId, mode: 'veto', reason: 'The exam before may run long.' }, 'ai').state;

    for (const t of ['06:30', '11:50', '12:10']) {
      s = advanceTo(s, t);
      const l = lane(s, 'MR-1');
      expect(l.naps.some((n) => n.nap.id === napId)).toBe(false);
      const mark = l.whyNot.find((m) => m.code === 'brief_veto');
      expect(mark, t).toBeDefined();
      if (mark?.code !== 'brief_veto') return;
      expect(mark.nap.id).toBe(napId);
      expect(mark.gapEnd).toBe('2026-12-01T13:00:00-06:00');
      expect(mark.width).toBeGreaterThan(0);
      expect(vetoSentences(mark.nap, l.scanner)).toEqual([
        'Removed by the day brief', 'The patient before may run long (open comfort, pain or transfer concern)',
      ]);
    }
  });

  it('drops the veto marker once the exam after the gap is cancelled (the engine plans the new gap)', () => {
    const napId = 'nap-MR-1-MR-1-1201-1300';
    let s = apply(seedAt('06:30'), { type: 'nap.veto', napId, mode: 'veto', reason: 'x' }, 'ai').state;
    s = apply(s, { type: 'slot.cancel', slotId: 'MR-1-1201-1300' }, 'Kim S.').state;
    expect(lane(s, 'MR-1').whyNot.some((m) => m.code === 'brief_veto')).toBe(false);
  });
});

describe('summary cards', () => {
  it('Needs action: Elena blocked at 7:40 AM, clear by 8:30 AM, before any power-save offer', async () => {
    const { dayActions } = await import('./day-model');
    const s = apply(seedAt('07:40'), { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    const elena = dayActions(s, s.clock.now).find((a) => a.key === 'slot-elena')!;
    expect(elena).toMatchObject({ kind: 'blocked', title: 'Elena M.', detail: 'MRI 2 · 10:30 AM · clear by 8:30 AM' });
    const kinds = dayActions(s, s.clock.now).map((a) => a.kind);
    const lastPatient = Math.max(...kinds.map((k, i) => (['overdue', 'blocked', 'attention'].includes(k) ? i : -1)));
    const firstOffer = kinds.indexOf('nap_offer');
    if (firstOffer >= 0) expect(firstOffer).toBeGreaterThan(lastPatient);
  });

  it('Resting now and Next power-save after Marcus\'s comfort plan', async () => {
    const { nextNaps, restingNow } = await import('./day-model');
    let s = apply(seedAt('11:05'), { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT }, 'patient').state;
    const c = s.concerns.find((x) => x.slotId === 'slot-marcus' && x.status !== 'resolved')!;
    s = advanceTo(s, '11:20');
    s = apply(s, { type: 'concern.resolve', concernId: c.id, outcome: 'plan_in_place', note: '', extraSetupMin: 10, by: 'Dana K.' }, 'Dana K.').state;
    const mr2 = nextNaps(s, s.clock.now, 10).find((n) => n.nap.id === 'nap-MR-2-slot-marcus')!;
    expect(mr2).toMatchObject({ name: 'MRI 2', earlierMin: 10 });
    s = advanceTo(s, '12:20');
    s = apply(s, { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }, 'Omar F.').state;
    s = advanceTo(s, '12:50');
    expect(restingNow(s)).toContainEqual({ scannerId: 'MR-2', name: 'MRI 2', state: 'Standby', readyAt: '2026-12-01T13:45:00-06:00' });
  });
});
