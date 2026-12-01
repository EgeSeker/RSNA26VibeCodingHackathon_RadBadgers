/**
 * Contract tests: the action schemas, and data/seed.json against types.ts and
 * the scenario's fixed points. If you change the seed or a contract and this
 * fails, fix the seed (npm run seed) or tell workstream A.
 */
import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import profilesJson from '../../data/scanner-profiles.json';
import {
  ACTION_TYPES, ActionEnvelopeSchema, ActionSchema, IsoSchema, TriageResultSchema,
} from './actions';
import {
  ASSUMPTION_BOUNDS, ASSUMPTION_KEYS, BACKFILL_GRID_MIN, DEFAULT_ASSUMPTIONS, RESOLVE_BY_OFFSET_MIN, STAFF,
  STAFF_BY_ROLE, isValidAssumption, resolveAssumptions,
} from './config';
import {
  FIXTURE_GAP_DECISION_ELENA, FIXTURE_NAP_T1, FIXTURE_NAP_T2, FIXTURE_NAP_T2_OFFERED,
} from './fixtures';
import { addMinutes, compareISO, minutesBetween, toMs, toZonedISO } from './format';
import { resolveByFor } from './rules';
import { planNaps } from '../engine/powernap';
import {
  CONCERN_CATEGORIES, CONCERN_SEVERITIES, CONCERN_STATUSES, NAP_STATUSES, ROLES, SLOT_KINDS,
  SLOT_PRIORITIES, SLOT_STATUSES, type AppState,
} from './types';

const seed = seedJson as unknown as AppState;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

// ── Actions ─────────────────────────────────────────────────────────────────

const SPEC_ACTIONS = [
  'concern.submit', 'concern.triaged', 'concern.assign', 'concern.start', 'concern.reply', 'concern.resolve',
  'concern.escalate', 'concern.feedback', 'slot.cancel', 'slot.move', 'slot.extend', 'slot.backfill',
  'slot.addon', 'gap.release', 'nap.accept', 'nap.decline', 'nap.wake', 'nap.veto', 'prep.adopt',
  'config.set', 'sim.play', 'sim.pause', 'sim.speed', 'sim.jump', 'sim.reset', 'sim.tick',
];

const elenaTriage = {
  language: 'es',
  englishText: 'I have had a pacemaker since 2019 and I need an interpreter.',
  emergency: false,
  concerns: [
    {
      category: 'implant_device', severity: 'blocker', ownerRole: 'technologist',
      summary: 'Pacemaker since 2019; MR conditional status unknown.',
      suggestedActions: ['Identify device make and model', 'Radiologist to review MR conditions'],
      redFlags: ['cardiac implant'], extraSetupMinEstimate: 0,
    },
    {
      category: 'language_interpreter', severity: 'needs_action', ownerRole: 'scheduler',
      summary: 'Needs a Spanish interpreter.', suggestedActions: ['Book an interpreter'], redFlags: [],
      extraSetupMinEstimate: 5,
    },
  ],
  patientReply: 'Gracias por avisarnos. Un tecnólogo revisará su marcapasos y le conseguiremos un intérprete.',
};

describe('ActionSchema', () => {
  it('covers every action in CLAUDE.md §6 (plus additive ones)', () => {
    for (const t of SPEC_ACTIONS) expect(ACTION_TYPES).toContain(t);
  });

  it('parses a patient submission and fills defaults', () => {
    const a = ActionSchema.parse({ type: 'concern.submit', token: 'r3x8p2wd', text: 'I panicked in my last MRI.' });
    expect(a).toMatchObject({ type: 'concern.submit', chips: [], language: 'en' });
  });

  it('caps patient free text at 600 characters (rule 15)', () => {
    const r = ActionSchema.safeParse({ type: 'concern.submit', token: 'r3x8p2wd', text: 'x'.repeat(601) });
    expect(r.success).toBe(false);
  });

  it('parses the Marcus resolve with extraSetupMin (L2 handoff)', () => {
    const a = ActionSchema.parse({
      type: 'concern.resolve', concernId: 'c-0101', outcome: 'plan_in_place',
      note: 'Comfort plan: music, eye mask, extra time to settle.', extraSetupMin: 10, by: 'Dana K.',
    });
    expect(a.type === 'concern.resolve' && a.extraSetupMin).toBe(10);
  });

  it('rejects unknown types, bad enums and bad times', () => {
    expect(ActionSchema.safeParse({ type: 'scanner.off' }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'nap.decline', napId: 'n1', reason: 'lazy' }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'sim.speed', speed: 2 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'sim.tick', now: '10:30' }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'config.set', key: 'NOT_A_KEY', value: 1 }).success).toBe(false);
  });

  it('wraps actions in an envelope with an actor', () => {
    expect(ActionEnvelopeSchema.safeParse({ actor: 'nurse', action: { type: 'sim.play' } }).success).toBe(true);
    expect(ActionEnvelopeSchema.safeParse({ actor: '', action: { type: 'sim.play' } }).success).toBe(false);
  });

  it('rejects an empty patient submission and drops duplicate chips', () => {
    expect(ActionSchema.safeParse({ type: 'concern.submit', token: 'r3x8p2wd' }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'concern.submit', token: 'r3x8p2wd', text: '   ' }).success).toBe(false);
    const a = ActionSchema.parse({ type: 'concern.submit', token: 'r3x8p2wd', chips: ['logistics', 'logistics'] });
    expect(a.type === 'concern.submit' && a.chips).toEqual(['logistics']);
  });

  it('accepts only offset times without milliseconds, so times compare safely', () => {
    expect(IsoSchema.safeParse('2026-12-01T10:30:00-06:00').success).toBe(true);
    expect(IsoSchema.safeParse('2026-12-01T16:30:00Z').success).toBe(false);
    expect(IsoSchema.safeParse('2026-12-01T10:30:00.000-06:00').success).toBe(false);
    expect(IsoSchema.safeParse('2026-12-01T10:30-06:00').success).toBe(false);
  });

  it('keeps config.set inside the assumption bounds (rule 3)', () => {
    expect(ActionSchema.safeParse({ type: 'config.set', key: 'SAFETY_BUFFER_MIN', value: -30 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'config.set', key: 'SHALLOW_PREFERENCE', value: 5 }).success).toBe(false);
    expect(ActionSchema.safeParse({ type: 'config.set', key: 'GRID_KG_CO2_PER_KWH', value: 0.672 }).success).toBe(true);
  });

  it('lets the reducer pick the backfill start', () => {
    expect(ActionSchema.safeParse({ type: 'slot.backfill', gapDecisionId: 'gd-slot-elena', patientId: 'pt-priya' }).success).toBe(true);
  });

  it('accepts concern.triaged only from the AI or its cache (fallback runs inside concern.submit)', () => {
    const base = { type: 'concern.triaged', submissionId: 'sub-0101', result: elenaTriage };
    expect(ActionSchema.safeParse({ ...base, source: 'llm' }).success).toBe(true);
    expect(ActionSchema.safeParse({ ...base, source: 'fallback' }).success).toBe(false);
  });
});

describe('TriageResultSchema (§10)', () => {
  it('accepts the Elena split into two concerns', () => {
    expect(TriageResultSchema.safeParse(elenaTriage).success).toBe(true);
  });

  it('rejects long summaries, too many actions and long replies', () => {
    const c = elenaTriage.concerns[0];
    expect(TriageResultSchema.safeParse({ ...elenaTriage, concerns: [{ ...c, summary: 'x'.repeat(141) }] }).success).toBe(false);
    expect(TriageResultSchema.safeParse({ ...elenaTriage, concerns: [{ ...c, suggestedActions: ['a', 'b', 'c', 'd', 'e'] }] }).success).toBe(false);
    expect(TriageResultSchema.safeParse({ ...elenaTriage, patientReply: 'word '.repeat(61) }).success).toBe(false);
    expect(TriageResultSchema.safeParse({ ...elenaTriage, concerns: [{ ...c, extraSetupMinEstimate: 7 }] }).success).toBe(false);
  });

  it('accepts one concern per chip the patient page offers', () => {
    const many = CONCERN_CATEGORIES.map((category) => ({ ...elenaTriage.concerns[1], category }));
    expect(TriageResultSchema.safeParse({ ...elenaTriage, concerns: many }).success).toBe(true);
    expect(TriageResultSchema.safeParse({ ...elenaTriage, concerns: [...many, many[0]] }).success).toBe(false);
  });
});

describe('resolveByFor (§8.3)', () => {
  const elenaSlot = '2026-12-01T10:30:00-06:00';
  it('subtracts 120 / 60 / 15 min by severity', () => {
    expect(resolveByFor(elenaSlot, 'blocker', '2026-12-01T07:40:00-06:00')).toEqual({ resolveBy: '2026-12-01T08:30:00-06:00', late: false });
    expect(resolveByFor(elenaSlot, 'needs_action', '2026-12-01T07:40:00-06:00').resolveBy).toBe('2026-12-01T09:30:00-06:00');
    expect(resolveByFor(elenaSlot, 'info', '2026-12-01T07:40:00-06:00').resolveBy).toBe('2026-12-01T10:15:00-06:00');
  });
  it('uses now + 15 min and marks late when the deadline has passed', () => {
    expect(resolveByFor(elenaSlot, 'blocker', '2026-12-01T09:00:00-06:00')).toEqual({ resolveBy: '2026-12-01T09:15:00-06:00', late: true });
  });
});

describe('staff roster', () => {
  it('has one person per role', () => {
    expect(STAFF.map((s) => s.role).sort()).toEqual([...ROLES].sort());
    expect(STAFF_BY_ROLE.nurse.name).toBe('Dana K.');
  });
});

describe('fixtures (§7.5, §11)', () => {
  const marcus = '2026-12-01T14:10:00-06:00';
  it('T1 and T2 have the golden minutes and ready times', () => {
    expect(minutesBetween(FIXTURE_NAP_T1.napStart, FIXTURE_NAP_T1.wakeStart)).toBe(73);
    expect(FIXTURE_NAP_T1.readyAt).toBe(addMinutes(marcus, -15));
    expect(minutesBetween(FIXTURE_NAP_T2.napStart, FIXTURE_NAP_T2.wakeStart)).toBe(63);
    expect(FIXTURE_NAP_T2.readyAt).toBe(addMinutes(marcus, -25));
    expect(FIXTURE_NAP_T2.reasons).toContain('extra_setup_10');
    expect(FIXTURE_NAP_T2_OFFERED.status).toBe('offered');
  });

  it('T1 and T2 savings follow §7.2 step 4 (MR-2 standby, 16.0 → 7.4 kW)', () => {
    expect(((16 - 7.4) * 73) / 60).toBeCloseTo(FIXTURE_NAP_T1.projectedKwh, 2);
    expect(((16 - 7.4) * 63) / 60).toBeCloseTo(FIXTURE_NAP_T2.projectedKwh, 2);
  });

  it("Elena's gap decision proposes Priya at 10:50 AM when the scheduler acts at 8:26 AM (§9)", () => {
    const now = '2026-12-01T08:26:00-06:00';
    const priya = seed.standby.find((e) => e.patientId === 'pt-priya')!;
    const arrival = addMinutes(now, priya.noticeMin);
    const earliest = toMs(addMinutes(arrival, DEFAULT_ASSUMPTIONS.PREP_LEAD_MIN));
    const grid = BACKFILL_GRID_MIN * 60_000;
    const start = toZonedISO(Math.ceil(Math.max(earliest, toMs(FIXTURE_GAP_DECISION_ELENA.start)) / grid) * grid);
    const c = FIXTURE_GAP_DECISION_ELENA.candidates[0];
    expect(c.earliestArrival).toBe(arrival);
    expect(c.proposedStart).toBe(start);
    expect(start).toBe('2026-12-01T10:50:00-06:00');
  });
});

describe('config', () => {
  it('has the §7.1 defaults and merges valid overrides only', () => {
    expect(DEFAULT_ASSUMPTIONS).toMatchObject({
      PREP_LEAD_MIN: 10, SAFETY_BUFFER_MIN: 5, EXTRA_SETUP_CAP_MIN: 20, MIN_NAP_MIN: 10,
      MIN_SAVED_KWH: 0.25, SHALLOW_PREFERENCE: 0.1, OFFER_EXPIRES_MIN: 5, FILL_DECISION_TIMEOUT_MIN: 10,
      ELECTRICITY_USD_PER_KWH: 0.13, GRID_KG_CO2_PER_KWH: 0.394,
    });
    const a = resolveAssumptions({ PREP_LEAD_MIN: 15, BOGUS: 3, MIN_NAP_MIN: Number.NaN, SAFETY_BUFFER_MIN: -30 });
    expect(a.PREP_LEAD_MIN).toBe(15);
    expect(a.MIN_NAP_MIN).toBe(10);
    expect(a.SAFETY_BUFFER_MIN).toBe(5);
    expect('BOGUS' in a).toBe(false);
  });

  it('has bounds for every assumption, and every default sits inside them', () => {
    for (const k of ASSUMPTION_KEYS) {
      expect(ASSUMPTION_BOUNDS[k]).toBeDefined();
      expect(isValidAssumption(k, DEFAULT_ASSUMPTIONS[k])).toBe(true);
    }
  });
});

// ── Seed ────────────────────────────────────────────────────────────────────

const slot = (id: string) => seed.slots.find((s) => s.id === id)!;
const scannerSlots = (scannerId: string) =>
  seed.slots.filter((s) => s.scannerId === scannerId).sort((a, b) => compareISO(a.start, b.start));

describe('data/seed.json', () => {
  it('has the six scanners from scanner-profiles.json', () => {
    expect(seed.scanners.map((s) => s.id)).toEqual(['MR-1', 'MR-2', 'MR-3', 'CT-1', 'CT-2', 'CT-ED']);
    for (const p of profilesJson.scanners) {
      const { power, ...rest } = seed.scanners.find((s) => s.id === p.id)!;
      expect(rest).toEqual(p);
      expect(power.since).toMatch(ISO_RE);
    }
  });

  it('uses valid enum values and ISO times with offsets everywhere', () => {
    for (const s of seed.slots) {
      expect(SLOT_KINDS).toContain(s.kind);
      expect(SLOT_STATUSES).toContain(s.status);
      expect(SLOT_PRIORITIES).toContain(s.priority);
      expect(s.start).toMatch(ISO_RE);
      expect(s.end).toMatch(ISO_RE);
      expect(minutesBetween(s.start, s.end)).toBeGreaterThan(0);
    }
    for (const c of seed.concerns) {
      expect(CONCERN_CATEGORIES).toContain(c.category);
      expect(CONCERN_SEVERITIES).toContain(c.severity);
      expect(CONCERN_STATUSES).toContain(c.status);
      expect(ROLES).toContain(c.ownerRole);
    }
    for (const n of seed.naps) expect(NAP_STATUSES).toContain(n.status);
    expect(seed.clock.now).toMatch(ISO_RE);
  });

  it('references only existing scanners, patients and slots', () => {
    const scanners = new Set(seed.scanners.map((s) => s.id));
    const patients = new Set(seed.patients.map((p) => p.id));
    const slots = new Set(seed.slots.map((s) => s.id));
    for (const s of seed.slots) {
      expect(scanners.has(s.scannerId)).toBe(true);
      if (s.kind === 'exam') expect(patients.has(s.patientId!)).toBe(true);
    }
    for (const c of seed.concerns) {
      expect(slots.has(c.slotId)).toBe(true);
      expect(slot(c.slotId).patientId).toBe(c.patientId);
    }
    for (const e of seed.standby) expect(patients.has(e.patientId)).toBe(true);
    for (const n of seed.naps) expect(slots.has(n.nextSlotId!)).toBe(true);
  });

  it('has unique ids and unique patient tokens', () => {
    const uniq = (xs: string[]) => new Set(xs).size === xs.length;
    expect(uniq(seed.slots.map((s) => s.id))).toBe(true);
    expect(uniq(seed.patients.map((p) => p.id))).toBe(true);
    expect(uniq(seed.patients.map((p) => p.token))).toBe(true);
    expect(uniq(seed.concerns.map((c) => c.id))).toBe(true);
  });

  it('uses synthetic "First L." display names', () => {
    for (const p of seed.patients) expect(p.displayName).toMatch(/^\p{L}+ \p{Lu}\.$/u);
  });

  it('never double-books a scanner', () => {
    for (const sc of seed.scanners) {
      const s = scannerSlots(sc.id);
      for (let i = 1; i < s.length; i++) expect(compareISO(s[i - 1].end, s[i].start)).toBeLessThanOrEqual(0);
    }
  });

  it('sets resolve-by from the slot time (§8.3)', () => {
    for (const c of seed.concerns) {
      expect(c.resolveBy).toBe(addMinutes(slot(c.slotId).start, -RESOLVE_BY_OFFSET_MIN[c.severity]));
    }
  });

  it('keeps the hero patients and slots (§11)', () => {
    expect(slot('slot-elena')).toMatchObject({
      scannerId: 'MR-2', patientId: 'pt-elena', start: '2026-12-01T10:30:00-06:00', end: '2026-12-01T11:15:00-06:00',
    });
    expect(slot('slot-marcus')).toMatchObject({ scannerId: 'MR-2', patientId: 'pt-marcus', start: '2026-12-01T14:10:00-06:00' });
    const names = Object.fromEntries(seed.patients.map((p) => [p.id, p.displayName]));
    expect(names).toMatchObject({ 'pt-elena': 'Elena M.', 'pt-marcus': 'Marcus B.', 'pt-priya': 'Priya N.' });
    expect(seed.patients.find((p) => p.id === 'pt-elena')!.language).toBe('es');
    // Elena opens her link during the scenario (7:40 AM), so her slot starts as no_response.
    expect(seed.patients.find((p) => p.id === 'pt-elena')!.linkOpenedAt).toBeUndefined();
    // Elena and Marcus write in during the scenario, not before.
    expect(seed.concerns.some((c) => c.patientId === 'pt-elena' || c.patientId === 'pt-marcus')).toBe(false);
    expect(seed.standby.find((e) => e.patientId === 'pt-priya')).toMatchObject({ modality: 'MR', durationMin: 25, noticeMin: 130 });
  });

  it('has the gaps the golden tests and scenario need (§7.5, §11)', () => {
    const gapAfter = (scannerId: string, endHHmm: string) => {
      const s = scannerSlots(scannerId);
      const i = s.findIndex((x) => x.end === `2026-12-01T${endHHmm}:00-06:00`);
      expect(i, `${scannerId} slot ending ${endHHmm}`).toBeGreaterThanOrEqual(0);
      return s[i + 1].start;
    };
    expect(gapAfter('MR-2', '10:15')).toBe('2026-12-01T10:30:00-06:00');        // Elena next
    expect(scannerSlots('MR-2').find((s) => s.start > '2026-12-01T10:31')!.start).toBe('2026-12-01T11:30:00-06:00'); // T8 end
    expect(gapAfter('MR-2', '12:20')).toBe('2026-12-01T14:10:00-06:00');         // T1/T2
    expect(gapAfter('CT-1', '09:40')).toBe('2026-12-01T10:05:00-06:00');         // T4
    expect(gapAfter('CT-1', '12:00')).toBe('2026-12-01T13:30:00-06:00');         // T5
    expect(gapAfter('CT-2', '12:10')).toBe('2026-12-01T13:40:00-06:00');         // fleet rule
    expect(gapAfter('MR-1', '19:00')).toBe('2026-12-02T07:00:00-06:00');         // T6
  });

  it('has MR-1 in its overnight standby nap with the T6 numbers', () => {
    const nap = seed.naps.find((n) => n.scannerId === 'MR-1' && n.kind === 'overnight')!;
    expect(nap).toMatchObject({
      lowPowerId: 'standby', status: 'napping',
      napStart: '2026-11-30T19:02:00-06:00', wakeStart: '2026-12-01T06:30:00-06:00', readyAt: '2026-12-01T06:45:00-06:00',
    });
    expect(minutesBetween(nap.napStart, nap.wakeStart)).toBe(688);
    expect(nap.projectedKwh).toBeCloseTo(57.333, 2);
    expect(seed.scanners.find((s) => s.id === 'MR-1')!.power).toMatchObject({ state: 'napping', lowPowerId: 'standby' });
  });

  it('tucks in every eligible scanner overnight (engine-computed): napping at 6:00 AM, ready by 6:45 AM', () => {
    const byScanner = Object.fromEntries(seed.naps.map((n) => [n.scannerId, n]));
    expect(Object.keys(byScanner).sort()).toEqual(['CT-1', 'CT-2', 'MR-1', 'MR-2', 'MR-3']);
    for (const n of seed.naps) {
      expect(n).toMatchObject({ kind: 'overnight', status: 'napping', gapStart: '2026-11-30T19:00:00-06:00' });
      expect(n.reasons).toContain('overnight');
      expect(compareISO(n.napStart, seed.clock.now)).toBeLessThanOrEqual(0);
      expect(compareISO(seed.clock.now, n.wakeStart)).toBeLessThan(0);
      expect(n.readyAt).toBe('2026-12-01T06:45:00-06:00');   // first slots start at 7:00 AM
      const sc = seed.scanners.find((s) => s.id === n.scannerId)!;
      expect(sc.power).toMatchObject({ state: 'napping', lowPowerId: n.lowPowerId, since: n.napStart });
    }
    // On call: quick-wake eco only (§7.3). CT: deepest state (shutdown).
    expect(byScanner['MR-3']).toMatchObject({ lowPowerId: 'eco', wakeStart: '2026-12-01T06:40:00-06:00' });
    expect(byScanner['MR-3'].reasons).toContain('on_call_quick_wake_only');
    expect(byScanner['MR-2']).toMatchObject({ lowPowerId: 'standby', wakeStart: '2026-12-01T06:25:00-06:00' });
    expect(byScanner['CT-1'].lowPowerId).toBe('shutdown');
    expect(byScanner['CT-2'].lowPowerId).toBe('shutdown');
    expect(seed.scanners.find((s) => s.id === 'CT-ED')!.power.state).toBe('ready');
  });

  it('has 7 days of history covering every scanner', () => {
    expect(seed.history.map((h) => h.date)).toEqual([
      '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30',
    ]);
    for (const h of seed.history) {
      expect(h.perScanner.map((p) => p.scannerId)).toEqual(seed.scanners.map((s) => s.id));
      const ed = h.perScanner.find((p) => p.scannerId === 'CT-ED')!;
      expect(ed.realizedKwh + ed.missedKwh).toBe(0);
    }
  });

  it("keeps another MR scanner busy during MR-2's naps, so the fleet rule never blocks them (§7.3)", () => {
    // MR-2's eco nap before Priya (T3) and its lunch standby nap before Marcus (T1/T2), from nap start to ready.
    const windows = [
      ['2026-12-01T10:16:00-06:00', '2026-12-01T10:35:00-06:00'],
      ['2026-12-01T12:22:00-06:00', '2026-12-01T13:55:00-06:00'],
    ];
    const others = seed.slots.filter((s) => s.scannerId === 'MR-1' || s.scannerId === 'MR-3');
    for (const [from, to] of windows) {
      for (let m = toMs(from); m < toMs(to); m += 60_000) {
        const busy = others.some((s) => toMs(s.start) <= m && m < toMs(s.end));
        expect(busy, `no other MR scanner busy at ${toZonedISO(m)}`).toBe(true);
      }
    }
  });

  it('records who owns seeded concerns and when they were assigned', () => {
    const names = STAFF.map((s) => s.name);
    for (const c of seed.concerns) {
      if (!c.assignee) continue;
      expect(names).toContain(c.assignee);
      expect(c.assignedAt).toMatch(ISO_RE);
      expect(compareISO(c.createdAt, c.assignedAt!)).toBeLessThan(0);
    }
  });

  it('#26: has an open overrun-prone concern before the MR-1 lunch gap, so L3 shows on /day', () => {
    const c = seed.concerns.find((x) => x.slotId === 'MR-1-1201-1115')!;
    expect(c).toMatchObject({ category: 'pain_positioning', status: 'assigned', assignee: 'Omar F.', ownerRole: 'technologist' });
    expect(c.assignedAt).toMatch(ISO_RE);
    // At 11:00 the planned MR-1 lunch nap (gap 12:00 → 1:00 PM) drops to medium confidence (§7.2 step 7, L3).
    const now = '2026-12-01T11:00:00-06:00';
    const { naps } = planNaps({ ...seed, clock: { ...seed.clock, now } }, now, resolveAssumptions());
    const lunch = naps.find((n) => n.id === 'nap-MR-1-MR-1-1201-1300')!;
    expect(lunch).toMatchObject({ status: 'planned', lowPowerId: 'eco', confidence: 'medium' });
    expect(lunch.reasons).toContain('conf_overrun_risk');
    // No scripted nap is touched: the MR-2 lunch nap (T1/T2) and the CT-1 nap (T5) keep high confidence.
    expect(naps.find((n) => n.scannerId === 'MR-2' && n.nextSlotId === 'slot-marcus')!.confidence).toBe('high');
    expect(naps.find((n) => n.scannerId === 'CT-1' && n.gapStart === '2026-12-01T12:00:00-06:00')!.confidence).toBe('high');
  });

  it('has standby patients who opened their link (a rescued slot is never "no response")', () => {
    for (const e of seed.standby) {
      expect(seed.patients.find((p) => p.id === e.patientId)!.linkOpenedAt).toMatch(ISO_RE);
    }
  });

  it('has a feedback score for every history day', () => {
    for (const h of seed.history) {
      expect(h.feedbackHelpfulPct).toBeGreaterThanOrEqual(0);
      expect(h.feedbackHelpfulPct).toBeLessThanOrEqual(100);
    }
  });

  it('starts the sim at 6:00 AM on the demo day, paused', () => {
    expect(seed.clock).toEqual({ now: '2026-12-01T06:00:00-06:00', speed: 60, playing: false });
  });
});
