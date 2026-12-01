/**
 * npm run seed → data/seed.json
 *
 * Deterministic (seeded RNG, fixed demo date): same output on every run.
 * All data is synthetic. Lakeside Imaging is fictional; names are invented.
 *
 * Phase 0 seed (docs/tasks/EGE.md): six scanners, the demo day's schedule with
 * the hero slots (Elena, Marcus) and the golden-test gaps, a few concerns, the
 * standby list, every scanner's overnight nap computed with the PowerNap engine
 * (MR-1 is T6), and 7 days of synthetic history.
 *
 * Run with Node's built-in TypeScript support: node scripts/gen-seed.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_ASSUMPTIONS, DEMO_DATE, RESOLVE_BY_OFFSET_MIN, resolveAssumptions } from '../src/lib/config.ts';
import { addDays, addMinutes, atLocal, minutesBetween, toMs } from '../src/lib/format.ts';
import { planNaps } from '../src/engine/powernap.ts';
import type {
  AppState, Concern, ConcernCategory, DaySummary, LowPowerState, Nap, Patient, Scanner,
  ScannerProfile, Slot, SlotPriority, StandbyEntry,
} from '../src/lib/types.ts';

const ROOT = new URL('..', import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, ROOT), 'utf8'));

// ── Seeded RNG (mulberry32) ─────────────────────────────────────────────────

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261201);
const rInt = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];
const round3 = (x: number) => Math.round(x * 1000) / 1000;

// ── Inputs ──────────────────────────────────────────────────────────────────

const profiles: ScannerProfile[] = read('data/scanner-profiles.json').scanners;
const standbyFile: {
  entries: (Omit<StandbyEntry, 'patientId'> & { patient: Patient })[];
} = read('data/standby-list.json');

const DAY = DEMO_DATE;                       // 2026-12-01, a Tuesday
const NEXT_DAY = addDays(DAY, 1);
const PREV_DAY = addDays(DAY, -1);
const t = (hhmm: string, date = DAY) => atLocal(date, hhmm);
const mmdd = (date: string) => date.slice(5).replace('-', '');

// ── Name pools (synthetic; display names are "First L.") ───────────────────

const FIRST = [
  'Avery', 'Jordan', 'Sam', 'Maya', 'Luis', 'Noor', 'Chen', 'Fatima', 'Owen', 'Iris', 'Mateo', 'Hana',
  'Ravi', 'Zoe', 'Kofi', 'Ana', 'Ben', 'Clara', 'Diego', 'Elif', 'Femi', 'Gita', 'Hugo', 'Ines',
  'Jonas', 'Kira', 'Leo', 'Mina', 'Nico', 'Olga', 'Paolo', 'Quinn', 'Rhea', 'Sven', 'Tara', 'Umar',
  'Vera', 'Wen', 'Xavi', 'Yara', 'Zane', 'Amir', 'Bea', 'Cyrus', 'Dina', 'Emil', 'Freya', 'Gabe',
  'Hiro', 'Isla',
] as const;
const INITIALS = 'ABCDEFGHJKLMNPRSTVWY'.split('');
const usedNames = new Set(['Elena M.', 'Marcus B.', ...standbyFile.entries.map((e) => e.patient.displayName)]);
function newName(): string {
  for (;;) {
    const n = `${pick(FIRST)} ${pick(INITIALS)}.`;
    if (!usedNames.has(n)) { usedNames.add(n); return n; }
  }
}
const usedTokens = new Set(['k7q2m9xa', 'r3x8p2wd', ...standbyFile.entries.map((e) => e.patient.token)]);
function newToken(): string {
  const abc = 'abcdefghjkmnpqrstvwxyz23456789';
  for (;;) {
    let s = '';
    for (let i = 0; i < 8; i++) s += abc[Math.floor(rng() * abc.length)];
    if (!usedTokens.has(s)) { usedTokens.add(s); return s; }
  }
}

// ── Exams ───────────────────────────────────────────────────────────────────

const EXAMS = {
  MR: ['MRI knee', 'MRI lumbar spine', 'MRI cervical spine', 'MRI shoulder', 'MRI brain', 'MRI hip'],
  MRc: ['MRI brain with contrast', 'MRI abdomen with contrast', 'MRI prostate with contrast', 'MRI pelvis with contrast', 'MRI breast with contrast'],
  CT: ['CT head', 'CT chest', 'CT sinus', 'CT kidney stone', 'CT lumbar spine'],
  CTc: ['CT abdomen and pelvis with contrast', 'CT chest with contrast', 'CT angiography chest'],
  ED: ['CT head (stroke protocol)', 'CT abdomen and pelvis', 'CT cervical spine', 'CT chest (PE protocol)'],
} as const;

// ── Demo-day schedule ───────────────────────────────────────────────────────
// [start, end, flags]. Flags: c = contrast, qa, svc = service, wb = needs wide bore, stat, urgent.
// Gaps are placed for the golden tests (CLAUDE.md §7.5) and the scenario (§11):
//   MR-2 10:15–10:30 then Elena 10:30–11:15; next busy 11:30 (T3 after backfill, T8 without)
//   MR-2 12:20 → Marcus 2:10 PM (T1/T2) · CT-1 9:40–10:05 (T4) and 12:00–1:30 PM (T5)
//   CT-2 12:10–1:40 PM (fleet-rule refusal) · MR-1 last slot ends 7:00 PM, first tomorrow 7:00 AM (T6)
type Row = [string, string, string?];
const SCHEDULE: Record<string, Row[]> = {
  'MR-1': [
    ['07:00', '07:45'], ['07:45', '08:30', 'wb'], ['08:30', '09:30', 'c'], ['09:30', '10:15'], ['10:15', '11:00'],
    ['11:15', '12:00'], ['13:00', '13:45', 'wb'], ['13:45', '14:45', 'c'], ['14:45', '15:30'], ['15:30', '16:15'],
    ['16:30', '17:15'], ['17:15', '18:00'], ['18:00', '19:00', 'c'],
  ],
  'MR-2': [
    ['07:00', '07:45'], ['07:45', '08:30'], ['08:30', '09:30', 'c'], ['09:30', '10:15'],
    ['10:30', '11:15', 'elena'], ['11:30', '12:20', 'c'], ['14:10', '14:55', 'marcus'],
    ['15:00', '15:45'], ['15:45', '16:45', 'c'], ['16:45', '17:30'], ['17:30', '18:15'], ['18:15', '19:00'],
  ],
  // MR-3 stays busy over lunch so MR-2's lunch nap (T1/T2) never meets the fleet rule.
  'MR-3': [
    ['07:00', '07:30', 'qa'], ['07:30', '08:30', 'urgent'], ['08:45', '09:45', 'c'], ['10:00', '11:00'],
    ['11:15', '12:00', 'urgent'], ['12:00', '13:00', 'urgent'], ['13:00', '14:00', 'c'], ['14:15', '15:00'],
    ['15:30', '16:30'], ['17:00', '18:00'],
  ],
  'CT-1': [
    ['07:00', '07:25'], ['07:30', '07:55'], ['08:00', '08:25', 'c'], ['08:30', '08:55'], ['09:00', '09:20'],
    ['09:20', '09:40'], ['10:05', '10:30', 'c'], ['10:30', '10:55'], ['11:00', '11:25'], ['11:30', '12:00', 'c'],
    ['13:30', '13:55'], ['14:00', '14:25'], ['14:30', '14:55', 'c'], ['15:00', '15:25'], ['15:30', '15:55'],
    ['16:00', '16:25'], ['16:30', '16:55', 'c'], ['17:00', '17:25'], ['17:30', '17:55'], ['18:00', '18:25'],
    ['18:30', '19:00'],
  ],
  'CT-2': [
    ['07:00', '07:30', 'urgent'], ['07:30', '08:00'], ['08:00', '08:30', 'svc'], ['08:45', '09:15', 'c'],
    ['09:30', '10:00'], ['10:00', '10:30', 'urgent'], ['10:45', '11:15', 'c'], ['11:15', '11:45'], ['11:45', '12:10'],
    ['13:40', '14:10'], ['14:10', '14:40', 'c'], ['15:00', '15:30'], ['15:30', '16:00', 'urgent'], ['16:15', '16:45'],
    ['17:00', '17:30'], ['17:45', '18:15'], ['18:30', '19:00'],
  ],
  'CT-ED': [
    ['07:10', '07:25', 'stat'], ['08:05', '08:20', 'urgent'], ['09:30', '09:45', 'stat'], ['11:00', '11:20', 'urgent'],
    ['12:45', '13:00', 'stat'], ['14:20', '14:40', 'urgent'], ['16:10', '16:25', 'stat'], ['18:05', '18:20', 'urgent'],
    ['20:30', '20:45', 'stat'], ['23:10', '23:25', 'urgent'],
  ],
};
/** First slot tomorrow per scanner, so every overnight gap has an end. */
const TOMORROW_FIRST: Record<string, Row> = {
  'MR-1': ['07:00', '07:45'], 'MR-2': ['07:00', '07:45'], 'MR-3': ['07:30', '08:30', 'urgent'],
  'CT-1': ['07:00', '07:25'], 'CT-2': ['07:00', '07:30'], 'CT-ED': ['00:40', '00:55', 'urgent'],
};

// ── Patients and slots ──────────────────────────────────────────────────────

const patients: Patient[] = [
  { id: 'pt-elena', displayName: 'Elena M.', language: 'es', token: 'k7q2m9xa' },   // opens her link at 7:40 AM
  { id: 'pt-marcus', displayName: 'Marcus B.', language: 'en', token: 'r3x8p2wd', linkOpenedAt: t('18:12', addDays(DAY, -2)) },
];
const slots: Slot[] = [];
let patientSeq = 0;

function linkOpened(): string | undefined {
  if (rng() >= 0.85) return undefined;                                   // ~15% never open the link
  const day = addDays(DAY, -rInt(1, 3));
  return t(`${String(rInt(8, 20)).padStart(2, '0')}:${String(rInt(0, 11) * 5).padStart(2, '0')}`, day);
}

function makeSlot(scanner: ScannerProfile, date: string, [start, end, flag]: Row): Slot {
  const id = flag === 'elena' ? 'slot-elena' : flag === 'marcus' ? 'slot-marcus' : `${scanner.id}-${mmdd(date)}-${start.replace(':', '')}`;
  const base = { id, scannerId: scanner.id, start: t(start, date), end: t(end, date), status: 'scheduled' as const };

  if (flag === 'qa' || flag === 'svc') return { ...base, kind: flag === 'qa' ? 'qa' : 'service', priority: 'routine' };
  if (flag === 'elena') return { ...base, kind: 'exam', patientId: 'pt-elena', priority: 'routine', exam: { name: 'MRI lumbar spine', contrast: false } };
  if (flag === 'marcus') return { ...base, kind: 'exam', patientId: 'pt-marcus', priority: 'routine', exam: { name: 'MRI brain', contrast: false } };

  const isEd = scanner.alwaysReady;
  const contrast = flag === 'c';
  const pool = isEd ? EXAMS.ED : scanner.modality === 'MR' ? (contrast ? EXAMS.MRc : EXAMS.MR) : (contrast ? EXAMS.CTc : EXAMS.CT);
  const priority: SlotPriority = flag === 'stat' ? 'stat' : flag === 'urgent' ? 'urgent' : 'routine';
  const patient: Patient = {
    id: `pt-${String(++patientSeq).padStart(3, '0')}`,
    displayName: newName(),
    language: rng() < 0.12 ? 'es' : 'en',
    token: newToken(),
    ...(isEd ? {} : { linkOpenedAt: linkOpened() }),
  };
  if (!patient.linkOpenedAt) delete patient.linkOpenedAt;
  patients.push(patient);
  return {
    ...base, kind: 'exam', patientId: patient.id, priority,
    exam: { name: pick(pool), contrast, ...(flag === 'wb' ? { needs: ['wide-bore'] } : {}) },
  };
}

for (const sc of profiles) {
  for (const row of SCHEDULE[sc.id]) slots.push(makeSlot(sc, DAY, row));
  slots.push(makeSlot(sc, NEXT_DAY, TOMORROW_FIRST[sc.id]));
}

const standby: StandbyEntry[] = standbyFile.entries.map(({ patient, ...entry }) => {
  patients.push(patient);
  return { patientId: patient.id, ...entry };
});

// ── Concerns (a few, on non-hero slots; Elena and Marcus write in during the scenario) ─

const slotById = new Map(slots.map((s) => [s.id, s]));
function resolveBy(slotId: string, severity: Concern['severity']) {
  return addMinutes(slotById.get(slotId)!.start, -RESOLVE_BY_OFFSET_MIN[severity]);
}
function concernFor(
  n: number, slotId: string, c: Omit<Concern, 'id' | 'slotId' | 'patientId' | 'submissionId' | 'resolveBy' | 'source' | 'language' | 'englishText'>
    & { language?: string; englishText?: string },
): Concern {
  const slot = slotById.get(slotId)!;
  const patient = patients.find((p) => p.id === slot.patientId)!;
  // The patient must have opened the link before writing in.
  if (!patient.linkOpenedAt || minutesBetween(patient.linkOpenedAt, c.createdAt) < 0) {
    patient.linkOpenedAt = addMinutes(c.createdAt, -3);
  }
  return {
    id: `c-${String(n).padStart(4, '0')}`, submissionId: `sub-${String(n).padStart(4, '0')}`,
    slotId, patientId: patient.id, source: 'patient',
    language: c.language ?? 'en', englishText: c.englishText ?? c.rawText,
    resolveBy: resolveBy(slotId, c.severity),
    ...c,
  };
}

const concerns: Concern[] = [
  concernFor(1, 'MR-1-1201-0930', {
    createdAt: t('16:20', PREV_DAY),
    rawText: "I use a walker and can't get onto a high table by myself.",
    category: 'mobility_transfer', severity: 'needs_action', ownerRole: 'technologist', assignee: 'Omar F.', status: 'assigned',
    assignedAt: t('16:41', PREV_DAY),
    ai: {
      summary: 'Uses a walker; needs help transferring to the scanner table.',
      suggestedActions: ['Plan a two-person or lift-assisted transfer', 'Allow extra setup time'],
      redFlags: [],
      replyDraft: 'Thank you for telling us. A technologist will plan help getting you onto the table.',
      source: 'fallback',
    },
  }),
  concernFor(2, 'CT-1-1201-1005', {
    createdAt: t('11:40', PREV_DAY),
    rawText: 'Last time I had contrast dye I got hives.',
    category: 'contrast_allergy', severity: 'blocker', ownerRole: 'radiologist', assignee: 'Ruth P.', status: 'resolved',
    assignedAt: t('12:05', PREV_DAY),
    ai: {
      summary: 'Reports hives after a previous contrast injection.',
      suggestedActions: ['Radiologist to review prior reaction', 'Decide on premedication or non-contrast protocol'],
      redFlags: ['prior contrast reaction'],
      replyDraft: 'Thank you for telling us. A radiologist will review this before your scan, and a nurse will contact you.',
      source: 'fallback',
    },
    reply: {
      text: 'Thank you for telling us. A radiologist reviewed this and a nurse will call you today with instructions.',
      approvedBy: 'Ruth P.', at: t('15:05', PREV_DAY),
    },
    resolution: {
      outcome: 'plan_in_place',
      note: 'Radiologist reviewed the prior reaction and recorded a premedication plan. Nurse called the patient with instructions.',
      extraSetupMin: 0, by: 'Ruth P.', at: t('15:05', PREV_DAY),
    },
  }),
  concernFor(3, 'MR-3-1201-0845', {
    createdAt: t('05:50', DAY),
    rawText: 'I get really nervous in tight spaces. Can someone talk me through it?',
    category: 'claustrophobia_anxiety', severity: 'needs_action', ownerRole: 'nurse', status: 'new',
    ai: {
      summary: 'Anxious in tight spaces; asks for support during the scan.',
      suggestedActions: ['Nurse to call and discuss comfort options', 'Offer music, eye mask or a support person'],
      redFlags: [],
      replyDraft: 'Thank you for telling us. A nurse will reach out to talk about ways to make the scan easier.',
      source: 'fallback',
    },
  }),
  concernFor(4, 'MR-1-1201-1530', {
    createdAt: t('19:10', addDays(DAY, -2)),
    rawText: 'Where do I park and which entrance should I use?',
    category: 'logistics', severity: 'info', ownerRole: 'scheduler', assignee: 'Kim L.', status: 'resolved',
    assignedAt: t('08:30', PREV_DAY),
    ai: {
      summary: 'Asks about parking and which entrance to use.',
      suggestedActions: ['Send parking and entrance directions'],
      redFlags: [],
      replyDraft: 'Thank you for asking. Our scheduling team will send you parking and entrance directions.',
      source: 'fallback',
    },
    reply: {
      text: 'Park in the visitor garage on Level 2 and use the Imaging entrance next to the main lobby.',
      approvedBy: 'Kim L.', at: t('09:15', PREV_DAY),
    },
    resolution: { outcome: 'info_given', note: 'Directions sent.', extraSetupMin: 0, by: 'Kim L.', at: t('09:15', PREV_DAY) },
  }),
  // Open and overrun-prone, on the slot right before MR-1's 12:00–1:00 PM gap, so the planned
  // MR-1 lunch nap on /day shows L3 (medium confidence, conf_overrun_risk). No scripted beat uses MR-1 at noon.
  concernFor(5, 'MR-1-1201-1115', {
    createdAt: t('17:30', PREV_DAY),
    rawText: 'My knee hurts when it is straight for a long time. I may need to move during the scan.',
    category: 'pain_positioning', severity: 'needs_action', ownerRole: 'technologist', assignee: 'Omar F.', status: 'assigned',
    assignedAt: t('17:52', PREV_DAY),
    ai: {
      summary: 'Knee pain when held straight for long; may need positioning support.',
      suggestedActions: ['Plan cushions or a knee support', 'Allow extra positioning time'],
      redFlags: [],
      replyDraft: 'Thank you for telling us. A technologist will plan ways to keep you comfortable during the scan.',
      source: 'fallback',
    },
  }),
];

// ── Naps and power states ───────────────────────────────────────────────────
// Savings follow CLAUDE.md §7.2 step 4 so seeded numbers match the engine.

const A = DEFAULT_ASSUMPTIONS;
function savedKwh(readyKw: number, s: LowPowerState, napMin: number): number {
  return (readyKw - s.kw) * napMin / 60 - (s.wakeKwh ?? 0);
}
/** Best feasible state for a gap of `gapMin` before the next patient (no extra setup). */
function bestNap(sc: ScannerProfile, gapMin: number, quickOnly: boolean) {
  let best: { state: LowPowerState; napMin: number; saved: number } | undefined;
  for (const s of sc.lowPower) {
    if (quickOnly && s.wakeMin > 5) continue;
    const napMin = gapMin - A.PREP_LEAD_MIN - A.SAFETY_BUFFER_MIN - s.wakeMin - s.enterMin;
    const saved = savedKwh(sc.readyKw, s, napMin);
    if (napMin < A.MIN_NAP_MIN || saved < A.MIN_SAVED_KWH) continue;
    if (!best || saved > best.saved) best = { state: s, napMin, saved };
  }
  return best;
}

// Overnight tuck-ins from Nov 30, 7:00 PM, computed with the PowerNap engine itself
// (planNaps at 7:00 PM, the end of every scanner's last slot; Nov 30's slots are not in
// the seed). At the seed clock (6:00 AM) each nap is `napping`, so no scanner shows an
// unanswered early-morning offer. MR-1 is T6 (standby 7:02 PM → wake 6:30 AM, ready
// 6:45 AM, 57.333 kWh); MR-3 is on call and gets eco only; CT-ED is always ready.
const CLOCK_START = t('06:00');
const TUCK_IN_AT = t('19:00', PREV_DAY);
const asScanner = (p: ScannerProfile): Scanner => ({ ...p, power: { state: 'ready', since: TUCK_IN_AT } });
const tuckInPlan = planNaps({
  version: 0, clock: { now: TUCK_IN_AT, speed: 60, playing: false },
  scanners: profiles.map(asScanner), patients, slots, concerns: [], naps: [], gapDecisions: [], standby: [],
  prepTips: [], assumptions: {}, history: [], log: [],
}, TUCK_IN_AT, resolveAssumptions());
const naps: Nap[] = tuckInPlan.naps
  .filter((n) => n.kind === 'overnight')
  .map(({ offeredAt: _offeredAt, ...n }): Nap => {
    void _offeredAt;
    // Accepted at 7:00 PM; by 6:00 AM it is in the state (or already waking).
    const status = toMs(n.wakeStart) <= toMs(CLOCK_START) ? 'waking' : 'napping';
    return { ...n, status };
  });

const scanners: Scanner[] = profiles.map((p) => {
  const nap = naps.find((n) => n.scannerId === p.id);
  return {
    ...p,
    power: nap
      ? { state: nap.status === 'waking' ? 'waking' : 'napping', lowPowerId: nap.lowPowerId, since: nap.status === 'waking' ? nap.wakeStart : nap.napStart }
      : { state: 'ready', since: CLOCK_START },
  };
});

// ── 7 days of synthetic history (Nov 24–30) ─────────────────────────────────
// Opportunities use the same saving formula; acceptance rises through the week
// so the trend chart has something to show. Weekends run lighter.

const CATEGORY_WEIGHTS: [ConcernCategory, number][] = [
  ['claustrophobia_anxiety', 5], ['prep_instructions', 4], ['logistics', 4], ['pain_positioning', 3],
  ['mobility_transfer', 2], ['implant_device', 2], ['contrast_allergy', 2], ['language_interpreter', 2],
  ['kidney_function', 1], ['sedation_medication', 1], ['metal_foreign_body', 1], ['pregnancy_breastfeeding', 1],
  ['other', 1],
];
const weightTotal = CATEGORY_WEIGHTS.reduce((s, [, w]) => s + w, 0);
function pickCategory(): ConcernCategory {
  let r = rng() * weightTotal;
  for (const [c, w] of CATEGORY_WEIGHTS) { if ((r -= w) < 0) return c; }
  return 'other';
}

const history: DaySummary[] = [];
for (let i = 0; i < 7; i++) {
  const date = addDays(DAY, i - 7);
  const trend = i / 6;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const weekend = dow === 0 || dow === 6;
  const load = weekend ? 0.4 : 1;

  const perScanner = profiles.map((sc) => {
    let realized = 0;
    let missed = 0;
    if (!sc.alwaysReady && sc.lowPower.length) {
      const offer = (saved: number, pAccept: number) => {
        if (rng() < pAccept) realized += saved;
        else if (rng() >= 0.3) missed += saved;   // ~30% of declines are exempt (patient care first)
      };
      const overnight = bestNap(sc, 12 * 60, sc.onCall);
      if (overnight) offer(overnight.saved, 0.6 + 0.35 * trend);
      const gaps = weekend ? rInt(2, 4) : rInt(1, 3);
      for (let g = 0; g < gaps; g++) {
        const nap = bestNap(sc, rInt(25, 95), sc.onCall);
        if (nap) offer(nap.saved, 0.5 + 0.35 * trend);
      }
    }
    return { scannerId: sc.id, realizedKwh: round3(realized), missedKwh: round3(missed) };
  });

  const concernsByCategory: Partial<Record<ConcernCategory, number>> = {};
  const total = Math.round(rInt(17, 25) * load);
  for (let k = 0; k < total; k++) {
    const c = pickCategory();
    concernsByCategory[c] = (concernsByCategory[c] ?? 0) + 1;
  }

  history.push({
    date,
    slotsRescued: weekend ? rInt(0, 1) : rInt(0, 2),
    resolvedBeforeArrivalPct: Math.round(62 + 22 * trend + rng() * 6 - 3),
    medianMinToOwner: Math.round(48 - 24 * trend + rng() * 8 - 4),
    perScanner,
    concernsByCategory,
    feedbackHelpfulPct: Math.round(76 + 14 * trend + rng() * 6 - 3),
  });
}

// ── Write ───────────────────────────────────────────────────────────────────

const state: AppState = {
  version: 1,
  clock: { now: CLOCK_START, speed: 60, playing: false },
  scanners, patients, slots, concerns, naps,
  gapDecisions: [], standby, prepTips: [], assumptions: {},
  history, log: [],
};

const out = new URL('data/seed.json', ROOT);
const json = JSON.stringify(state, null, 2) + '\n';

// `--check` (part of npm run check): fail if data/seed.json is not what this script makes.
if (process.argv.includes('--check')) {
  let current = '';
  try { current = readFileSync(out, 'utf8').replace(/\r\n/g, '\n'); } catch { /* missing */ }
  if (current !== json) {
    console.error('data/seed.json is out of date with scripts/gen-seed.ts. Run `npm run seed` and commit the result.');
    process.exit(1);
  }
  console.log('seed check: ok');
  process.exit(0);
}

writeFileSync(out, json);
console.log(
  `seed.json: ${scanners.length} scanners, ${slots.length} slots, ${patients.length} patients, ` +
  `${concerns.length} concerns, ${standby.length} standby, ${naps.length} naps, ${history.length} history days`,
);
