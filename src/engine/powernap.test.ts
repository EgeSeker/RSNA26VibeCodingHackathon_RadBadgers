/**
 * PowerNap engine tests. Golden cases T1–T8 come first (CLAUDE.md §7.5): clock times
 * and minutes exact, kWh within ±0.01, dollars at 0.13/kWh and CO2 at 0.394 kg/kWh.
 * Built on the seed's scanner profiles and, where possible, the seed schedule itself.
 */
import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { DEMO_DATE, resolveAssumptions } from '../lib/config.ts';
import { FIXTURE_GAP_DECISION_ELENA, FIXTURE_NAP_T1, FIXTURE_NAP_T2, FIXTURE_NAP_T2_OFFERED } from '../lib/fixtures.ts';
import { addDays, atLocal, minutesBetween } from '../lib/format.ts';
import type { AppState, Concern, ConcernCategory, Nap, NapPlan, Slot } from '../lib/types.ts';
import {
  advanceNaps, confidenceFor, extraSetupFor, napIntervalAt, napOptions, pickOption, planNaps, readyByFor,
  realizedKwhFor,
} from './powernap.ts';
import { findGaps } from './gaps.ts';

const SEED = seedJson as unknown as AppState;
const A = resolveAssumptions();
const NEXT_DAY = addDays(DEMO_DATE, 1);

/** Local time on the demo day (or another date). */
const at = (hhmm: string, date = DEMO_DATE) => atLocal(date, hhmm);

/** A fresh copy of the seed with the clock at `hhmm`, optionally changed. */
function seedAt(hhmm: string, mutate?: (s: AppState) => void): AppState {
  const s = structuredClone(SEED);
  s.clock = { ...s.clock, now: at(hhmm) };
  mutate?.(s);
  return s;
}

const kwhClose = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(0.01);
const usd = (kwh: number) => (kwh * A.ELECTRICITY_USD_PER_KWH).toFixed(2);
const co2 = (kwh: number) => (kwh * A.GRID_KG_CO2_PER_KWH).toFixed(2);

function napById(plan: NapPlan | { naps: Nap[] }, id: string): Nap {
  const nap = plan.naps.find((n) => n.id === id);
  if (!nap) throw new Error(`no nap ${id}; have ${plan.naps.map((n) => n.id).join(', ')}`);
  return nap;
}

function slot(s: AppState, id: string): Slot {
  const found = s.slots.find((x) => x.id === id);
  if (!found) throw new Error(`no slot ${id}`);
  return found;
}

let concernSeq = 0;
function concern(slotId: string, patientId: string, category: ConcernCategory, opts: { resolved?: boolean; extraSetupMin?: number } = {}): Concern {
  concernSeq += 1;
  return {
    id: `c-test-${concernSeq}`, slotId, patientId, createdAt: at('06:00'), source: 'patient',
    rawText: 'test', language: 'en', englishText: 'test', category, severity: 'needs_action',
    ownerRole: 'nurse', resolveBy: at('09:00'), status: opts.resolved ? 'resolved' : 'new',
    ai: { summary: 'test', suggestedActions: [], redFlags: [], replyDraft: 'test', source: 'fallback' },
    ...(opts.resolved
      ? { resolution: { outcome: 'plan_in_place' as const, note: 'test', extraSetupMin: opts.extraSetupMin ?? 0, by: 'Dana K.', at: at('09:00') } }
      : {}),
  };
}

/** Marcus's comfort plan: +10 min setup (scenario 11:20 AM, L2). */
const addMarcusComfortPlan = (s: AppState) => {
  s.concerns.push(concern('slot-marcus', 'pt-marcus', 'claustrophobia_anxiety', { resolved: true, extraSetupMin: 10 }));
};

/** Elena's slot freed (moved to MR-1 on Thursday). */
const freeElena = (s: AppState) => { slot(s, 'slot-elena').status = 'moved'; };

/** Priya backfilled into MR-2 at 10:50 AM (scenario 8:26 AM). */
const addPriya = (s: AppState) => {
  s.slots.push({
    id: 'slot-priya', scannerId: 'MR-2', kind: 'exam', patientId: 'pt-priya',
    exam: { name: 'MRI brain', contrast: false }, start: at('10:50'), end: at('11:15'),
    priority: 'routine', status: 'scheduled', backfilledFrom: 'slot-elena',
  });
};

/** Apply an advanceNaps result and move the clock (what the store does after each tick). */
function advance(s: AppState, hhmm: string, date = DEMO_DATE): AppState {
  const now = at(hhmm, date);
  const r = advanceNaps({ ...s, clock: { ...s.clock, now } }, now, A);
  return { ...s, clock: { ...s.clock, now }, naps: r.naps, scanners: r.scanners, refusals: r.refusals };
}

/** What the nap.accept reducer does: status accepted, napStart no earlier than accept + enterMin. */
function accept(s: AppState, napId: string): AppState {
  return {
    ...s,
    naps: s.naps.map((n) => (n.id === napId ? { ...n, status: 'accepted' as const } : n)),
  };
}

function power(s: AppState, scannerId: string) {
  const sc = s.scanners.find((x) => x.id === scannerId);
  if (!sc) throw new Error(scannerId);
  return sc.power;
}

// ── Golden tests (§7.5) ─────────────────────────────────────────────────────

describe('golden tests T1–T8 (CLAUDE.md §7.5)', () => {
  it('T1: MR-2 12:20 PM → 2:10 PM, no extra setup: standby 12:22 / wake 1:35 / ready 1:55, 73 min, 10.463 kWh', () => {
    const s = seedAt('12:20');
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-2-slot-marcus');
    expect(nap.lowPowerId).toBe('standby');
    expect(nap.status).toBe('offered');
    expect(nap.gapStart).toBe(at('12:20'));
    expect(nap.napStart).toBe(at('12:22'));
    expect(nap.wakeStart).toBe(at('13:35'));
    expect(nap.readyAt).toBe(at('13:55'));
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(73);
    kwhClose(nap.projectedKwh, 10.463);
    expect(usd(nap.projectedKwh)).toBe('1.36');
    expect(co2(nap.projectedKwh)).toBe('4.12');
    expect(nap.confidence).toBe('high');
  });

  it('T1 as planned at 11:00 AM equals the shared fixture', () => {
    const s = seedAt('11:00');
    expect(napById(planNaps(s, s.clock.now, A), 'nap-MR-2-slot-marcus')).toEqual(FIXTURE_NAP_T1);
  });

  it('T2: same gap with +10 min extra setup: standby 12:22 / wake 1:25 / ready 1:45, 63 min, 9.030 kWh', () => {
    const s = seedAt('12:20', addMarcusComfortPlan);
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-2-slot-marcus');
    expect(nap.lowPowerId).toBe('standby');
    expect(nap.napStart).toBe(at('12:22'));
    expect(nap.wakeStart).toBe(at('13:25'));
    expect(nap.readyAt).toBe(at('13:45'));
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(63);
    kwhClose(nap.projectedKwh, 9.03);
    expect(usd(nap.projectedKwh)).toBe('1.17');
    expect(co2(nap.projectedKwh)).toBe('3.56');
    expect(nap.reasons).toContain('extra_setup_10');
    expect(nap).toEqual(FIXTURE_NAP_T2_OFFERED);
  });

  it('T2 as planned at 11:30 AM equals the shared fixture (T1 → T2 moves wake 1:35 → 1:25 PM)', () => {
    const before = seedAt('11:30');
    const after = seedAt('11:30', addMarcusComfortPlan);
    expect(napById(planNaps(before, before.clock.now, A), 'nap-MR-2-slot-marcus').wakeStart).toBe(at('13:35'));
    expect(napById(planNaps(after, after.clock.now, A), 'nap-MR-2-slot-marcus')).toEqual(FIXTURE_NAP_T2);
  });

  it('T3: MR-2 10:15 → 10:50 AM: eco (standby infeasible) 10:16 / 10:30 / 10:35, 14 min, 1.400 kWh', () => {
    const s = seedAt('10:15', (x) => { freeElena(x); addPriya(x); });
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-2-slot-priya');
    expect(nap.lowPowerId).toBe('eco');
    expect(nap.napStart).toBe(at('10:16'));
    expect(nap.wakeStart).toBe(at('10:30'));
    expect(nap.readyAt).toBe(at('10:35'));
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(14);
    kwhClose(nap.projectedKwh, 1.4);
    expect(nap.reasons).toContain('deep_infeasible');
    const mr2 = s.scanners.find((x) => x.id === 'MR-2')!;
    const standby = napOptions(mr2, at('10:15'), at('10:50'), 0, A).find((o) => o.lowPowerId === 'standby')!;
    expect(standby.feasible).toBe(false);
  });

  it('T4: CT-1 9:40 → 10:05 AM: no offer, power-save would save 0.083 kWh (below MIN_SAVED_KWH)', () => {
    const s = seedAt('09:40');
    const plan = planNaps(s, s.clock.now, A);
    expect(plan.naps.find((n) => n.id === 'nap-CT-1-CT-1-1201-1005')).toBeUndefined();
    const refusal = plan.refusals.find((r) => r.scannerId === 'CT-1' && r.nextSlotId === 'CT-1-1201-1005');
    expect(refusal?.code).toBe('below_min_saving');
    kwhClose(Number(refusal?.detail?.bestSavedKwh), 0.083);
  });

  it('T5: CT-1 12:00 → 1:30 PM: shutdown 12:03 / 1:00 / 1:15, 57 min, 1.805 kWh', () => {
    const s = seedAt('12:00');
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-CT-1-CT-1-1201-1330');
    expect(nap.lowPowerId).toBe('shutdown');
    expect(nap.napStart).toBe(at('12:03'));
    expect(nap.wakeStart).toBe(at('13:00'));
    expect(nap.readyAt).toBe(at('13:15'));
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(57);
    kwhClose(nap.projectedKwh, 1.805);
  });

  it('T6: MR-1 7:00 PM → 7:00 AM next day: standby 7:02 PM / 6:30 AM / 6:45 AM, 688 min, 57.333 kWh', () => {
    const s = seedAt('19:00');
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-1-MR-1-1202-0700');
    expect(nap.kind).toBe('overnight');
    expect(nap.lowPowerId).toBe('standby');
    expect(nap.napStart).toBe(at('19:02'));
    expect(nap.wakeStart).toBe(at('06:30', NEXT_DAY));
    expect(nap.readyAt).toBe(at('06:45', NEXT_DAY));
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(688);
    kwhClose(nap.projectedKwh, 57.333);
    expect(usd(nap.projectedKwh)).toBe('7.45');
    expect(co2(nap.projectedKwh)).toBe('22.59');
    expect(nap.reasons).toEqual(['overnight', 'deepest_saving']);
  });

  it('T7: CT-ED never gets an offer; every gap is refused with always_ready', () => {
    for (const hhmm of ['06:00', '09:00', '12:50', '19:00', '21:00']) {
      const s = seedAt(hhmm);
      const plan = planNaps(s, s.clock.now, A);
      expect(plan.naps.filter((n) => n.scannerId === 'CT-ED')).toEqual([]);
      const refusals = plan.refusals.filter((r) => r.scannerId === 'CT-ED');
      expect(refusals.length).toBeGreaterThan(0);
      expect(new Set(refusals.map((r) => r.code))).toEqual(new Set(['always_ready']));
    }
  });

  it('T8: MR-2 10:15 → 11:30 AM: eco at 5.400 kWh wins over standby 5.447 kWh by the 10% rule', () => {
    const s = seedAt('10:15', freeElena);
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-2-MR-2-1201-1130');
    expect(nap.lowPowerId).toBe('eco');
    expect(nap.napStart).toBe(at('10:16'));
    expect(nap.wakeStart).toBe(at('11:10'));
    expect(nap.readyAt).toBe(at('11:15'));
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(54);
    kwhClose(nap.projectedKwh, 5.4);
    expect(nap.reasons).toContain('shallow_preferred');
    const mr2 = s.scanners.find((x) => x.id === 'MR-2')!;
    const standby = napOptions(mr2, at('10:15'), at('11:30'), 0, A).find((o) => o.lowPowerId === 'standby')!;
    kwhClose(standby.savedKwh, 5.447);
  });
});

// ── Building blocks ─────────────────────────────────────────────────────────

describe('readyBy, options and choice (§7.2 steps 3–5)', () => {
  it('readyBy = next start − PREP_LEAD_MIN − min(extra setup, cap)', () => {
    expect(readyByFor(at('14:10'), 0, A)).toBe(at('14:00'));
    expect(readyByFor(at('14:10'), 10, A)).toBe(at('13:50'));
    expect(readyByFor(at('14:10'), 45, A)).toBe(at('13:40')); // capped at 20
  });

  it('extraSetupFor sums resolved concerns on the slot only', () => {
    const s = seedAt('11:30', (x) => {
      addMarcusComfortPlan(x);
      x.concerns.push(concern('slot-marcus', 'pt-marcus', 'mobility_transfer', { resolved: true, extraSetupMin: 15 }));
      x.concerns.push(concern('slot-marcus', 'pt-marcus', 'pain_positioning')); // open: not counted
    });
    expect(extraSetupFor(s, 'slot-marcus')).toBe(25);
    expect(extraSetupFor(s, 'MR-2-1201-1500')).toBe(0);
  });

  it('a gap start with seconds rounds the nap start up, never in the nap’s favour', () => {
    const mr2 = SEED.scanners.find((x) => x.id === 'MR-2')!;
    const [eco] = napOptions(mr2, '2026-12-01T12:20:30-06:00', at('14:10'), 0, A);
    expect(eco.napStart).toBe(at('12:22'));
    expect(eco.napMin).toBe(88);
  });

  it('pickOption with quickOnly keeps only wakeMin ≤ 5 states', () => {
    const mr2 = SEED.scanners.find((x) => x.id === 'MR-2')!;
    const options = napOptions(mr2, at('12:20'), at('14:10'), 0, A);
    expect(pickOption(options, A).option?.lowPowerId).toBe('standby');
    expect(pickOption(options, A, { quickOnly: true }).option?.lowPowerId).toBe('eco');
  });

  it('no feasible option → no pick', () => {
    const ct1 = SEED.scanners.find((x) => x.id === 'CT-1')!;
    expect(pickOption(napOptions(ct1, at('09:40'), at('10:05'), 0, A), A)).toEqual({ reasons: [] });
  });
});

// ── Hard constraints (§7.3) ─────────────────────────────────────────────────

describe('hard constraints (§7.3)', () => {
  const ct1Accepted: Nap = {
    id: 'nap-CT-1-CT-1-1201-1330', scannerId: 'CT-1', lowPowerId: 'shutdown', kind: 'gap',
    gapStart: at('12:00'), nextSlotId: 'CT-1-1201-1330', napStart: at('12:03'), wakeStart: at('13:00'),
    readyAt: at('13:15'), projectedKwh: 1.805, confidence: 'high', reasons: ['deepest_saving'], status: 'accepted',
    offeredAt: at('12:00'),
  };

  it('fleet rule: CT-1 accepted shutdown 12:03–1:15 ⇒ CT-2’s 12:10 gap is refused', () => {
    const s = seedAt('12:10', (x) => { x.naps.push({ ...ct1Accepted, status: 'napping' }); });
    const plan = planNaps(s, s.clock.now, A);
    expect(plan.naps.find((n) => n.id === 'nap-CT-2-CT-2-1201-1340')).toBeUndefined();
    expect(plan.refusals.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('fleet_rule');
  });

  it('fleet rule in one pass from 11:59: CT-1’s lunch nap is planned first, so CT-2’s is refused', () => {
    const s = seedAt('11:59');
    const plan = planNaps(s, s.clock.now, A);
    const ct1 = napById(plan, 'nap-CT-1-CT-1-1201-1330');
    expect(ct1.status).toBe('planned');
    expect(ct1.lowPowerId).toBe('shutdown');
    expect(plan.refusals.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('fleet_rule');
  });

  it('fleet rule does not apply outside opening hours: both CTs tuck in overnight', () => {
    const s = seedAt('19:00');
    const plan = planNaps(s, s.clock.now, A);
    expect(napById(plan, 'nap-CT-1-CT-1-1202-0700').kind).toBe('overnight');
    expect(napById(plan, 'nap-CT-2-CT-2-1202-0700').kind).toBe('overnight');
  });

  it('the seeded MR schedule never refuses MR-2’s lunch nap on the fleet rule', () => {
    const s = seedAt('12:20');
    expect(planNaps(s, s.clock.now, A).refusals.filter((r) => r.scannerId === 'MR-2' && r.code === 'fleet_rule')).toEqual([]);
  });

  it('on-call MR-3 overnight gets eco only, with on_call_quick_wake_only', () => {
    const s = seedAt('18:00');
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-3-MR-3-1202-0730');
    expect(nap.kind).toBe('overnight');
    expect(nap.lowPowerId).toBe('eco');
    expect(nap.reasons).toContain('on_call_quick_wake_only');
    expect(nap.reasons).toContain('overnight');
  });

  const deepNapsDone = (scannerId: string, lowPowerId: string, n: number) => (s: AppState) => {
    for (let i = 0; i < n; i++) {
      s.naps.push({
        id: `nap-test-${scannerId}-${i}`, scannerId, lowPowerId, kind: 'gap',
        gapStart: at(`0${6 + i}:00`), napStart: at(`0${6 + i}:02`), wakeStart: at(`0${6 + i}:20`), readyAt: at(`0${6 + i}:40`),
        projectedKwh: 1, realizedKwh: 1, confidence: 'high', reasons: [], status: 'completed',
      });
    }
  };

  it('deep-nap limit reached ⇒ quick-wake state chosen with deep_nap_limit_reached', () => {
    const s = seedAt('12:20', deepNapsDone('MR-2', 'standby', 3));
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-2-slot-marcus');
    expect(nap.lowPowerId).toBe('eco');
    expect(nap.reasons).toContain('deep_nap_limit_reached');
  });

  it('deep-nap limit reached and only a deep state fits ⇒ refusal deep_nap_limit', () => {
    // CT-1 12:00 → 12:43: power-save saves 0.233 kWh (too little), shutdown 0.317 kWh.
    const shorten = (x: AppState) => { slot(x, 'CT-1-1201-1330').start = at('12:43'); };
    const free = seedAt('12:00', shorten);
    expect(napById(planNaps(free, free.clock.now, A), 'nap-CT-1-CT-1-1201-1330').lowPowerId).toBe('shutdown');
    const limited = seedAt('12:00', (x) => { shorten(x); deepNapsDone('CT-1', 'shutdown', 3)(x); });
    const plan = planNaps(limited, limited.clock.now, A);
    expect(plan.refusals.find((r) => r.nextSlotId === 'CT-1-1201-1330')?.code).toBe('deep_nap_limit');
  });

  it('low confidence ⇒ quick-wake state only (CT-2 inpatient hours + overrun-prone concern)', () => {
    const s = seedAt('12:10', (x) => {
      x.concerns.push(concern('CT-2-1201-1145', 'pt-065', 'claustrophobia_anxiety'));
    });
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-CT-2-CT-2-1201-1340');
    expect(nap.confidence).toBe('low');
    expect(nap.lowPowerId).toBe('powersave');
    expect(nap.reasons).toEqual(expect.arrayContaining(['low_conf_quick_wake_only', 'conf_overrun_risk', 'conf_inpatient_hours']));
  });

  it('gap_decision_open: an open fill-or-nap decision blocks the nap; released, it plans T8', () => {
    const open = seedAt('08:20', (x) => { freeElena(x); x.gapDecisions.push({ ...FIXTURE_GAP_DECISION_ELENA }); });
    const plan = planNaps(open, open.clock.now, A);
    expect(plan.refusals.find((r) => r.nextSlotId === 'MR-2-1201-1130')?.code).toBe('gap_decision_open');
    expect(plan.naps.find((n) => n.id === 'nap-MR-2-MR-2-1201-1130')).toBeUndefined();

    const released = seedAt('10:15', (x) => {
      freeElena(x);
      x.gapDecisions.push({ ...FIXTURE_GAP_DECISION_ELENA, status: 'released_to_nap' });
    });
    const nap = napById(planNaps(released, released.clock.now, A), 'nap-MR-2-MR-2-1201-1130');
    expect(nap.lowPowerId).toBe('eco');
    expect(nap.confidence).toBe('high');
  });

  it('a gap opened less than 15 min ago lowers confidence (conf_new_gap)', () => {
    const s = seedAt('10:15', (x) => {
      freeElena(x);
      x.gapDecisions.push({ ...FIXTURE_GAP_DECISION_ELENA, status: 'released_to_nap', openedAt: at('10:05') });
    });
    const nap = napById(planNaps(s, s.clock.now, A), 'nap-MR-2-MR-2-1201-1130');
    expect(nap.confidence).toBe('medium');
    expect(nap.reasons).toContain('conf_new_gap');
  });

  it('patient_arrived: no nap before an arrived patient’s slot', () => {
    const s = seedAt('12:20', (x) => { slot(x, 'slot-marcus').status = 'arrived'; });
    const plan = planNaps(s, s.clock.now, A);
    expect(plan.naps.find((n) => n.id === 'nap-MR-2-slot-marcus')).toBeUndefined();
    expect(plan.refusals.find((r) => r.nextSlotId === 'slot-marcus')?.code).toBe('patient_arrived');
  });

  it('addon_waiting: a STAT on a napping CT with no other ready CT blocks CT-2', () => {
    const s = seedAt('12:20', (x) => {
      x.naps.push({ ...ct1Accepted, status: 'napping' });
      x.slots.push({
        id: 'slot-stat', scannerId: 'CT-1', kind: 'exam', patientId: 'pt-stat', exam: { name: 'CT head', contrast: false },
        start: at('12:40'), end: at('12:55'), priority: 'stat', status: 'scheduled',
      });
    });
    const plan = planNaps(s, s.clock.now, A);
    expect(plan.refusals.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('addon_waiting');
  });

  it('alwaysReady and decided naps are never re-planned', () => {
    const s = seedAt('12:20', (x) => {
      x.naps.push({ ...FIXTURE_NAP_T1, status: 'declined', declineReason: 'patient_care' });
    });
    const plan = planNaps(s, s.clock.now, A);
    expect(plan.naps.find((n) => n.id === 'nap-MR-2-slot-marcus')).toBeUndefined();
    expect(plan.refusals.find((r) => r.nextSlotId === 'slot-marcus')).toBeUndefined();
  });
});

describe('confidence (§7.2 step 7)', () => {
  it('drops one level per reason and bottoms out at low', () => {
    const s = seedAt('12:10', (x) => { x.concerns.push(concern('CT-2-1201-1145', 'pt-065', 'mobility_transfer')); });
    const ct2 = s.scanners.find((x) => x.id === 'CT-2')!;
    const gap = findGaps(s, 'CT-2', s.clock.now).find((g) => g.nextSlotId === 'CT-2-1201-1340')!;
    expect(confidenceFor(s, ct2, gap, s.clock.now)).toEqual({ confidence: 'low', reasons: ['conf_overrun_risk', 'conf_inpatient_hours'] });
    expect(confidenceFor(s, ct2, { ...gap, openedAt: at('12:05') }, s.clock.now).confidence).toBe('low');
    const mr2 = s.scanners.find((x) => x.id === 'MR-2')!;
    const mr2gap = findGaps(s, 'MR-2', s.clock.now).find((g) => g.nextSlotId === 'slot-marcus')!;
    expect(confidenceFor(s, mr2, mr2gap, s.clock.now)).toEqual({ confidence: 'high', reasons: [] });
  });

  it('a resolved overrun-prone concern does not lower confidence', () => {
    const s = seedAt('12:10', (x) => { x.concerns.push(concern('MR-2-1201-1130', 'pt-019', 'pain_positioning', { resolved: true })); });
    const mr2 = s.scanners.find((x) => x.id === 'MR-2')!;
    const gap = findGaps(s, 'MR-2', s.clock.now).find((g) => g.nextSlotId === 'slot-marcus')!;
    expect(confidenceFor(s, mr2, gap, s.clock.now).confidence).toBe('high');
  });
});

// ── Lifecycle (§7.2 steps 8–9) ──────────────────────────────────────────────

describe('advanceNaps lifecycle', () => {
  it('T3 accepted at 10:15 → napping 10:16 → waking 10:30 → completed 10:35 with 1.4 kWh realized', () => {
    let s = advance(seedAt('10:15', (x) => { freeElena(x); addPriya(x); }), '10:15');
    expect(napById(s, 'nap-MR-2-slot-priya').status).toBe('offered');
    s = accept(s, 'nap-MR-2-slot-priya');
    s = advance(s, '10:15');
    expect(napById(s, 'nap-MR-2-slot-priya').status).toBe('accepted');
    expect(power(s, 'MR-2')).toEqual({ state: 'entering', lowPowerId: 'eco', since: at('10:15') });
    s = advance(s, '10:16');
    expect(napById(s, 'nap-MR-2-slot-priya').status).toBe('napping');
    expect(power(s, 'MR-2')).toEqual({ state: 'napping', lowPowerId: 'eco', since: at('10:16') });
    s = advance(s, '10:30');
    expect(napById(s, 'nap-MR-2-slot-priya').status).toBe('waking');
    expect(power(s, 'MR-2')).toEqual({ state: 'waking', lowPowerId: 'eco', since: at('10:30') });
    s = advance(s, '10:35');
    const done = napById(s, 'nap-MR-2-slot-priya');
    expect(done.status).toBe('completed');
    kwhClose(done.realizedKwh!, 1.4);
    expect(power(s, 'MR-2')).toEqual({ state: 'ready', since: at('10:35') });
    // The rest of the gap (10:35–10:50) is not offered again.
    expect(s.naps.filter((n) => n.scannerId === 'MR-2' && n.nextSlotId === 'slot-priya')).toHaveLength(1);
  });

  it('T2 accepted at 12:20 → completed 1:45 PM with 9.03 kWh realized', () => {
    let s = advance(seedAt('12:20', addMarcusComfortPlan), '12:20');
    s = accept(s, 'nap-MR-2-slot-marcus');
    s = advance(s, '12:22');
    expect(napById(s, 'nap-MR-2-slot-marcus').status).toBe('napping');
    s = advance(s, '13:25');
    expect(napById(s, 'nap-MR-2-slot-marcus').status).toBe('waking');
    s = advance(s, '13:45');
    const done = napById(s, 'nap-MR-2-slot-marcus');
    expect(done.status).toBe('completed');
    kwhClose(done.realizedKwh!, 9.03);
  });

  it('a clock jump runs every transition in one call', () => {
    let s = advance(seedAt('12:20', addMarcusComfortPlan), '12:20');
    s = accept(s, 'nap-MR-2-slot-marcus');
    s = advance(s, '14:00');
    const done = napById(s, 'nap-MR-2-slot-marcus');
    expect(done.status).toBe('completed');
    kwhClose(done.realizedKwh!, 9.03);
  });

  it('L2: extra setup added after acceptance moves wake earlier with readyby_moved_earlier', () => {
    let s = advance(seedAt('12:20'), '12:20');
    s = accept(s, 'nap-MR-2-slot-marcus');
    s = advance(s, '12:30');
    expect(napById(s, 'nap-MR-2-slot-marcus').wakeStart).toBe(at('13:35'));
    s = { ...s, concerns: [...s.concerns] };
    addMarcusComfortPlan(s);
    s = advance(s, '12:31');
    const nap = napById(s, 'nap-MR-2-slot-marcus');
    expect(nap.status).toBe('napping');
    expect(nap.wakeStart).toBe(at('13:25'));
    expect(nap.readyAt).toBe(at('13:45'));
    expect(nap.reasons).toEqual(expect.arrayContaining(['readyby_moved_earlier', 'extra_setup_10']));
    kwhClose(nap.projectedKwh, 9.03);
  });

  it('next patient moved earlier mid-nap ⇒ wake now, ends woken_early with partial realized kWh', () => {
    let s = advance(seedAt('12:20', addMarcusComfortPlan), '12:20');
    s = accept(s, 'nap-MR-2-slot-marcus');
    s = advance(s, '13:00');
    s = { ...s, slots: s.slots.map((x) => (x.id === 'slot-marcus' ? { ...x, start: at('13:20') } : x)) };
    s = advance(s, '13:00');
    let nap = napById(s, 'nap-MR-2-slot-marcus');
    expect(nap.status).toBe('waking');
    expect(nap.wakeStart).toBe(at('13:00'));
    expect(nap.readyAt).toBe(at('13:20'));
    expect(nap.reasons).toContain('woken_early');
    s = advance(s, '13:20');
    nap = napById(s, 'nap-MR-2-slot-marcus');
    expect(nap.status).toBe('woken_early');
    kwhClose(nap.realizedKwh!, (16 - 7.4) * 38 / 60); // 12:22 → 13:00
  });

  it('accepted nap that becomes too short before it starts ⇒ woken_early with 0 kWh', () => {
    let s = advance(seedAt('10:15', (x) => { freeElena(x); addPriya(x); }), '10:15');
    s = accept(s, 'nap-MR-2-slot-priya');
    s = { ...s, slots: s.slots.map((x) => (x.id === 'slot-priya' ? { ...x, start: at('10:35') } : x)) };
    s = advance(s, '10:15');
    expect(napById(s, 'nap-MR-2-slot-priya').status).toBe('waking');
    s = advance(s, '10:30');
    const nap = napById(s, 'nap-MR-2-slot-priya');
    expect(nap.status).toBe('woken_early');
    expect(nap.realizedKwh).toBe(0);
  });

  it('planned → offered when the gap starts', () => {
    let s = advance(seedAt('11:00'), '11:00');
    expect(napById(s, 'nap-MR-2-slot-marcus').status).toBe('planned');
    expect(napById(s, 'nap-MR-2-slot-marcus').offeredAt).toBeUndefined();
    s = advance(s, '12:20');
    expect(napById(s, 'nap-MR-2-slot-marcus')).toMatchObject({ status: 'offered', offeredAt: at('12:20') });
  });

  it('an unanswered offer keeps its card for OFFER_EXPIRES_MIN, then is recomputed in place', () => {
    let s = advance(seedAt('12:20'), '12:20');
    s = advance(s, '12:22');
    expect(napById(s, 'nap-MR-2-slot-marcus')).toMatchObject({ offeredAt: at('12:20'), napStart: at('12:22') });
    s = advance(s, '12:25');
    const nap = napById(s, 'nap-MR-2-slot-marcus');
    expect(nap).toMatchObject({ status: 'offered', offeredAt: at('12:25'), napStart: at('12:27'), wakeStart: at('13:35') });
    kwhClose(nap.projectedKwh, 8.6 * 68 / 60);
  });

  it('an offer that is no longer feasible expires and keeps projectedKwh as the missed amount', () => {
    let s = advance(seedAt('10:15', (x) => { freeElena(x); addPriya(x); }), '10:15');
    s = advance(s, '10:20');
    const nap = napById(s, 'nap-MR-2-slot-priya');
    expect(nap.status).toBe('expired');
    kwhClose(nap.projectedKwh, 1.4);
  });

  it('seeded MR-1 overnight standby: napping at 6:00, waking 6:30, completed 6:45 with 57.333 kWh (T6)', () => {
    let s = advance(seedAt('06:00'), '06:00');
    expect(power(s, 'MR-1')).toEqual({ state: 'napping', lowPowerId: 'standby', since: '2026-11-30T19:02:00-06:00' });
    s = advance(s, '06:30');
    expect(power(s, 'MR-1')).toEqual({ state: 'waking', lowPowerId: 'standby', since: at('06:30') });
    s = advance(s, '06:45');
    const nap = napById(s, 'nap-MR-1-MR-1-1201-0700');
    expect(nap.status).toBe('completed');
    kwhClose(nap.realizedKwh!, 57.333);
    expect(power(s, 'MR-1')).toEqual({ state: 'ready', since: at('06:45') });
    // No second nap is offered for the rest of that gap.
    expect(s.naps.filter((n) => n.nextSlotId === 'MR-1-1201-0700')).toHaveLength(1);
  });

  it('a busy slot makes the scanner scanning; since is kept while unchanged', () => {
    let s = advance(seedAt('07:00'), '07:00');
    expect(power(s, 'MR-2')).toEqual({ state: 'scanning', since: at('07:00') });
    s = advance(s, '07:50');
    expect(power(s, 'MR-2')).toEqual({ state: 'scanning', since: at('07:00') });
  });

  it('refusals come from the plan', () => {
    const s = advance(seedAt('12:10', (x) => { x.naps.push({
      id: 'nap-CT-1-CT-1-1201-1330', scannerId: 'CT-1', lowPowerId: 'shutdown', kind: 'gap',
      gapStart: at('12:00'), nextSlotId: 'CT-1-1201-1330', napStart: at('12:03'), wakeStart: at('13:00'),
      readyAt: at('13:15'), projectedKwh: 1.805, confidence: 'high', reasons: [], status: 'accepted',
    }); }), '12:10');
    expect(s.refusals?.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('fleet_rule');
    expect(napById(s, 'nap-CT-1-CT-1-1201-1330').status).toBe('napping');
  });
});

describe('realizedKwhFor and napIntervalAt', () => {
  const mr2 = SEED.scanners.find((x) => x.id === 'MR-2')!;
  it('uses actual minutes and is never negative', () => {
    kwhClose(realizedKwhFor(FIXTURE_NAP_T2, mr2, at('13:25')), 9.03);
    expect(realizedKwhFor(FIXTURE_NAP_T2, mr2, at('12:00'))).toBe(0);
  });
  it('interval runs from the gap start to readyAt', () => {
    expect(napIntervalAt(FIXTURE_NAP_T1)).toEqual({ from: at('12:20'), to: at('13:55') });
  });
});
