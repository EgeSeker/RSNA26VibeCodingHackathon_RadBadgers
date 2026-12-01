/** Schedule, fill-or-nap, add-on and nap decisions. */
import { describe, expect, it } from 'vitest';
import type { AppState, Nap } from '@/lib/types';
import { addMinutes } from '@/lib/format';
import { recompute } from './recompute';
import { tickTo } from './reducers/sim';
import { MARCUS_TEXT, MARCUS_TOKEN, advanceTo, apply, at, seedAt } from './test-helpers';

/** Elena's slot freed at 8:20 (as in the scenario), then the clock at `hhmm`. */
function elenaFreed(hhmm = '08:26'): AppState {
  let s = seedAt('08:20');
  s = apply(s, { type: 'slot.move', slotId: 'slot-elena' }).state;
  return advanceTo(s, hhmm);
}

describe('slot.backfill', () => {
  it("creates Priya's slot at 10:50 AM (8:26 + 130 min notice + 10 min prep, 5-min grid) and removes her from standby", () => {
    const s = elenaFreed('08:26');
    const r = apply(s, { type: 'slot.backfill', gapDecisionId: 'gd-slot-elena', patientId: 'pt-priya' }, 'Kim L.');
    expect(r.result).toEqual({ slotId: 'slot-elena-bf', gapDecisionId: 'gd-slot-elena' });
    expect(r.state.slots.find((x) => x.id === 'slot-elena-bf')).toMatchObject({
      scannerId: 'MR-2', patientId: 'pt-priya', start: at('10:50'), end: at('11:15'),
      status: 'scheduled', backfilledFrom: 'slot-elena', exam: { name: 'MRI brain', contrast: false },
    });
    expect(r.state.standby.some((e) => e.patientId === 'pt-priya')).toBe(false);
    expect(r.state.gapDecisions[0]).toMatchObject({ status: 'filled', decidedBy: 'Kim L.' });
  });

  it('ignores a stale requested start and keeps a later one that fits', () => {
    const s = elenaFreed('08:26');
    const stale = apply(s, { type: 'slot.backfill', gapDecisionId: 'gd-slot-elena', patientId: 'pt-priya', start: at('10:40') });
    expect(stale.state.slots.find((x) => x.id === 'slot-elena-bf')!.start).toBe(at('10:50'));
    const later = apply(s, { type: 'slot.backfill', gapDecisionId: 'gd-slot-elena', patientId: 'pt-priya', start: at('11:00') });
    expect(later.state.slots.find((x) => x.id === 'slot-elena-bf')!.start).toBe(at('11:00'));
  });

  it('refuses a standby patient who no longer fits, and a decided gap', () => {
    const s = elenaFreed('08:26');
    expect(() => apply(s, { type: 'slot.backfill', gapDecisionId: 'gd-slot-elena', patientId: 'pt-sb-grace' }))
      .toThrow(expect.objectContaining({ status: 409 }));
    const released = apply(s, { type: 'gap.release', gapDecisionId: 'gd-slot-elena' }).state;
    expect(released.gapDecisions[0].status).toBe('released_to_nap');
    expect(() => apply(released, { type: 'slot.backfill', gapDecisionId: 'gd-slot-elena', patientId: 'pt-priya' }))
      .toThrow(expect.objectContaining({ status: 409 }));
  });

  it('auto-releases an open decision after FILL_DECISION_TIMEOUT_MIN (10 min)', () => {
    expect(elenaFreed('08:29').gapDecisions[0].status).toBe('open');
    expect(elenaFreed('08:30').gapDecisions[0]).toMatchObject({ status: 'released_to_nap', decidedBy: 'auto' });
  });
});

describe('slot.cancel, slot.move, slot.extend', () => {
  it('a no-show frees the slot and opens a decision', () => {
    const r = apply(seedAt('09:00'), { type: 'slot.cancel', slotId: 'slot-marcus', reason: 'no_show' });
    expect(r.state.slots.find((s) => s.id === 'slot-marcus')!.status).toBe('no_show');
    expect(r.result!.gapDecisionId).toBe('gd-slot-marcus');
    expect(r.state.gapDecisions[0]).toMatchObject({ start: at('12:20'), end: at('15:00') });
  });

  it('move with a target creates the new slot with the same duration', () => {
    const r = apply(seedAt('09:00'), { type: 'slot.move', slotId: 'slot-elena', toScannerId: 'MR-1', toStart: '2026-12-03T09:00:00-06:00' });
    expect(r.result!.slotId).toBe('MR-1-1203-0900');
    expect(r.state.slots.find((s) => s.id === 'MR-1-1203-0900')).toMatchObject({
      patientId: 'pt-elena', start: '2026-12-03T09:00:00-06:00', end: '2026-12-03T09:45:00-06:00', status: 'scheduled',
    });
  });

  it('a slot already freed by a concern outcome can be booked at its new place, once', () => {
    let s = apply(seedAt('08:20'), { type: 'slot.move', slotId: 'slot-elena' }).state;
    const r = apply(s, { type: 'slot.move', slotId: 'slot-elena', toScannerId: 'MR-1', toStart: '2026-12-03T10:30:00-06:00' });
    expect(r.result).toEqual({ slotId: 'MR-1-1203-1030' });
    expect(r.state.gapDecisions).toHaveLength(1);
    s = r.state;
    expect(() => apply(s, { type: 'slot.move', slotId: 'slot-elena', toScannerId: 'MR-1', toStart: '2026-12-03T11:30:00-06:00' }))
      .toThrow(expect.objectContaining({ status: 409 }));
  });

  it('extend moves the end; a finished slot cannot be extended', () => {
    const s = seedAt('07:10');
    const r = apply(s, { type: 'slot.extend', slotId: 'MR-2-1201-0700', minutes: 10 });
    expect(r.state.slots.find((x) => x.id === 'MR-2-1201-0700')!.end).toBe(at('07:55'));
    expect(() => apply(advanceTo(s, '08:00'), { type: 'slot.extend', slotId: 'MR-2-1201-0700', minutes: 5 }))
      .toThrow(expect.objectContaining({ status: 409 }));
  });

  it('unknown slot → 404', () => {
    expect(() => apply(seedAt('09:00'), { type: 'slot.cancel', slotId: 'nope' })).toThrow(expect.objectContaining({ status: 404 }));
  });
});

/** Put a scanner into a nap the way the engine would (status napping + power napping). */
function napping(s: AppState, scannerId: string, lowPowerId: string, readyAt: string): AppState {
  const lp = s.scanners.find((x) => x.id === scannerId)!.lowPower.find((l) => l.id === lowPowerId)!;
  const nap: Nap = {
    id: `nap-${scannerId}-test`, scannerId, lowPowerId, kind: 'gap', gapStart: s.clock.now,
    napStart: s.clock.now, wakeStart: addMinutes(readyAt, -lp.wakeMin), readyAt, projectedKwh: 1, confidence: 'high',
    reasons: ['deepest_saving'], status: 'napping',
  };
  return {
    ...s, naps: [...s.naps, nap],
    scanners: s.scanners.map((x) => (x.id === scannerId ? { ...x, power: { state: 'napping', lowPowerId, since: s.clock.now } } : x)),
  };
}

describe('slot.addon (STAT routing, §7.3)', () => {
  it('12:40 STAT CT goes to CT-2 (ready, free) while CT-1 naps; CT-ED untouched', () => {
    const s = napping(seedAt('12:40'), 'CT-1', 'shutdown', at('13:15'));
    const r = apply(s, { type: 'slot.addon', modality: 'CT', examName: 'CT head', durationMin: 15, priority: 'stat' });
    expect(r.result!.slotId).toBe('addon-1');
    expect(r.state.slots.find((x) => x.id === 'addon-1')).toMatchObject({ scannerId: 'CT-2', start: at('12:40'), end: at('12:55'), priority: 'stat' });
    expect(r.state.naps.find((n) => n.id === 'nap-CT-1-test')!.status).toBe('napping');
  });

  it('with no ready scanner, wakes the napping one with the shortest wake and starts at its ready time', () => {
    // 3T MRI add-on at 12:30: MR-2 is free but napping in standby (20 min wake); MR-3 is busy.
    const s = napping(seedAt('12:30'), 'MR-2', 'standby', at('13:45'));
    const r = apply(s, { type: 'slot.addon', modality: 'MR', examName: 'MRI brain', durationMin: 30, priority: 'stat', needs: ['3T'] });
    const nap = r.state.naps.find((n) => n.id === 'nap-MR-2-test')!;
    expect(nap).toMatchObject({ status: 'waking', wakeStart: at('12:30'), readyAt: at('12:50') });
    expect(nap.reasons).toContain('stat_wake');
    expect(r.state.slots.find((x) => x.id === r.result!.slotId)).toMatchObject({ scannerId: 'MR-2', start: at('12:50') });
  });
});

const isMarcusNap = (n: Nap) => n.id === 'nap-MR-2-slot-marcus';

describe('nap decisions', () => {
  /** The T2 card as offered at 12:20 (replacing the engine's own T1 offer for the same gap). */
  const offered = (s: AppState): AppState => ({
    ...s,
    naps: [...s.naps.filter((n) => n.id !== 'nap-MR-2-slot-marcus'), {
      id: 'nap-MR-2-slot-marcus', scannerId: 'MR-2', lowPowerId: 'standby', kind: 'gap',
      gapStart: at('12:20'), nextSlotId: 'slot-marcus', napStart: at('12:22'), wakeStart: at('13:25'), readyAt: at('13:45'),
      projectedKwh: 9.03, confidence: 'high', reasons: ['deepest_saving', 'extra_setup_10'], status: 'offered', offeredAt: at('12:20'),
    }],
  });

  it('accept keeps the planned nap start when the state can be entered in time, else moves it', () => {
    const s = offered(seedAt('12:20'));
    expect(apply(s, { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }).state.naps.find(isMarcusNap)).toMatchObject({ status: 'accepted', napStart: at('12:22') });
    const late = offered(seedAt('12:23'));
    expect(apply(late, { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }).state.naps.find(isMarcusNap)!.napStart).toBe(at('12:25'));
  });

  it('decline records the reason; wake starts wake-up now', () => {
    const s = offered(seedAt('12:20'));
    expect(apply(s, { type: 'nap.decline', napId: 'nap-MR-2-slot-marcus', reason: 'patient_care' }).state.naps.find(isMarcusNap))
      .toMatchObject({ status: 'declined', declineReason: 'patient_care' });
    let a = apply(s, { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }).state;
    a = advanceTo(a, '13:00');
    expect(apply(a, { type: 'nap.wake', napId: 'nap-MR-2-slot-marcus' }).state.naps.find(isMarcusNap))
      .toMatchObject({ status: 'waking', wakeStart: at('13:00'), readyAt: at('13:20') });
  });

  it('accepting late shortens the projection; Wake now ends woken_early with kWh from actual minutes', () => {
    const late = offered(seedAt('12:23'));
    const acc = apply(late, { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }).state.naps.find(isMarcusNap)!;
    expect(acc.napStart).toBe(at('12:25'));
    expect(acc.projectedKwh).toBeCloseTo((16 - 7.4) * 60 / 60, 3);   // 12:25 → 1:25 PM
    let s = apply(offered(seedAt('12:20')), { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }).state;
    s = advanceTo(s, '13:00');
    s = apply(s, { type: 'nap.wake', napId: 'nap-MR-2-slot-marcus' }).state;
    expect(s.scanners.find((x) => x.id === 'MR-2')!.power.state).toBe('waking');
    s = advanceTo(s, '13:20');
    const done = s.naps.find(isMarcusNap)!;
    expect(done.status).toBe('woken_early');
    expect(done.realizedKwh).toBeCloseTo((16 - 7.4) * 38 / 60, 3);   // 12:22 → 1:00 PM
  });

  it('veto and shallower (day brief): shallower switches to eco, keeps ready time, recomputes kWh', () => {
    const s = offered(seedAt('12:20'));
    const vetoed = apply(s, { type: 'nap.veto', napId: 'nap-MR-2-slot-marcus', mode: 'veto', reason: 'x' }).state.naps.find(isMarcusNap)!;
    expect(vetoed.status).toBe('vetoed');
    expect(vetoed.reasons).toContain('brief_veto');
    const eco = apply(s, { type: 'nap.veto', napId: 'nap-MR-2-slot-marcus', mode: 'shallower', reason: 'x' }).state.naps.find(isMarcusNap)!;
    // eco: enter 1, wake 5 → nap 12:21 to 13:40 = 79 min × (16 − 10) kW / 60 = 7.9 kWh
    expect(eco).toMatchObject({ lowPowerId: 'eco', napStart: at('12:21'), wakeStart: at('13:40'), readyAt: at('13:45'), projectedKwh: 7.9 });
    expect(eco.reasons).toContain('brief_shallower');
  });
});

describe('misc reducers', () => {
  it('prep.adopt adds a tip once; config.set stores an assumption; ai.brief stores the brief', () => {
    let s = seedAt('07:00');
    s = apply(s, { type: 'prep.adopt', tip: 'Tell us if small spaces make you nervous.' }).state;
    s = apply(s, { type: 'prep.adopt', tip: 'Tell us if small spaces make you nervous.' }).state;
    expect(s.prepTips).toEqual(['Tell us if small spaces make you nervous.']);
    s = apply(s, { type: 'config.set', key: 'PREP_LEAD_MIN', value: 12 }).state;
    expect(s.assumptions.PREP_LEAD_MIN).toBe(12);
    s = apply(s, { type: 'ai.brief', brief: { lines: ['MR-1 is waking from standby.'], source: 'fallback', at: at('06:30') } }).state;
    expect(s.brief!.lines).toHaveLength(1);
    // recompute is idempotent at the same sim time.
    expect(recompute(s, s.clock.now)).toEqual(s);
  });
});

// ── Review fixes (#3, #4/#7/#22, #8, #17, #20) ──────────────────────────────

const ctOffer = (s: AppState): Nap => s.naps.find((n) => n.scannerId === 'CT-1' && n.status === 'offered')!;

/** CT-1's 12:00 shutdown nap (T5) accepted at 12:00, clock then at `hhmm`. */
function ct1Accepted(hhmm: string): { state: AppState; napId: string } {
  let s = seedAt('12:00');
  const napId = ctOffer(s).id;
  s = apply(s, { type: 'nap.accept', napId }).state;
  return { state: advanceTo(s, hhmm), napId };
}

describe('slot.move carries resolved concerns (#3)', () => {
  it("moving Marcus's slot keeps his comfort plan's +10 min, so wake is still 10 min earlier", () => {
    let s = seedAt('11:05');
    const sub = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT, language: 'en' }, 'patient');
    const cid = sub.result!.concernIds![0];
    s = apply(sub.state, {
      type: 'concern.resolve', concernId: cid, outcome: 'plan_in_place', note: 'Comfort plan.', extraSetupMin: 10, by: 'Dana K.',
    }).state;
    s = advanceTo(s, '11:30');
    const moved = apply(s, { type: 'slot.move', slotId: 'slot-marcus', toStart: at('13:30') });
    const newId = moved.result!.slotId!;
    s = apply(moved.state, { type: 'gap.release', gapDecisionId: moved.result!.gapDecisionId! }).state;
    expect(s.concerns.find((c) => c.id === cid)!.slotId).toBe(newId);
    const n = s.naps.find((x) => x.scannerId === 'MR-2' && x.nextSlotId === newId)!;
    // 1:30 PM − 10 prep − 10 extra setup − 5 safety = ready 1:05 PM
    expect(n.readyAt).toBe(at('13:05'));
    expect(n.reasons).toContain('extra_setup_10');
  });
});

describe('slot.move and slot.addon refuse impossible bookings (#17)', () => {
  it('slot.move: 409 on an overlap, a past start, or another modality', () => {
    expect(() => apply(seedAt('09:00'), { type: 'slot.move', slotId: 'slot-marcus', toStart: at('10:30') }))
      .toThrow(expect.objectContaining({ status: 409 }));   // slot-elena is 10:30–11:15
    expect(() => apply(seedAt('12:00'), { type: 'slot.move', slotId: 'slot-marcus', toStart: at('11:00') }))
      .toThrow(expect.objectContaining({ status: 409 }));
    expect(() => apply(seedAt('09:00'), { type: 'slot.move', slotId: 'slot-marcus', toScannerId: 'CT-1', toStart: '2026-12-03T09:00:00-06:00' }))
      .toThrow(expect.objectContaining({ status: 409 }));
  });

  it('slot.addon: 409 when the targeted scanner has the wrong modality or does not meet the needs', () => {
    const s = seedAt('12:00');
    expect(() => apply(s, { type: 'slot.addon', modality: 'CT', examName: 'CT head', durationMin: 15, priority: 'stat', scannerId: 'MR-1' }))
      .toThrow(expect.objectContaining({ status: 409 }));
    expect(() => apply(s, { type: 'slot.addon', modality: 'MR', examName: 'MRI brain', durationMin: 30, priority: 'stat', needs: ['3T'], scannerId: 'MR-1' }))
      .toThrow(expect.objectContaining({ status: 409 }));
  });
});

describe('slot.addon uses the real ready time (#4, #7, #22)', () => {
  it('a STAT targeted at CT-1 while it is entering its accepted nap starts at its ready time, and only that nap wakes', () => {
    const { state, napId } = ct1Accepted('12:01');
    expect(state.scanners.find((x) => x.id === 'CT-1')!.power.state).toBe('entering');
    const r = apply(state, { type: 'slot.addon', modality: 'CT', examName: 'CT head', durationMin: 15, priority: 'stat', scannerId: 'CT-1' });
    expect(r.result).toEqual({ slotId: 'addon-1', napId });
    const n = r.state.naps.find((x) => x.id === napId)!;
    expect(n).toMatchObject({ status: 'waking', wakeStart: at('12:01'), readyAt: at('12:16') });
    expect(n.reasons).toContain('stat_wake');
    expect(r.state.slots.find((x) => x.id === 'addon-1')).toMatchObject({ scannerId: 'CT-1', start: at('12:16'), end: at('12:31') });
  });

  it('an untargeted 60-min STAT while CT-1 is entering goes to CT-2, free at 12:10, and CT-1 keeps its nap', () => {
    const { state, napId } = ct1Accepted('12:01');
    const r = apply(state, { type: 'slot.addon', modality: 'CT', examName: 'CT chest', durationMin: 60, priority: 'stat' });
    expect(r.result).toEqual({ slotId: 'addon-1' });
    expect(r.state.slots.find((x) => x.id === 'addon-1')).toMatchObject({ scannerId: 'CT-2', start: at('12:10'), end: at('13:10') });
    expect(r.state.naps.find((x) => x.id === napId)!.reasons).not.toContain('stat_wake');
  });

  it('a 60-min STAT at 12:44 is not pushed to the evening on napping CT-1: it starts on CT-ED at 1:00 PM, and CT-1 is not woken', () => {
    const { state, napId } = ct1Accepted('12:44');
    expect(state.naps.find((x) => x.id === napId)!.status).toBe('napping');
    const r = apply(state, { type: 'slot.addon', modality: 'CT', examName: 'CT chest', durationMin: 60, priority: 'stat' });
    expect(r.state.slots.find((x) => x.id === 'addon-1')).toMatchObject({ scannerId: 'CT-ED', start: at('13:00') });
    expect(r.result!.napId).toBeUndefined();
    expect(r.state.naps.find((x) => x.id === napId)).toMatchObject({ status: 'napping', wakeStart: at('13:00') });
  });
});

describe('nap.accept and nap.wake (#8, #20)', () => {
  it('accept rounds the nap start up to the whole minute and records acceptedAt', () => {
    const s = seedAt('12:00');
    const offer = ctOffer(s);
    expect(offer.napStart).toBe(at('12:03'));
    const onTime = apply(s, { type: 'nap.accept', napId: offer.id }).state.naps.find((n) => n.id === offer.id)!;
    expect(onTime).toMatchObject({ status: 'accepted', napStart: at('12:03'), acceptedAt: at('12:00') });
    expect(onTime.projectedKwh).toBeCloseTo(1.805, 2);
    const odd = '2026-12-01T12:00:40-06:00';
    const late = apply(recompute(tickTo(s, odd), odd), { type: 'nap.accept', napId: offer.id }).state.naps.find((n) => n.id === offer.id)!;
    // Entering takes 3 min from 12:00:40, so 12:03:40, rounded up (against the nap) to 12:04.
    expect(late).toMatchObject({ status: 'accepted', napStart: at('12:04'), acceptedAt: odd });
    expect(late.projectedKwh).toBeCloseTo((2.1 - 0.2) * 56 / 60, 3);
  });

  it('Wake now on an accepted nap whose interval has not begun cancels the acceptance; the gap is planned again', () => {
    let s = seedAt('11:00');
    expect(s.naps.find(isMarcusNap)!.status).toBe('planned');
    s = apply(s, { type: 'nap.accept', napId: 'nap-MR-2-slot-marcus' }).state;
    expect(s.naps.find(isMarcusNap)!.status).toBe('accepted');
    const r = apply(s, { type: 'nap.wake', napId: 'nap-MR-2-slot-marcus' });
    expect(r.result).toEqual({ napId: 'nap-MR-2-slot-marcus' });
    const n = r.state.naps.find(isMarcusNap)!;
    expect(n.status).toBe('planned');
    expect(n.reasons).not.toContain('woken_early');
    expect(r.state.scanners.find((x) => x.id === 'MR-2')!.power.state).not.toBe('waking');
    // Later in the day the lunch gap is still offered.
    expect(advanceTo(r.state, '12:20').naps.find(isMarcusNap)!.status).toBe('offered');
  });
});
