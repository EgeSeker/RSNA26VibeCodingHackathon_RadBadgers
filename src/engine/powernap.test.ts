/**
 * PowerNap engine tests. Golden cases T1–T8 come first (CLAUDE.md §7.5): clock times
 * and minutes exact, kWh within ±0.01, dollars at 0.13/kWh and CO2 at 0.394 kg/kWh.
 * Built on the seed's scanner profiles and, where possible, the seed schedule itself.
 */
import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { DEMO_DATE, resolveAssumptions } from '../lib/config.ts';
import { FIXTURE_GAP_DECISION_ELENA, FIXTURE_NAP_T1, FIXTURE_NAP_T2, FIXTURE_NAP_T2_OFFERED } from '../lib/fixtures.ts';
import { addDays, atLocal, minutesBetween, toMs } from '../lib/format.ts';
import type { AppState, Concern, ConcernCategory, Nap, NapPlan, Slot } from '../lib/types.ts';
import {
  advanceNaps, confidenceFor, elapsedSavingKwh, extraSetupFor, napIntervalAt, napOptions, pickOption, planNaps, readyByFor,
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

/** What the nap.accept reducer does: status accepted (and, when given, acceptedAt). */
function accept(s: AppState, napId: string, acceptedAt?: string): AppState {
  return {
    ...s,
    naps: s.naps.map((n) => (n.id === napId ? { ...n, status: 'accepted' as const, ...(acceptedAt ? { acceptedAt } : {}) } : n)),
  };
}

/** Change one slot (copy-on-write). */
function withSlot(s: AppState, id: string, patch: Partial<Slot>): AppState {
  return { ...s, slots: s.slots.map((x) => (x.id === id ? { ...x, ...patch } : x)) };
}

/** What sim.tick does to slots (src/server/reducers/sim.ts tickTo), then advanceNaps. */
function tick(s: AppState, hhmm: string, date = DEMO_DATE): AppState {
  const t = toMs(at(hhmm, date));
  const slots = s.slots.map((x) => {
    if (x.status !== 'scheduled' && x.status !== 'arrived' && x.status !== 'in_progress') return x;
    if (toMs(x.end) <= t) return { ...x, status: 'completed' as const };
    if (x.status !== 'in_progress' && toMs(x.start) <= t) return { ...x, status: 'in_progress' as const };
    return x;
  });
  return advance({ ...s, slots }, hhmm, date);
}

/** 'HH:mm' for minutes since local midnight. */
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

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
  it('elapsedSavingKwh counts resting minutes so far and takes wakeKwh off only as the wake draws it', () => {
    kwhClose(elapsedSavingKwh(FIXTURE_NAP_T2, mr2, at('12:50')), 8.6 * 28 / 60);
    kwhClose(elapsedSavingKwh(FIXTURE_NAP_T2, mr2, at('13:40')), 9.03);
    expect(elapsedSavingKwh(FIXTURE_NAP_T2, mr2, at('12:00'))).toBe(0);
    const withWake = { ...mr2, lowPower: mr2.lowPower.map((lp) => (lp.id === 'standby' ? { ...lp, wakeKwh: 0.6 } : lp)) };
    kwhClose(elapsedSavingKwh(FIXTURE_NAP_T2, withWake, at('13:25')), 9.03);          // wake not begun
    kwhClose(elapsedSavingKwh(FIXTURE_NAP_T2, withWake, at('13:35')), 9.03 - 0.3);    // half of a 20-min wake
    kwhClose(elapsedSavingKwh(FIXTURE_NAP_T2, withWake, at('14:00')), realizedKwhFor(FIXTURE_NAP_T2, withWake, at('13:25')));
  });
  it('interval runs from the gap start to readyAt', () => {
    expect(napIntervalAt(FIXTURE_NAP_T1)).toEqual({ from: at('12:20'), to: at('13:55') });
  });
});

// ── Review fixes (wf2 findings) ─────────────────────────────────────────────

describe('review fixes', () => {
  const ct1Nap = (patch: Partial<Nap>): Nap => ({
    id: 'nap-CT-1-CT-1-1201-1330', scannerId: 'CT-1', lowPowerId: 'shutdown', kind: 'gap',
    gapStart: at('12:00'), nextSlotId: 'CT-1-1201-1330', napStart: at('12:03'), wakeStart: at('13:00'),
    readyAt: at('13:15'), projectedKwh: 1.805, confidence: 'high', reasons: ['deepest_saving'], status: 'accepted',
    ...patch,
  });

  it('#1: an expired offer records the first offered saving as missed; the card shows the refreshes', () => {
    let s = advance(seedAt('12:20'), '12:20');
    expect(napById(s, 'nap-MR-2-slot-marcus')).toMatchObject({ status: 'offered', projectedKwh: 10.463, firstProjectedKwh: 10.463 });
    s = advance(s, '12:25');
    const card = napById(s, 'nap-MR-2-slot-marcus');
    kwhClose(card.projectedKwh, 8.6 * 68 / 60);
    expect(card.firstProjectedKwh).toBe(10.463);
    for (let m = 12 * 60 + 26; m <= 13 * 60 + 40; m++) s = advance(s, hm(m));
    const missed = napById(s, 'nap-MR-2-slot-marcus');
    expect(missed.status).toBe('expired');
    // Missed opportunity = what was first offered; projectedKwh matches the record's own (last refreshed) bounds.
    kwhClose(missed.firstProjectedKwh!, 10.463);
    const lp = s.scanners.find((x) => x.id === 'MR-2')!.lowPower.find((l) => l.id === missed.lowPowerId)!;
    kwhClose(missed.projectedKwh, (16 - lp.kw) * minutesBetween(missed.napStart, missed.wakeStart) / 60 - (lp.wakeKwh ?? 0));
  });

  describe('#2/#8: an accepted nap whose interval has not begun is never woken', () => {
    const acceptedAt11 = () => accept(advance(seedAt('11:00'), '11:00'), 'nap-MR-2-slot-marcus', at('11:00'));

    it('an overrun of the previous exam moves the gap later; the scanner keeps scanning, then naps', () => {
      let s = advance(acceptedAt11(), '12:10');
      s = advance(withSlot(s, 'MR-2-1201-1130', { status: 'in_progress', end: at('12:40') }), '12:10');
      const nap = napById(s, 'nap-MR-2-slot-marcus');
      expect(nap).toMatchObject({
        status: 'accepted', gapStart: at('12:40'), napStart: at('12:42'), wakeStart: at('13:35'), readyAt: at('13:55'),
      });
      expect(nap.reasons).not.toContain('woken_early');
      kwhClose(nap.projectedKwh, 8.6 * 53 / 60);
      expect(power(s, 'MR-2').state).toBe('scanning');
      s = advance(withSlot(s, 'MR-2-1201-1130', { status: 'completed' }), '12:40');
      expect(power(s, 'MR-2')).toEqual({ state: 'entering', lowPowerId: 'standby', since: at('12:40') });
      s = advance(s, '12:42');
      expect(napById(s, 'nap-MR-2-slot-marcus').status).toBe('napping');
      s = advance(s, '13:55');
      const done = napById(s, 'nap-MR-2-slot-marcus');
      expect(done.status).toBe('completed');
      kwhClose(done.realizedKwh!, 8.6 * 53 / 60);
    });

    it('an overrun that leaves no room for the accepted state drops the acceptance; the gap is re-planned under the same id', () => {
      let s = advance(acceptedAt11(), '12:10');
      s = advance(withSlot(s, 'MR-2-1201-1130', { status: 'in_progress', end: at('13:30') }), '12:10');
      const naps = s.naps.filter((n) => n.id === 'nap-MR-2-slot-marcus');
      expect(naps).toHaveLength(1);
      expect(naps[0]).toMatchObject({ status: 'planned', lowPowerId: 'eco', gapStart: at('13:30'), napStart: at('13:31'), wakeStart: at('13:50') });
      expect(power(s, 'MR-2').state).toBe('scanning');
    });

    it('next patient moved earlier so the accepted nap is too short: dropped (too_short), not woken mid-exam', () => {
      let s = acceptedAt11();
      s = advance(withSlot(s, 'slot-marcus', { start: at('12:40'), end: at('13:25') }), '11:00');
      expect(s.naps.find((n) => n.id === 'nap-MR-2-slot-marcus')).toBeUndefined();
      expect(s.refusals?.find((r) => r.nextSlotId === 'slot-marcus')?.code).toBe('too_short');
      expect(power(s, 'MR-2').state).toBe('scanning');
    });

    it('a patient for a later slot arrives before the gap: dropped, and the gap is refused with patient_arrived', () => {
      let s = acceptedAt11();
      s = advance(withSlot(s, 'slot-marcus', { status: 'arrived' }), '11:00');
      expect(s.naps.find((n) => n.id === 'nap-MR-2-slot-marcus')).toBeUndefined();
      expect(s.refusals?.find((r) => r.nextSlotId === 'slot-marcus')?.code).toBe('patient_arrived');
    });

    it('once the interval has begun, an intruding slot still wakes the nap now', () => {
      let s = accept(advance(seedAt('12:20'), '12:20'), 'nap-MR-2-slot-marcus', at('12:20'));
      s = advance(withSlot(s, 'MR-2-1201-1130', { status: 'in_progress', end: at('12:40') }), '12:21');
      expect(napById(s, 'nap-MR-2-slot-marcus')).toMatchObject({ status: 'waking', wakeStart: at('12:21') });
    });
  });

  it('#5: an unanswered tuck-in stays overnight after midnight and keeps the evening’s deep-nap budget', () => {
    const night = (mutate?: (x: AppState) => void) => {
      const s = structuredClone(SEED);
      s.clock = { ...s.clock, now: at('00:30', NEXT_DAY) };
      mutate?.(s);
      return napById(planNaps(s, s.clock.now, A), 'nap-MR-1-MR-1-1202-0700');
    };
    expect(night()).toMatchObject({ kind: 'overnight', lowPowerId: 'standby' });
    expect(night().reasons).toContain('overnight');
    const limited = night((x) => {
      for (let i = 0; i < 3; i++) {
        x.naps.push({
          id: `nap-test-MR-1-${i}`, scannerId: 'MR-1', lowPowerId: 'standby', kind: 'gap',
          gapStart: at(`0${7 + i}:00`), napStart: at(`0${7 + i}:02`), wakeStart: at(`0${7 + i}:20`), readyAt: at(`0${7 + i}:35`),
          projectedKwh: 1, realizedKwh: 1, confidence: 'high', reasons: [], status: 'completed',
        });
      }
    });
    expect(limited).toMatchObject({ kind: 'overnight', lowPowerId: 'eco' });
    expect(limited.reasons).toContain('deep_nap_limit_reached');
  });

  it('#6: addon_waiting also counts an urgent add-on booked by slot.addon, but not a seeded urgent exam', () => {
    const withAddon = (id: string) => seedAt('12:20', (x) => {
      x.naps.push(ct1Nap({ status: 'napping' }));
      x.slots.push({
        id, scannerId: 'CT-1', kind: 'exam', patientId: 'pt-addon', exam: { name: 'CT chest', contrast: false },
        start: at('12:40'), end: at('12:55'), priority: 'urgent', status: 'scheduled',
      });
    });
    const addon = withAddon('addon-1');
    expect(planNaps(addon, addon.clock.now, A).refusals.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('addon_waiting');
    const seeded = withAddon('CT-1-1201-1240');
    expect(planNaps(seeded, seeded.clock.now, A).refusals.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('fleet_rule');
  });

  it('#9: after an early wake, the rest of the gap gets its own nap under a stable id', () => {
    let s = seedAt('12:05', (x) => {
      for (const sl of x.slots) if (sl.end <= at('12:05')) sl.status = 'completed';
      // CT-1 woken for a STAT at 12:05 (ready 12:20); the STAT runs 12:20–12:35.
      x.naps.push(ct1Nap({ status: 'waking', wakeStart: at('12:05'), readyAt: at('12:20'), reasons: ['deepest_saving', 'stat_wake'] }));
      x.slots.push({
        id: 'addon-1', scannerId: 'CT-1', kind: 'exam', patientId: 'pt-stat', exam: { name: 'CT head', contrast: false },
        start: at('12:20'), end: at('12:35'), priority: 'stat', status: 'scheduled',
      });
      // CT-2's lunch gap was declined, so the fleet rule does not decide this test.
      x.naps.push({ ...ct1Nap({}), id: 'nap-CT-2-CT-2-1201-1340', scannerId: 'CT-2', nextSlotId: 'CT-2-1201-1340', status: 'declined', declineReason: 'other' });
    });
    for (const t of ['12:20', '12:36']) s = tick(s, t);
    expect(napById(s, 'nap-CT-1-CT-1-1201-1330').status).toBe('woken_early');
    const rest = napById(s, 'nap-CT-1-CT-1-1201-1330-1220');
    expect(rest).toMatchObject({ status: 'offered', lowPowerId: 'shutdown', napStart: at('12:39'), wakeStart: at('13:00'), offeredAt: at('12:36') });
    s = tick(s, '12:37');
    expect(napById(s, 'nap-CT-1-CT-1-1201-1330-1220').offeredAt).toBe(at('12:36'));
    // A declined gap stays covered.
    expect(s.naps.filter((n) => n.nextSlotId === 'CT-2-1201-1340').map((n) => n.status)).toEqual(['declined']);
  });

  describe('#23: fleet-rule tie-break', () => {
    const ctAt1210 = (mutate?: (x: AppState) => void) => seedAt('12:10', (x) => {
      for (const sl of x.slots) if (sl.end <= at('12:10')) sl.status = 'completed';
      mutate?.(x);
    });

    it('equal nap starts: the gap that really opened first wins (CT-1 at 12:00, not CT-2’s 8:00 service slot)', () => {
      const s = ctAt1210();
      const plan = planNaps(s, s.clock.now, A);
      expect(napById(plan, 'nap-CT-1-CT-1-1201-1330').napStart).toBe(at('12:13'));
      expect(plan.refusals.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('fleet_rule');
    });

    it('an offered card already on screen wins a tie', () => {
      const s = ctAt1210((x) => {
        x.naps.push({
          ...ct1Nap({}), id: 'nap-CT-2-CT-2-1201-1340', scannerId: 'CT-2', nextSlotId: 'CT-2-1201-1340',
          gapStart: at('12:10'), napStart: at('12:13'), status: 'offered', offeredAt: at('12:10'),
        });
      });
      const plan = planNaps(s, s.clock.now, A);
      expect(napById(plan, 'nap-CT-2-CT-2-1201-1340').status).toBe('offered');
      expect(plan.refusals.find((r) => r.nextSlotId === 'CT-1-1201-1330')?.code).toBe('fleet_rule');
    });

    it('interactive, no taps, 12:00 → 12:10: CT-1 stays offered and CT-2 is refused on the fleet rule', () => {
      let s = seedAt('12:00');
      for (let m = 12 * 60; m <= 12 * 60 + 10; m++) s = tick(s, hm(m));
      expect(napById(s, 'nap-CT-1-CT-1-1201-1330').status).toBe('offered');
      expect(s.naps.find((n) => n.id === 'nap-CT-2-CT-2-1201-1340')).toBeUndefined();
      expect(s.refusals?.find((r) => r.nextSlotId === 'CT-2-1201-1340')?.code).toBe('fleet_rule');
    });
  });

  it('entering is shown from the tap (acceptedAt), not from napStart − enterMin', () => {
    let s = advance(seedAt('10:15', (x) => { freeElena(x); addPriya(x); }), '10:15');
    s = {
      ...s,
      naps: s.naps.map((n) => (n.id === 'nap-MR-2-slot-priya'
        ? { ...n, status: 'accepted' as const, acceptedAt: '2026-12-01T10:15:30-06:00', napStart: at('10:17') } : n)),
    };
    s = advance(s, '10:16');
    expect(power(s, 'MR-2')).toEqual({ state: 'entering', lowPowerId: 'eco', since: '2026-12-01T10:15:30-06:00' });
  });

  it('a day-brief “shallower” mark with no quick state that fits is refused with brief_shallower_no_quick_state', () => {
    const s = seedAt('11:30', (x) => {
      slot(x, 'CT-1-1201-1330').start = at('12:43');
      x.naps.push(ct1Nap({ status: 'planned', reasons: ['deepest_saving', 'brief_shallower'] }));
    });
    const plan = planNaps(s, s.clock.now, A);
    expect(plan.naps.find((n) => n.id === 'nap-CT-1-CT-1-1201-1330')).toBeUndefined();
    expect(plan.refusals.find((r) => r.nextSlotId === 'CT-1-1201-1330')?.code).toBe('brief_shallower_no_quick_state');
  });
});
