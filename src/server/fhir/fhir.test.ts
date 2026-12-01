/**
 * FHIR R4 export (P2-19): every exported resource is checked against the R4 rules for its
 * type (required elements, required value sets, invariants, id and dateTime formats, no empty
 * JSON values, resolvable references), across the seed and three moments of the scripted day.
 * Then the mapping of the demo's hero beats, the search semantics, and the privacy rule that a
 * patient's link token never leaves the server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMinutes, toMs } from '@/lib/format';
import {
  CONCERN_STATUSES, SLOT_STATUSES, type AppState, type Concern, type Slot,
} from '@/lib/types';
import { advance, stopClockLoop } from '../clock';
import { ensureScenarioRunner, resetScenarioRunnerForTests } from '../scenario';
import { loadSeed } from '../seed';
import { dispatch, getState, resetStoreForTests } from '../store';
import { advanceTo, at } from '../test-helpers';
import { CS, DICOM_DCM, EXT, SIMULATED_DATA, UCUM } from './codes';
import { EXPORTED_TYPES, indexState, resourcesOf } from './map';
import { capabilities, dateRange, read, search, type FhirResult } from './search';
import {
  APPOINTMENT_STATUSES, DEVICE_NAME_TYPES, DEVICE_STATUSES, PARTICIPANT_REQUIRED, PARTICIPATION_STATUSES,
  REQUEST_PRIORITIES, TASK_INTENTS, TASK_STATUSES,
  type Appointment, type Bundle, type Device, type ExportedResource, type OperationOutcome, type Patient, type Task,
} from './types';

const BASE = 'http://localhost:3000/api/fhir';

// ── R4 conformance checker ──────────────────────────────────────────────────

const ID = /^[A-Za-z0-9\-.]{1,64}$/;
/** dateTime with a time: seconds and a zone are required (R4 datatypes). */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const REFERENCE = /^(Task|Appointment|Device|Patient)\/[A-Za-z0-9\-.]{1,64}$/;
const VALUE_KEYS = (o: object) => Object.keys(o).filter((k) => k.startsWith('value'));

/**
 * Generic FHIR JSON rules on any body (resource, Bundle, CapabilityStatement, OperationOutcome):
 * no null, no empty or whitespace-only string, no empty array or object (json.html, ele-1);
 * codings have an absolute system and a code; references are Type/id and resolve in `exported`;
 * extensions have an absolute url and exactly one value[x]; quantities are UCUM.
 */
function walkJson(v: unknown, path: string, exported: Set<string>, fail: (msg: string) => void): void {
  if (v === null || v === undefined) return fail(`${path} is ${v}`);
  if (typeof v === 'string' && v.trim() === '') return fail(`${path} is an empty string`);
  if (typeof v === 'number' && !Number.isFinite(v)) return fail(`${path} is not a finite number`);
  if (Array.isArray(v)) {
    if (!v.length) fail(`${path} is an empty array`);
    v.forEach((x, i) => walkJson(x, `${path}[${i}]`, exported, fail));
    return;
  }
  if (typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if (!Object.keys(o).length) fail(`${path} is an empty object`);
  if ('coding' in o) {
    for (const c of o.coding as { system?: string; code?: string }[]) {
      if (!c.system || !/^(https?:\/\/|urn:)/.test(c.system)) fail(`${path}.coding has no absolute system`);
      if (!c.code) fail(`${path}.coding has no code`);
    }
  }
  if ('reference' in o) {
    const ref = o.reference as string;
    if (!REFERENCE.test(ref)) fail(`${path}.reference "${ref}" is not Type/id`);
    else if (!exported.has(ref)) fail(`${path}.reference "${ref}" does not resolve`);
  }
  if (/extension\[\d+\]$/.test(path)) {
    if (!/^https?:\/\//.test(String(o.url))) fail(`${path}.url is not an absolute URL`);
    if (VALUE_KEYS(o).length !== 1) fail(`${path} must have exactly one value[x]`);
  }
  for (const key of ['valueQuantity', 'valueDuration']) {
    const qs = key in o ? ([] as unknown[]).concat(o[key]) as { system?: string; code?: string; value?: number }[] : [];
    for (const q of qs) {
      if (q.system !== UCUM || !q.code || typeof q.value !== 'number') fail(`${path}.${key} is not a UCUM quantity`);
    }
  }
  for (const [k, x] of Object.entries(o)) walkJson(x, `${path}.${k}`, exported, fail);
}

/** Problems with one resource, or [] if it follows the R4 rules we rely on. */
function conformance(r: ExportedResource, exported: Set<string>): string[] {
  const p: string[] = [];
  const fail = (msg: string) => p.push(`${r.resourceType}/${r.id}: ${msg}`);

  if (!ID.test(r.id)) fail(`id "${r.id}" is not a FHIR id`);
  if (!r.meta.security?.some((c) => c.system === SIMULATED_DATA.system && c.code === 'HTEST')) fail('no HTEST security label');
  walkJson(r, r.resourceType, exported, fail);

  const dt = (v: string | undefined, name: string) => { if (v !== undefined && !DATE_TIME.test(v)) fail(`${name} "${v}" is not a dateTime with seconds and zone`); };

  switch (r.resourceType) {
    case 'Task': {
      if (!(TASK_STATUSES as readonly string[]).includes(r.status)) fail(`status ${r.status}`);
      if (!(TASK_INTENTS as readonly string[]).includes(r.intent)) fail(`intent ${r.intent}`);
      if (r.priority && !(REQUEST_PRIORITIES as readonly string[]).includes(r.priority)) fail(`priority ${r.priority}`);
      dt(r.authoredOn, 'authoredOn'); dt(r.lastModified, 'lastModified');
      dt(r.executionPeriod?.start, 'executionPeriod.start'); dt(r.executionPeriod?.end, 'executionPeriod.end');
      dt(r.restriction?.period?.end, 'restriction.period.end');
      // inv-1
      if (r.lastModified && r.authoredOn && toMs(r.lastModified) < toMs(r.authoredOn)) fail('inv-1: lastModified before authoredOn');
      if (r.executionPeriod?.start && r.executionPeriod.end && toMs(r.executionPeriod.end) < toMs(r.executionPeriod.start)) fail('per-1: period end before start');
      for (const param of [...(r.input ?? []), ...(r.output ?? [])]) {
        if (!param.type) fail('input/output without type');
        if (VALUE_KEYS(param).length !== 1) fail('input/output must have exactly one value[x]');
      }
      break;
    }
    case 'Appointment': {
      if (!(APPOINTMENT_STATUSES as readonly string[]).includes(r.status)) fail(`status ${r.status}`);
      if (!r.participant.length) fail('participant is 1..*');
      for (const part of r.participant) {
        if (!part.actor) fail('app-1: participant without type or actor');
        if (!(PARTICIPATION_STATUSES as readonly string[]).includes(part.status)) fail(`participant.status ${part.status}`);
        if (!(PARTICIPANT_REQUIRED as readonly string[]).includes(part.required)) fail(`participant.required ${part.required}`);
      }
      if (!!r.start !== !!r.end) fail('app-2: start and end together');
      if (!(r.start && r.end) && !['proposed', 'cancelled', 'waitlist'].includes(r.status)) fail('app-3: start/end missing');
      // app-4, stricter than its FHIRPath (which tests 'no-show'): only cancelled appointments.
      if (r.cancelationReason && r.status !== 'cancelled') fail('app-4: cancelationReason on a non-cancelled appointment');
      if (r.priority !== undefined && (!Number.isInteger(r.priority) || r.priority < 0)) fail('priority is unsignedInt');
      if (r.minutesDuration !== undefined && (!Number.isInteger(r.minutesDuration) || r.minutesDuration < 1)) fail('minutesDuration is positiveInt');
      dt(r.start, 'start'); dt(r.end, 'end');
      if (r.start && r.end && toMs(r.end) <= toMs(r.start)) fail('end not after start');
      break;
    }
    case 'Device':
      if (!(DEVICE_STATUSES as readonly string[]).includes(r.status)) fail(`status ${r.status}`);
      for (const n of r.deviceName) if (!(DEVICE_NAME_TYPES as readonly string[]).includes(n.type)) fail(`deviceName.type ${n.type}`);
      break;
    case 'Patient':
      if (!r.name.every((n) => n.text)) fail('name without text');
      break;
  }
  return p;
}

function exportAll(state: AppState): ExportedResource[] {
  const ix = indexState(state);
  return EXPORTED_TYPES.flatMap((t) => resourcesOf(state, t, ix));
}

const exportedRefs = (state: AppState) => new Set(exportAll(state).map((r) => `${r.resourceType}/${r.id}`));

function problemsIn(state: AppState): string[] {
  const refs = exportedRefs(state);
  return exportAll(state).flatMap((r) => conformance(r, refs));
}

/** Problems with a whole response body: the generic rules everywhere, plus Bundle and resource rules. */
function bodyProblems(body: unknown, exported: Set<string>): string[] {
  const p: string[] = [];
  const b = body as { resourceType: string };
  walkJson(b, b.resourceType, exported, (msg) => p.push(msg));
  if (b.resourceType === 'Bundle') {
    const bundleBody = b as Bundle;
    if (bundleBody.type !== 'searchset') p.push('Bundle.type');
    if (!Number.isInteger(bundleBody.total) || bundleBody.total < (bundleBody.entry?.length ?? 0)) p.push('Bundle.total');
    if (!DATE_TIME.test(bundleBody.timestamp)) p.push('Bundle.timestamp is not an instant');
    const urls = (bundleBody.entry ?? []).map((e) => e.fullUrl);
    if (new Set(urls).size !== urls.length) p.push('bdl-7: fullUrl not unique');
    for (const e of bundleBody.entry ?? []) {
      if (!e.fullUrl.endsWith(`/${e.resource.resourceType}/${e.resource.id}`)) p.push(`fullUrl ${e.fullUrl} disagrees with the id`);
      p.push(...conformance(e.resource, exported));
    }
  }
  if (b.resourceType === 'OperationOutcome') {
    for (const i of (b as OperationOutcome).issue) {
      if (!['fatal', 'error', 'warning', 'information'].includes(i.severity) || !i.code) p.push('OperationOutcome.issue');
    }
  }
  return p;
}

const bundle = (res: FhirResult): Bundle => {
  expect(res.status).toBe(200);
  return res.body as Bundle;
};
const ids = (res: FhirResult) => (bundle(res).entry ?? []).map((e) => e.resource.id);
const find = (state: AppState, type: string, params: Record<string, string> | [string, string][] = {}, strict = false) =>
  search(state, { base: BASE, type, params: new URLSearchParams(params), strict });

// ── The scripted day, captured at a few moments ─────────────────────────────

const snapshots = new Map<string, AppState>();

beforeAll(() => {
  resetStoreForTests();
  resetScenarioRunnerForTests();
  ensureScenarioRunner();
  dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
  const want = new Set(['08:00', '10:20', '11:30', '12:45', '19:05']);
  for (let t = at('06:00'); toMs(t) < toMs(at('19:05'));) {
    t = addMinutes(t, 1);
    advance(t);
    const hhmm = t.slice(11, 16);
    if (want.has(hhmm)) snapshots.set(hhmm, getState());
  }
});
afterAll(() => stopClockLoop());

const snap = (hhmm: string): AppState => {
  const s = snapshots.get(hhmm);
  if (!s) throw new Error(`no snapshot at ${hhmm}`);
  return s;
};

/** The seed with every concern status and every slot status present, for full coverage of the maps. */
function everyStatus(): AppState {
  const seed = loadSeed();
  const base = seed.concerns[0];
  const concerns: Concern[] = CONCERN_STATUSES.flatMap((status, i) => [false, true].map((assigned, j): Concern => ({
    ...base, id: `c-x${i}${j}`, status,
    ...(assigned ? { assignee: 'Omar F.', assignedAt: '2026-11-30T16:41:00-06:00' } : { assignee: undefined, assignedAt: undefined }),
    ...(status === 'resolved' ? {
      resolution: { outcome: 'cleared' as const, note: 'Checked.', extraSetupMin: 0, by: 'Omar F.', at: '2026-11-30T17:00:00-06:00' },
      reply: { text: 'Thanks, we have it covered.', approvedBy: 'Omar F.', at: '2026-11-30T16:59:00-06:00' },
    } : {}),
    ...(status === 'escalated' ? { emergency: true, late: true } : {}),
  })));
  const slot = seed.slots.find((s) => s.patientId)!;
  const slots: Slot[] = SLOT_STATUSES.map((status, i) => ({ ...slot, id: `${slot.id}-x${i}`, status }));
  const qa = seed.slots.find((s) => s.kind !== 'exam')!;
  return { ...seed, concerns: [...seed.concerns, ...concerns], slots: [...seed.slots, ...slots, { ...qa, id: 'qa-x', status: 'completed' }] };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('FHIR export: R4 conformance of every resource', () => {
  it('the seed and every concern and slot status', () => {
    expect(problemsIn(loadSeed())).toEqual([]);
    expect(problemsIn(everyStatus())).toEqual([]);
  });

  it.each(['08:00', '10:20', '11:30', '12:45', '19:05'])('the scripted day at %s', (hhmm) => {
    expect(problemsIn(snap(hhmm))).toEqual([]);
  });

  it('whole response bodies too: searches with and without matches, _count=0, errors, the CapabilityStatement', () => {
    for (const hhmm of ['08:00', '12:45', '19:05']) {
      const state = snap(hhmm);
      const refs = exportedRefs(state);
      const bodies = [
        ...EXPORTED_TYPES.map((t) => find(state, t)),
        find(state, 'Task', { _id: 'nope' }),
        find(state, 'Appointment', { _count: '0' }),
        find(state, 'Appointment', { _count: '3' }),
        find(state, 'Device', { type: 'XX' }),
        find(state, 'Appointment', { date: 'tomorrow' }),
        find(state, 'Task', { foo: 'x' }, true),
        read(state, 'Task', 'nope'),
        read(state, 'Observation', '1'),
        capabilities(state, BASE),
      ].map((r) => r.body);
      for (const body of bodies) expect(bodyProblems(body, refs), JSON.stringify(body).slice(0, 120)).toEqual([]);
    }
  });

  it('the conformance checker itself catches broken output, each rule with its own message', () => {
    const seed = loadSeed();
    const ix = indexState(seed);
    const exported = exportedRefs(seed);
    const appt = resourcesOf(seed, 'Appointment', ix)[0] as Appointment;
    const task = resourcesOf(seed, 'Task', ix)[0] as Task;
    const device = resourcesOf(seed, 'Device', ix)[0] as Device;
    const patient = resourcesOf(seed, 'Patient', ix)[0] as Patient;
    const problems = (r: ExportedResource) => conformance(r, exported).join(' | ');

    expect(problems(appt)).toBe('');
    expect(problems(task)).toBe('');
    expect(problems({ ...appt, status: 'in-progress' as never })).toMatch(/status in-progress/);
    expect(problems({ ...appt, participant: [] })).toMatch(/participant is 1\.\.\*/);
    expect(problems({ ...appt, status: 'noshow', cancelationReason: { text: 'x' } })).toMatch(/app-4/);
    const noStart: Appointment = { ...appt };
    delete noStart.start;
    expect(problems(noStart)).toMatch(/app-2/);
    const noTimes: Appointment = { ...appt };
    delete noTimes.start;
    delete noTimes.end;
    expect(problems(noTimes)).toMatch(/app-3/);
    expect(problems({ ...noTimes, status: 'proposed' })).not.toMatch(/app-3/);
    expect(problems({ ...appt, participant: [{ ...appt.participant[0], actor: { reference: 'Patient/nobody' } }] })).toMatch(/does not resolve/);
    expect(problems({ ...appt, supportingInformation: [] })).toMatch(/empty array/);
    expect(problems({ ...task, authoredOn: '2026-12-01T07:40-06:00' })).toMatch(/authoredOn .* not a dateTime/);
    expect(problems({ ...task, lastModified: '2026-11-01T00:00:00-06:00' })).toMatch(/inv-1/);
    expect(problems({ ...task, extension: [{ url: EXT.concernSeverity, valueCode: 'info', valueBoolean: true }] })).toMatch(/exactly one value\[x\]/);
    expect(problems({ ...task, status: 'open' as never })).toMatch(/status open/);
    expect(problems({ ...task, intent: 'maybe' as never })).toMatch(/intent maybe/);
    expect(problems({ ...task, description: '  ' })).toMatch(/empty string/);
    expect(problems({ ...device, deviceName: [{ name: 'x', type: 'nickname' as never }] })).toMatch(/deviceName\.type nickname/);
    expect(problems({ ...patient, name: [{ text: '' }] })).toMatch(/name without text/);
    expect(bodyProblems({ ...bundle(find(seed, 'Device')), entry: [] }, exported).join()).toMatch(/empty array/);
  });

  it('Bundle and CapabilityStatement: required elements, searchset rules, sim-clock timestamps', () => {
    const state = snap('12:45');
    const b = bundle(find(state, 'Appointment'));
    expect(b.type).toBe('searchset');
    expect(b.timestamp).toBe(state.clock.now);                   // rule 8: sim time
    expect(b.meta.lastUpdated).toBe(state.clock.now);
    const entries = b.entry ?? [];
    expect(b.total).toBe(entries.length);
    expect(new Set(entries.map((e) => e.fullUrl)).size).toBe(entries.length);   // bdl-7
    for (const e of entries) {
      expect(e.fullUrl).toBe(`${BASE}/Appointment/${e.resource.id}`);         // fullUrl agrees with id
      expect(e.search.mode).toBe('match');
    }

    const cap = capabilities(state, BASE);
    expect(cap.status).toBe(200);
    const cs = cap.body as import('./types').CapabilityStatement;
    expect(cs).toMatchObject({ status: 'active', kind: 'instance', fhirVersion: '4.0.1', date: state.clock.now });
    expect(cs.implementation.url).toBe(BASE);
    expect(cs.format).toContain('application/fhir+json');
    expect(cs.rest[0].resource.map((r) => r.type)).toEqual(['Task', 'Appointment', 'Device', 'Patient']);
    for (const r of cs.rest[0].resource) {
      expect(r.interaction.map((i) => i.code)).toEqual(['read', 'search-type']);
      for (const sp of r.searchParam) expect(['token', 'reference', 'date']).toContain(sp.type);
    }
  });
});

describe('FHIR export: the demo beats', () => {
  it("Elena's pacemaker: a Task for the technologist, due 8:30 AM, about her slot", () => {
    const state = snap('08:00');
    const tasks = (bundle(find(state, 'Task', { patient: 'pt-elena' })).entry ?? []).map((e) => e.resource as Task);
    const implant = tasks.find((t) => t.code?.coding?.[0].code === 'implant_device')!;
    // Offline rules did not translate her Spanish: the export says so and sends her own words.
    expect(implant.input).toEqual([expect.objectContaining({
      type: expect.objectContaining({ text: 'Message (not translated)' }),
      valueString: 'Tengo un marcapasos desde 2019 y necesito un intérprete.',
    })]);
    expect(implant).toMatchObject({
      intent: 'order',
      priority: 'asap',
      for: { reference: 'Patient/pt-elena', display: 'Elena M.' },
      requester: { reference: 'Patient/pt-elena' },
      focus: { reference: 'Appointment/slot-elena' },
      restriction: { period: { end: at('08:30') } },
      performerType: [{ coding: [{ system: CS.role, code: 'technologist' }] }],
    });
    expect(implant.extension).toContainEqual({ url: EXT.concernSeverity, valueCode: 'blocker' });
    expect(tasks.map((t) => t.code?.coding?.[0].code).sort()).toEqual(['implant_device', 'language_interpreter']);
    // The slot points back at both concerns.
    const slot = read(state, 'Appointment', 'slot-elena').body as Appointment;
    expect(slot.supportingInformation?.map((r) => r.reference).sort()).toEqual(tasks.map((t) => `Task/${t.id}`).sort());
  });

  it("Elena's slot is moved (cancelled + reason, participants declined) and Priya's backfill points back to it", () => {
    const state = snap('10:20');
    const moved = read(state, 'Appointment', 'slot-elena').body as Appointment;
    expect(moved.status).toBe('cancelled');
    expect(moved.cancelationReason?.text).toMatch(/moved/i);
    expect(moved.participant.every((p) => p.status === 'declined')).toBe(true);
    expect(moved.extension).toContainEqual({ url: EXT.slotStatus, valueCode: 'moved' });

    const priya = (bundle(find(state, 'Appointment', { patient: 'Patient/pt-priya' })).entry ?? []).map((e) => e.resource as Appointment);
    expect(priya).toHaveLength(1);
    expect(priya[0].extension).toContainEqual({ url: EXT.backfilledFrom, valueReference: { reference: 'Appointment/slot-elena', display: 'MRI lumbar spine' } });
    expect(priya[0]).toMatchObject({ status: 'booked', start: at('10:50'), minutesDuration: 25, description: 'MRI brain' });
  });

  it("Marcus's comfort plan: the Task is completed with +10 min extra setup and the nurse's note", () => {
    const state = snap('11:30');
    const t = bundle(find(state, 'Task', { patient: 'pt-marcus' })).entry![0].resource as Task;
    expect(t.status).toBe('completed');
    expect(t.input?.[0]).toMatchObject({ type: { text: 'Message' }, valueString: 'I panicked in my last MRI.' });
    expect(t.lastModified).toBe(at('11:20'));
    expect(t.businessStatus?.coding?.[0]).toMatchObject({ system: CS.concernStatus, code: 'resolved' });
    expect(t.output).toContainEqual(expect.objectContaining({ valueDuration: { value: 10, unit: 'min', system: UCUM, code: 'min' } }));
    expect(t.note?.[0].authorString).toBe('Dana K.');
    expect(t.executionPeriod?.end).toBe(at('11:20'));
  });

  it('a running exam is fulfilled; the exact slot status rides in the extension', () => {
    const state = snap('10:20');
    const running = state.slots.find((s) => s.status === 'in_progress')!;
    const a = read(state, 'Appointment', running.id).body as Appointment;
    expect(a.status).toBe('fulfilled');
    expect(a.extension).toContainEqual({ url: EXT.slotStatus, valueCode: 'in_progress' });
  });

  it('Devices: DICOM modality, field strength, simulated power state; CT-ED always ready', () => {
    const state = snap('12:45');
    const mr2 = read(state, 'Device', 'MR-2').body as Device;
    expect(mr2.type.coding?.[0]).toEqual({ system: DICOM_DCM, code: 'MR', display: 'Magnetic Resonance' });
    expect(mr2.deviceName).toEqual([{ name: 'MRI 2 · 3T', type: 'user-friendly-name' }]);
    const prop = (d: Device, code: string) => d.property?.find((p) => p.type.coding?.[0].code === code);
    expect(prop(mr2, 'field-strength')?.valueQuantity).toEqual([{ value: 3, unit: 'T', system: UCUM, code: 'T' }]);
    expect(prop(mr2, 'power-state')?.valueCode?.map((c) => c.coding?.[0].code)).toEqual(['napping', 'standby']);
    expect(mr2.note?.map((n) => n.text)).toContain('Magnet is always ON — MR safety zones unchanged.');
    const ed = read(state, 'Device', 'CT-ED').body as Device;
    expect(prop(ed, 'flags')?.valueCode?.map((c) => c.coding?.[0].code)).toContain('always-ready');
    expect(prop(ed, 'low-power-states')).toBeUndefined();
    expect(ed.note?.map((n) => n.text).join(' ')).not.toMatch(/magnet/i);
  });

  it('the STAT add-on is an Appointment with priority 1 on CT-2', () => {
    const state = snap('12:45');
    const stat = state.slots.find((s) => s.priority === 'stat' && !s.patientId && s.start === at('12:40'))!;
    const a = read(state, 'Appointment', stat.id).body as Appointment;
    expect(a.priority).toBe(1);
    expect(a.participant.map((p) => p.actor.reference)).toContain('Device/CT-2');
  });

  it('every concern status maps to a Task status, keeping the exact one in businessStatus', () => {
    const state = everyStatus();
    const tasks = resourcesOf(state, 'Task') as Task[];
    const of = (status: string, assigned: boolean) => tasks.find((t) => t.businessStatus?.coding?.[0].code === status && !!t.owner === assigned)!;
    expect(of('new', false).status).toBe('requested');
    expect(of('triaged', false).status).toBe('requested');
    expect(of('assigned', true).status).toBe('accepted');
    expect(of('in_progress', true).status).toBe('in-progress');
    expect(of('resolved', true).status).toBe('completed');
    expect(of('escalated', false).status).toBe('requested');
    expect(of('escalated', true).status).toBe('accepted');
    expect(of('escalated', true).priority).toBe('stat');                 // emergency
    expect(of('escalated', true).extension).toContainEqual({ url: EXT.resolveByLate, valueBoolean: true });
    expect(of('resolved', true).output?.map((o) => o.type.coding?.[0].code)).toEqual(['outcome', 'extra-setup', 'patient-reply']);
  });

  it('Task.lastModified includes clock escalations (at resolve-by) and every logged action', () => {
    const c0003 = read(snap('08:00'), 'Task', 'c-0003').body as Task;          // new → escalated at its 7:45 resolve-by
    expect(c0003.businessStatus?.coding?.[0].code).toBe('escalated');
    expect(c0003.lastModified).toBe(at('07:45'));
    const c0001 = read(snap('10:20'), 'Task', 'c-0001').body as Task;          // assigned yesterday, escalated at 8:30
    expect(c0001.businessStatus?.coding?.[0].code).toBe('escalated');
    expect(c0001.lastModified).toBe(at('08:30'));
    // Elena's resolved concerns followed her exam to Thursday at 8:21 (slot.move): their focus changed then.
    for (const id of ['c-0006', 'c-0007']) {
      const t = read(snap('10:20'), 'Task', id).body as Task;
      expect(t.focus?.reference, id).toBe('Appointment/MR-1-1203-1030');
      expect(t.lastModified, id).toBe(at('08:21'));
    }
  });

  it('a clock escalation after staff escalated, started and handed back the concern still moves lastModified', () => {
    resetStoreForTests();
    dispatch({ type: 'concern.escalate', concernId: 'c-0005' }, 'Kim L.');
    dispatch({ type: 'concern.start', concernId: 'c-0005' }, 'Omar F.');
    dispatch({ type: 'concern.assign', concernId: 'c-0005', ownerRole: 'nurse' }, 'Kim L.');   // back to the nurse queue
    const later = advanceTo(getState(), '10:20');                                             // the clock escalates it at 10:15
    const t = read(later, 'Task', 'c-0005').body as Task;
    expect(t).toMatchObject({ status: 'requested', businessStatus: { coding: [{ code: 'escalated' }] } });
    expect(t.lastModified).toBe(at('10:15'));
  });

  it('staff escalating a concern that is in progress keeps the Task in-progress (no step back to accepted)', () => {
    resetStoreForTests();
    dispatch({ type: 'concern.start', concernId: 'c-0001' }, 'Omar F.');
    const started = read(getState(), 'Task', 'c-0001').body as Task;
    expect(started.status).toBe('in-progress');
    dispatch({ type: 'concern.escalate', concernId: 'c-0001' }, 'Dana K.');
    const escalated = read(getState(), 'Task', 'c-0001').body as Task;
    expect(escalated).toMatchObject({ status: 'in-progress', businessStatus: { coding: [{ code: 'escalated' }] } });
    expect(escalated.lastModified).toBe(getState().clock.now);
    // An assign to the role it already has is a no-op in the reducer: still in progress.
    dispatch({ type: 'concern.start', concernId: 'c-0001' }, 'Omar F.');
    dispatch({ type: 'concern.assign', concernId: 'c-0001', ownerRole: 'technologist' }, 'Kim L.');
    dispatch({ type: 'concern.escalate', concernId: 'c-0001' }, 'Dana K.');
    expect((read(getState(), 'Task', 'c-0001').body as Task).status).toBe('in-progress');
    // Started, handed back to another role's queue, claimed again, then escalated: claimed but not started.
    dispatch({ type: 'concern.start', concernId: 'c-0005' }, 'Omar F.');
    dispatch({ type: 'concern.assign', concernId: 'c-0005', ownerRole: 'nurse' }, 'Kim L.');
    expect((read(getState(), 'Task', 'c-0005').body as Task).status).toBe('requested');
    dispatch({ type: 'concern.assign', concernId: 'c-0005', assignee: 'Dana K.' }, 'Dana K.');
    dispatch({ type: 'concern.escalate', concernId: 'c-0005' }, 'Kim L.');
    expect((read(getState(), 'Task', 'c-0005').body as Task).status).toBe('accepted');
  });

  it('free text is trimmed and left out when empty (FHIR strings are never empty)', () => {
    const seed = loadSeed();
    const c = seed.concerns[0];
    const blank: Concern = {
      ...c, id: 'c-blank', englishText: '', rawText: '  ', ai: { ...c.ai, summary: ' ' },
      status: 'resolved', reply: { text: ' ', approvedBy: 'Omar F.', at: c.createdAt },
      resolution: { outcome: 'cleared', note: '  ', extraSetupMin: 0, by: 'Omar F.', at: '2026-11-30T17:00:00-06:00' },
    };
    const state = { ...seed, concerns: [...seed.concerns, blank] };
    expect(problemsIn(state)).toEqual([]);
    const t = read(state, 'Task', 'c-blank').body as Task;
    expect(t.input).toBeUndefined();
    expect(t.description).toBeUndefined();
    expect(t.note).toBeUndefined();
    expect(t.output?.map((o) => o.type.coding?.[0].code)).toEqual(['outcome', 'extra-setup']);
  });

  it('every slot status maps to an R4 Appointment status', () => {
    const state = everyStatus();
    const appts = resourcesOf(state, 'Appointment') as Appointment[];
    const of = (status: string) => appts.find((a) => a.id.endsWith(`-x${SLOT_STATUSES.indexOf(status as never)}`) && !a.id.startsWith('qa'))!;
    expect(Object.fromEntries(SLOT_STATUSES.map((s) => [s, of(s).status]))).toEqual({
      scheduled: 'booked', arrived: 'arrived', in_progress: 'fulfilled', completed: 'fulfilled',
      cancelled: 'cancelled', moved: 'cancelled', no_show: 'noshow',
    });
    expect(of('no_show').cancelationReason).toBeUndefined();
    expect(of('cancelled').cancelationReason).toBeUndefined();
    const qa = appts.find((a) => a.id === 'qa-x')!;
    expect(qa.participant.map((p) => p.actor.reference)).toEqual([expect.stringMatching(/^Device\//)]);
    expect(qa.appointmentType?.coding?.[0].code).not.toBe('exam');
  });
});

describe('FHIR export: privacy', () => {
  it("never exports a patient's link token or when they opened it, on any endpoint", () => {
    for (const state of [loadSeed(), snap('19:05')]) {
      const tokens = state.patients.map((p) => p.token);
      const bodies = [
        ...EXPORTED_TYPES.map((t) => find(state, t)),
        ...state.patients.map((p) => read(state, 'Patient', p.id)),
        capabilities(state, BASE),
      ].map((r) => JSON.stringify(r.body));
      for (const body of bodies) {
        expect(body).not.toMatch(/"token":|linkOpenedAt/);
        for (const token of tokens) expect(body.includes(token)).toBe(false);
      }
    }
  });

  it('a Patient is a display name and a language only', () => {
    const p = read(loadSeed(), 'Patient', 'pt-elena').body as Patient;
    expect(Object.keys(p).sort()).toEqual(['active', 'communication', 'id', 'meta', 'name', 'resourceType']);
    expect(p.name).toEqual([{ text: 'Elena M.' }]);
    expect(p.communication?.[0].language.coding?.[0]).toEqual({ system: 'urn:ietf:bcp:47', code: 'es', display: 'Spanish' });
  });
});

describe('FHIR export: search', () => {
  const seed = loadSeed();

  it('token: code, system|code, |code, comma OR; code-typed elements compare the code', () => {
    expect(ids(find(seed, 'Task', { code: 'contrast_allergy' }))).toEqual(['c-0002']);
    expect(ids(find(seed, 'Task', { code: `${CS.concernCategory}|contrast_allergy` }))).toEqual(['c-0002']);
    expect(ids(find(seed, 'Task', { code: '|contrast_allergy' }))).toEqual([]);
    expect(ids(find(seed, 'Task', { code: `${CS.concernCategory}|` }))).toHaveLength(seed.concerns.length);
    expect(ids(find(seed, 'Task', { status: 'completed,requested' })).sort()).toEqual(['c-0002', 'c-0003', 'c-0004']);
    expect(ids(find(seed, 'Task', { status: 'http://hl7.org/fhir/task-status|completed' })).sort()).toEqual(['c-0002', 'c-0004']);
    // Code-typed elements carry their binding's system: a wrong system or no system matches nothing.
    expect(ids(find(seed, 'Task', { status: 'http://bogus.example/cs|completed' }))).toEqual([]);
    expect(ids(find(seed, 'Task', { status: '|completed' }))).toEqual([]);
    expect(ids(find(seed, 'Task', { status: 'http://hl7.org/fhir/task-status|' }))).toHaveLength(seed.concerns.length);
    expect(ids(find(seed, 'Appointment', { status: 'http://hl7.org/fhir/task-status|booked' }))).toEqual([]);
    expect(ids(find(seed, 'Device', { status: 'http://hl7.org/fhir/device-status|active' }))).toHaveLength(6);
    expect(ids(find(seed, 'Task', { performer: 'technologist' })).sort()).toEqual(['c-0001', 'c-0005']);
    expect(ids(find(seed, 'Task', { 'business-status': 'assigned' })).sort()).toEqual(['c-0001', 'c-0005']);
    expect(ids(find(seed, 'Device', { type: 'MR' }))).toEqual(['MR-1', 'MR-2', 'MR-3']);
    expect(ids(find(seed, 'Device', { type: `${DICOM_DCM}|CT` }))).toEqual(['CT-1', 'CT-2', 'CT-ED']);
    expect(ids(find(seed, 'Patient', { language: 'es' }))).toHaveLength(seed.patients.filter((p) => p.language === 'es').length);
    expect(ids(find(seed, 'Patient', { _id: 'pt-elena,pt-marcus' }))).toEqual(['pt-elena', 'pt-marcus']);
  });

  it('reference: bare id, Type/id and an absolute URL on this server', () => {
    const want = ['slot-marcus'];
    expect(ids(find(seed, 'Appointment', { patient: 'pt-marcus' }))).toEqual(want);
    expect(ids(find(seed, 'Appointment', { patient: 'Patient/pt-marcus' }))).toEqual(want);
    expect(ids(find(seed, 'Appointment', { patient: `${BASE}/Patient/pt-marcus` }))).toEqual(want);
    expect(ids(find(seed, 'Appointment', { patient: 'Device/MR-2' }))).toEqual([]);
    expect(ids(find(seed, 'Appointment', { patient: 'http://elsewhere.example/fhir/Patient/pt-marcus' }))).toEqual([]);
    expect(ids(find(seed, 'Task', { focus: 'Patient/pt-004' }))).toEqual([]);
    const onMr2 = ids(find(seed, 'Appointment', { actor: 'Device/MR-2' }));
    expect(onMr2).toEqual(seed.slots.filter((s) => s.scannerId === 'MR-2')
      .sort((a, b) => toMs(a.start) - toMs(b.start) || a.id.localeCompare(b.id)).map((s) => s.id));
    expect(ids(find(seed, 'Task', { focus: 'Appointment/MR-1-1201-0930' }))).toEqual(['c-0001']);
  });

  it('date: day, minute, prefixes, AND across repeats; zone-less values are local', () => {
    const today = ids(find(seed, 'Appointment', { date: '2026-12-01' }));
    expect(today).toHaveLength(seed.slots.filter((s) => s.start.startsWith('2026-12-01')).length);
    expect(ids(find(seed, 'Appointment', { date: '2026-12' }))).toHaveLength(seed.slots.length);
    const at1410 = seed.slots.filter((s) => toMs(s.start) === toMs(at('14:10'))).map((s) => s.id).sort();
    expect(at1410).toContain('slot-marcus');
    expect(ids(find(seed, 'Appointment', { date: '2026-12-01T14:10' })).sort()).toEqual(at1410);
    expect(ids(find(seed, 'Appointment', { date: '2026-12-01T20:10:00Z' })).sort()).toEqual(at1410);
    expect(ids(find(seed, 'Appointment', { date: '2026-12-01T14:10:01Z' }))).toEqual([]);
    const afternoon = ids(find(seed, 'Appointment', [['date', 'ge2026-12-01T14:00'], ['date', 'lt2026-12-01T14:15'], ['actor', 'Device/MR-2']]));
    expect(afternoon).toEqual(['slot-marcus']);
    expect(ids(find(seed, 'Appointment', { date: 'gt2026-12-01' }))).toEqual(seed.slots.filter((s) => s.start.startsWith('2026-12-02'))
      .sort((a, b) => toMs(a.start) - toMs(b.start) || a.id.localeCompare(b.id)).map((s) => s.id));
    expect(ids(find(seed, 'Appointment', { date: 'ne2026-12-01' }))).toHaveLength(seed.slots.length - today.length);
  });

  it('dateRange: precision ranges, month and year roll-over, calendar checks', () => {
    expect(dateRange('2026-12-01')).toEqual({ lo: toMs('2026-12-01T00:00:00-06:00'), hi: toMs('2026-12-02T00:00:00-06:00') });
    expect(dateRange('2026-12')).toEqual({ lo: toMs('2026-12-01T00:00:00-06:00'), hi: toMs('2027-01-01T00:00:00-06:00') });
    expect(dateRange('2026')).toEqual({ lo: toMs('2026-01-01T00:00:00-06:00'), hi: toMs('2027-01-01T00:00:00-06:00') });
    expect(dateRange('2026-07-04')).toEqual({ lo: toMs('2026-07-04T00:00:00-05:00'), hi: toMs('2026-07-05T00:00:00-05:00') });   // CDT
    expect(dateRange('2026-12-01T14:10')).toEqual({ lo: toMs(at('14:10')), hi: toMs(at('14:10')) + 60_000 });
    expect(dateRange('2026-12-01T14:10:05Z').hi - dateRange('2026-12-01T14:10:05Z').lo).toBe(1000);
    expect(dateRange('2026-12-01T14:10:05.25Z').hi - dateRange('2026-12-01T14:10:05.25Z').lo).toBe(10);
    expect(() => dateRange('2028-02-29')).not.toThrow();
    for (const bad of ['2026-02-29', '2026-13', '2026-12-01T24:00', '12/01/2026', '2026-12-1', '0000']) {
      expect(() => dateRange(bad), bad).toThrow();
    }
    // The ends of FHIR's year range (0001–9999) never crash: year 10000 is +Infinity, pre-1900 lies before all data.
    expect(dateRange('9999').hi).toBe(Number.POSITIVE_INFINITY);
    expect(dateRange('9999-12-31').hi).toBe(Number.POSITIVE_INFINITY);
    expect(dateRange('0999')).toEqual({ lo: Number.NEGATIVE_INFINITY, hi: Number.NEGATIVE_INFINITY });
    expect(ids(find(seed, 'Appointment', { date: 'le9999-12-31' }))).toHaveLength(seed.slots.length);
    expect(ids(find(seed, 'Appointment', { date: 'ge0100' }))).toHaveLength(seed.slots.length);
    expect(ids(find(seed, 'Appointment', { date: '0999-06-15' }))).toEqual([]);
  });

  it('every value is parsed before matching: a bad one is a 400 whatever the data', () => {
    const cases: Record<string, string>[] = [{ date: 'ge2000,tomorrow' }, { _id: 'nope', date: 'tomorrow' }, { date: 'ge2000,sa2026-12-01' }];
    for (const params of cases) {
      const res = find(seed, 'Appointment', params);
      expect(res.status, JSON.stringify(params)).toBe(400);
    }
    expect((find(seed, 'Appointment', { date: 'tomorrow' }).body as OperationOutcome).issue[0].diagnostics).toMatch(/not a FHIR date/);
    expect((find(seed, 'Appointment', { date: 'sa2026-12-01' }).body as OperationOutcome).issue[0].diagnostics).toMatch(/prefix "sa"/);
  });

  it('_count caps the entries (total stays the full count); _count=0 is the total only; bad values are a 400', () => {
    const three = bundle(find(seed, 'Device', [['type', 'CT'], ['_count', '1']]));
    expect(three).toMatchObject({ total: 3, link: [{ relation: 'self', url: `${BASE}/Device?type=CT&_count=1` }] });
    expect(three.entry).toHaveLength(1);
    const none = bundle(find(seed, 'Device', { _count: '0' }));
    expect(none.total).toBe(6);
    expect(none.entry).toBeUndefined();
    expect(find(seed, 'Device', { _count: '-1' }).status).toBe(400);
    expect(find(seed, 'Device', { _count: 'all' }).status).toBe(400);
    expect(find(seed, 'Device', { _count: '5' }, true).status).toBe(200);   // never an "unknown" parameter
    expect(bundle(find(seed, 'Device', { _count: '1000000' })).entry).toHaveLength(6);   // more than there is: all of it
    const huge = bundle(find(seed, 'Device', { _count: '9'.repeat(25) }));
    expect(huge.entry).toHaveLength(6);
    expect(huge.link[0].url).toBe(`${BASE}/Device?_count=${Number.MAX_SAFE_INTEGER}`);
  });

  it('content negotiation: the Accept header must allow JSON, and _format overrides it', () => {
    const accept = (value: string, params: Record<string, string> = {}) => read(seed, 'Device', 'MR-2', { accept: value, params: new URLSearchParams(params) }).status;
    expect(accept('application/fhir+json')).toBe(200);
    expect(accept('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')).toBe(200);   // a browser
    expect(accept('application/json+fhir')).toBe(200);
    expect(accept('')).toBe(200);
    expect(accept('application/fhir+xml')).toBe(406);
    expect(accept('application/fhir+json;q=0, application/xml')).toBe(406);
    expect(accept('application/fhir+xml', { _format: 'json' })).toBe(200);
    expect(capabilities(seed, BASE, { accept: 'application/fhir+xml' }).status).toBe(406);
    expect(find(seed, 'Device').status).toBe(200);
  });

  it('unknown parameters: ignored and left out of the self link, or a 400 with Prefer: handling=strict', () => {
    const res = find(seed, 'Device', [['type', 'CT'], ['foo', 'bar'], ['_format', 'json']]);
    expect(bundle(res).link).toEqual([{ relation: 'self', url: `${BASE}/Device?type=CT` }]);
    expect(bundle(res).total).toBe(3);
    const strict = find(seed, 'Device', { foo: 'bar' }, true);
    expect(strict.status).toBe(400);
    expect((strict.body as OperationOutcome).issue[0]).toMatchObject({ severity: 'error', code: 'not-supported' });
    expect((strict.body as OperationOutcome).issue[0].diagnostics).toContain('"foo"');
    expect(find(seed, 'Device', { constructor: 'x' }, true).status).toBe(400);   // no prototype lookups
    expect(bundle(find(seed, 'Device', { type: '' })).total).toBe(6);           // empty values are ignored
    expect(bundle(find(seed, 'Device', { type: '' })).link[0].url).toBe(`${BASE}/Device`);
  });

  it('400 for a modifier, an unparseable date or an unsupported prefix; 406 for a non-JSON _format', () => {
    for (const [type, params] of [
      ['Task', { 'status:not': 'completed' }],
      ['Appointment', { date: 'tomorrow' }],
      ['Appointment', { date: 'sa2026-12-01' }],
    ] as const) {
      const res = find(seed, type, params);
      expect(res.status, JSON.stringify(params)).toBe(400);
      expect((res.body as OperationOutcome).resourceType).toBe('OperationOutcome');
    }
    expect(find(seed, 'Task', { _format: 'xml' }).status).toBe(406);
    expect(find(seed, 'Task', { _format: 'application/fhir+json' }).status).toBe(200);
  });

  it('read and unknown types: 404 OperationOutcomes', () => {
    expect(read(seed, 'Device', 'MR-2').status).toBe(200);
    const missing = read(seed, 'Device', 'MR-9');
    expect(missing.status).toBe(404);
    expect((missing.body as OperationOutcome).issue[0].code).toBe('not-found');
    for (const res of [read(seed, 'Observation', '1'), find(seed, 'Observation'), find(seed, 'task'), read(seed, 'Task', '_history'), read(seed, 'Task', '$everything')]) {
      expect(res.status).toBe(404);
      expect((res.body as OperationOutcome).issue[0].code).toBe('not-supported');
    }
  });
});
