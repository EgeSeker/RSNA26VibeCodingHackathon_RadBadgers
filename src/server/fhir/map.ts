/**
 * AppState → FHIR R4 resources (P2-19). Pure: state in, resources out. No clock reads, no I/O.
 *
 *   Concern → Task          the work item; for = Patient, focus = Appointment, due = resolve-by
 *   Slot    → Appointment   exam, QA or service booking; participants = Patient (if any) + Device
 *   Scanner → Device        name, DICOM modality, field strength, simulated power state
 *   Patient → Patient       display name ("First L.") and language only. Never the link token.
 *
 * Every resource carries meta.security HTEST (simulated data). Exact ScanReady values that
 * FHIR has no element for travel in local extensions or code systems (codes.ts).
 */
import { APP_NAME } from '@/lib/config';
import { compareISO, maxISO, minutesBetween } from '@/lib/format';
import type {
  AppState, Concern, ISO, Patient as AppPatient, Scanner, Slot,
} from '@/lib/types';
import {
  APPOINTMENT_PRIORITY, APPOINTMENT_STATUS, BCP47, CATEGORY_DISPLAY, CONCERN_STATUS_DISPLAY, CS, EXT,
  MODALITY_CODING, OUTCOME_DISPLAY, POWER_STATE_DISPLAY, ROLE_DISPLAY, SIMULATED_DATA,
  SLOT_KIND_DISPLAY, UCUM, taskPriorityFor, taskStatusFor,
} from './codes';
import type {
  Annotation, Appointment, AppointmentParticipant, CodeableConcept, Device, DeviceProperty, ExportedResource,
  ExportedType, Extension, Patient, Period, Reference, Task, TaskParameter,
} from './types';

/**
 * What the action log says about one concern. Concern has no status-change times, so the
 * export reads them from the log (alternative: an additive Concern.startedAt / modifiedAt
 * contract field, which would remove the guess noted on `started`; see docs/DECISIONS.md).
 */
export interface ConcernHistory {
  /** Sim time of the latest logged action on this concern. */
  lastAt?: ISO;
  /**
   * The current escalation came from staff (concern.escalate), not from the clock at resolve-by.
   * Cleared by concern.start, the only logged way out of `escalated` for an open concern.
   */
  escalatedByStaff: boolean;
  /**
   * Work is under way: concern.start was logged and not undone. The reducer undoes it only by
   * a role change without an assignee (back to the new role's queue, assignee removed), which the
   * log cannot tell from a same-role no-op. So a role-only assign just marks a possible hand-back,
   * and `started` is cleared when someone then claims the concern again: after a real hand-back
   * that claim is the only way to get an assignee back. Residual guess: a same-role no-op on a
   * running concern followed by a claim reads as not started.
   */
  started: boolean;
  possibleHandBack: boolean;
}

/** Lookups built once per request. */
export interface StateIndex {
  now: ISO;
  patients: Map<string, AppPatient>;
  scanners: Map<string, Scanner>;
  slots: Map<string, Slot>;
  concernsBySlot: Map<string, Concern[]>;
  history: Map<string, ConcernHistory>;
  /** Latest concern.triaged time per submission (it rewrites that submission's concerns in place). */
  triagedAt: Map<string, ISO>;
  /** Latest slot.move time per destination slot: resolved concerns follow the exam there, so their focus changes. */
  movedInAt: Map<string, ISO>;
}

/** The fields of a logged action this export reads. Log entries are typed `unknown` in the contract. */
interface LoggedFields {
  type?: string; concernId?: string; submissionId?: string; assignee?: string; ownerRole?: string;
  slotId?: string; toScannerId?: string; toStart?: ISO;
}

function historyFromLog(state: AppState): Pick<StateIndex, 'history' | 'triagedAt' | 'movedInAt'> {
  const history = new Map<string, ConcernHistory>();
  const triagedAt = new Map<string, ISO>();
  const movedInAt = new Map<string, ISO>();
  for (const entry of state.log ?? []) {
    const a = (entry.action ?? {}) as LoggedFields;
    if (a.type === 'concern.triaged' && a.submissionId) {
      triagedAt.set(a.submissionId, entry.at);
      continue;
    }
    if (a.type === 'slot.move') {
      // A move with a destination creates the new slot (same patient, scanner and start as asked,
      // defaulting to the original's) and re-points the original's resolved concerns to it.
      const from = state.slots.find((s) => s.id === a.slotId);
      if (!from || (!a.toScannerId && !a.toStart)) continue;
      const scannerId = a.toScannerId ?? from.scannerId;
      const start = a.toStart ?? from.start;
      // findLast: new slots are appended, so the latest match is the one this move created.
      const to = state.slots.findLast((s) => s.id !== from.id && s.patientId === from.patientId
        && s.scannerId === scannerId && compareISO(s.start, start) === 0);
      if (to) movedInAt.set(to.id, entry.at);
      continue;
    }
    if (!a.type?.startsWith('concern.') || !a.concernId) continue;
    const h = history.get(a.concernId) ?? { escalatedByStaff: false, started: false, possibleHandBack: false };
    h.lastAt = h.lastAt ? maxISO(h.lastAt, entry.at) : entry.at;
    if (a.type === 'concern.escalate') h.escalatedByStaff = true;
    if (a.type === 'concern.start') {
      h.started = true;
      h.possibleHandBack = false;
      h.escalatedByStaff = false;
    }
    if (a.type === 'concern.assign') {
      if (a.assignee) {
        if (h.possibleHandBack) h.started = false;
        h.possibleHandBack = false;
      } else if (a.ownerRole) {
        h.possibleHandBack = true;
      }
    }
    history.set(a.concernId, h);
  }
  return { history, triagedAt, movedInAt };
}

export function indexState(state: AppState): StateIndex {
  const concernsBySlot = new Map<string, Concern[]>();
  for (const c of state.concerns) {
    const list = concernsBySlot.get(c.slotId);
    if (list) list.push(c); else concernsBySlot.set(c.slotId, [c]);
  }
  return {
    now: state.clock.now,
    patients: new Map(state.patients.map((p) => [p.id, p])),
    scanners: new Map(state.scanners.map((s) => [s.id, s])),
    slots: new Map(state.slots.map((s) => [s.id, s])),
    concernsBySlot,
    ...historyFromLog(state),
  };
}

/** Free text as FHIR allows it: trimmed, and absent when empty (R4 json.html: strings are never empty). */
const text = (s: string | undefined): string | undefined => s?.trim() || undefined;

const meta = () => ({ security: [SIMULATED_DATA] });

const concept = (system: string, code: string, display: string): CodeableConcept =>
  ({ coding: [{ system, code, display }], text: display });

/** Reference to an exported Patient, or nothing if the patient is not in state (no dangling links). */
function patientRef(id: string | undefined, ix: StateIndex): Reference | undefined {
  const p = id ? ix.patients.get(id) : undefined;
  return p ? { reference: `Patient/${p.id}`, display: p.displayName } : undefined;
}

const slotDisplay = (slot: Slot): string => slot.exam?.name ?? SLOT_KIND_DISPLAY[slot.kind];

function appointmentRef(id: string, ix: StateIndex): Reference | undefined {
  const s = ix.slots.get(id);
  return s ? { reference: `Appointment/${s.id}`, display: slotDisplay(s) } : undefined;
}

function deviceRef(id: string, ix: StateIndex): Reference | undefined {
  const s = ix.scanners.get(id);
  return s ? { reference: `Device/${s.id}`, display: s.name } : undefined;
}

const minutes = (value: number) => ({ value, unit: 'min', system: UCUM, code: 'min' });

// ── Task ────────────────────────────────────────────────────────────────────

const param = (code: string, display: string) => ({ type: concept(CS.taskParameter, code, display) });

/**
 * Task.lastModified: the latest of the concern's own timestamps, every logged action on it, a
 * re-triage of its submission, and a move of its exam to the slot it is now on. A clock
 * escalation is not logged; it happens on the first tick at or after resolve-by.
 */
function lastModifiedFor(c: Concern, ix: StateIndex): ISO {
  const h = ix.history.get(c.id);
  const tickEscalation = c.status === 'escalated' && !c.emergency && !h?.escalatedByStaff && compareISO(c.resolveBy, ix.now) <= 0
    ? c.resolveBy : undefined;
  return [
    c.assignedAt, c.reply?.at, c.resolution?.at, h?.lastAt,
    c.submissionId ? ix.triagedAt.get(c.submissionId) : undefined,
    ix.movedInAt.get(c.slotId),
    tickEscalation,
  ].reduce<ISO>((latest, t) => (t ? maxISO(latest, t) : latest), c.createdAt);
}

/**
 * The patient's message. "English" only when it is: the concern is in English, or a model
 * translated it. Offline rules keep the original words (with an internal note) in englishText,
 * so for them the export sends the patient's own text, labelled as not translated.
 */
function messageInput(c: Concern): TaskParameter | undefined {
  const english = text(c.englishText);
  const original = text(c.rawText);
  if (english && (c.language === 'en' || c.ai.source !== 'fallback')) {
    return { ...param('message', c.language === 'en' ? 'Message' : 'Message (English translation)'), valueString: english };
  }
  if (original) return { ...param('message', 'Message (not translated)'), valueString: original };
  return english ? { ...param('message', 'Message'), valueString: english } : undefined;
}

export function taskFor(c: Concern, ix: StateIndex): Task {
  const extension: Extension[] = [
    { url: EXT.concernSeverity, valueCode: c.severity },
    { url: EXT.aiSource, valueCode: c.ai.source },
  ];
  if (c.late) extension.push({ url: EXT.resolveByLate, valueBoolean: true });

  const execution: Period = {
    ...(c.assignedAt ? { start: c.assignedAt } : {}),
    ...(c.resolution ? { end: c.resolution.at } : {}),
  };

  const message = messageInput(c);

  const output: TaskParameter[] = [];
  if (c.resolution) {
    output.push(
      {
        ...param('outcome', 'Outcome'),
        valueCodeableConcept: concept(CS.resolutionOutcome, c.resolution.outcome, OUTCOME_DISPLAY[c.resolution.outcome]),
      },
      { ...param('extra-setup', 'Extra setup time'), valueDuration: minutes(c.resolution.extraSetupMin) },
    );
  }
  const reply = text(c.reply?.text);
  if (reply) output.push({ ...param('patient-reply', 'Reply sent to the patient'), valueString: reply });

  const note: Annotation[] = [];
  const resolutionNote = text(c.resolution?.note);
  if (c.resolution && resolutionNote) note.push({ authorString: c.resolution.by, time: c.resolution.at, text: resolutionNote });

  const description = text(c.ai.summary);
  const forRef = patientRef(c.patientId, ix);
  const focus = appointmentRef(c.slotId, ix);
  return {
    resourceType: 'Task',
    id: c.id,
    meta: meta(),
    extension,
    status: taskStatusFor(c.status, !!c.assignee, !!ix.history.get(c.id)?.started),
    businessStatus: concept(CS.concernStatus, c.status, CONCERN_STATUS_DISPLAY[c.status]),
    intent: 'order',
    priority: taskPriorityFor(c.severity, !!c.emergency),
    code: concept(CS.concernCategory, c.category, CATEGORY_DISPLAY[c.category]),
    ...(description ? { description } : {}),
    ...(focus ? { focus } : {}),
    ...(forRef ? { for: forRef } : {}),
    ...(execution.start || execution.end ? { executionPeriod: execution } : {}),
    authoredOn: c.createdAt,
    lastModified: lastModifiedFor(c, ix),
    ...(c.source === 'patient' && forRef ? { requester: forRef } : {}),
    performerType: [concept(CS.role, c.ownerRole, ROLE_DISPLAY[c.ownerRole])],
    ...(c.assignee ? { owner: { display: c.assignee } } : {}),
    ...(note.length ? { note } : {}),
    restriction: { period: { end: c.resolveBy } },
    ...(message ? { input: [message] } : {}),
    ...(output.length ? { output } : {}),
  };
}

// ── Appointment ─────────────────────────────────────────────────────────────

export function appointmentFor(slot: Slot, ix: StateIndex): Appointment {
  const status = APPOINTMENT_STATUS[slot.status];
  // R4 workflow: when an appointment is cancelled, its participants are set to declined.
  const partStatus = status === 'cancelled' ? 'declined' : 'accepted';
  const participant: AppointmentParticipant[] = [];
  const patient = patientRef(slot.patientId, ix);
  if (patient) participant.push({ actor: patient, required: 'required', status: partStatus });
  const device = deviceRef(slot.scannerId, ix) ?? { display: slot.scannerId };
  participant.push({ actor: device, required: 'required', status: partStatus });

  const extension: Extension[] = [{ url: EXT.slotStatus, valueCode: slot.status }];
  if (slot.backfilledFrom) {
    const from = appointmentRef(slot.backfilledFrom, ix);
    if (from) extension.push({ url: EXT.backfilledFrom, valueReference: from });
  }

  const tasks = (ix.concernsBySlot.get(slot.id) ?? [])
    .slice().sort((a, b) => compareISO(a.createdAt, b.createdAt) || a.id.localeCompare(b.id))
    .map((c): Reference => ({ reference: `Task/${c.id}`, display: CATEGORY_DISPLAY[c.category] }));

  return {
    resourceType: 'Appointment',
    id: slot.id,
    meta: meta(),
    extension,
    status,
    // app-4: a cancelation reason only on cancelled appointments (never on noshow; the R4
    // FHIRPath for app-4 tests 'no-show', which no status code matches).
    ...(slot.status === 'moved' ? { cancelationReason: { text: 'Moved to another time or scanner' } } : {}),
    ...(slot.exam ? { serviceType: [{ text: slot.exam.name }] } : {}),
    appointmentType: concept(CS.slotKind, slot.kind, SLOT_KIND_DISPLAY[slot.kind]),
    priority: APPOINTMENT_PRIORITY[slot.priority],
    description: slotDisplay(slot),
    ...(tasks.length ? { supportingInformation: tasks } : {}),
    start: slot.start,
    end: slot.end,
    minutesDuration: Math.round(minutesBetween(slot.start, slot.end)),
    participant,
  };
}

// ── Device ──────────────────────────────────────────────────────────────────

const property = (code: string, display: string, value: Omit<DeviceProperty, 'type'>): DeviceProperty =>
  ({ type: concept(CS.deviceProperty, code, display), ...value });

export function deviceFor(scanner: Scanner): Device {
  const props: DeviceProperty[] = [];
  if (scanner.modality === 'MR' && scanner.fieldT) {
    props.push(property('field-strength', 'Magnetic field strength', {
      valueQuantity: [{ value: scanner.fieldT, unit: 'T', system: UCUM, code: 'T' }],
    }));
  }
  props.push(property('ready-power', 'Power draw when ready (illustrative profile)', {
    valueQuantity: [{ value: scanner.readyKw, unit: 'kW', system: UCUM, code: 'kW' }],
  }));

  const current = scanner.lowPower.find((l) => l.id === scanner.power.lowPowerId);
  props.push(property('power-state', 'Power state (simulated)', {
    valueCode: [
      concept(CS.powerState, scanner.power.state, POWER_STATE_DISPLAY[scanner.power.state]),
      ...(current ? [concept(CS.lowPowerState, current.id, current.label)] : []),
    ],
  }));
  if (scanner.lowPower.length) {
    props.push(property('low-power-states', 'Low-power states available', {
      valueCode: scanner.lowPower.map((l) => concept(CS.lowPowerState, l.id, l.label)),
    }));
  }
  const flags: CodeableConcept[] = [
    ...(scanner.alwaysReady ? [concept(CS.scannerFlag, 'always-ready', 'Always ready (never naps)')] : []),
    ...(scanner.onCall ? [concept(CS.scannerFlag, 'on-call', 'On call (quick-wake states only)')] : []),
    ...scanner.tags.map((t) => concept(CS.scannerFlag, t, t)),
  ];
  if (flags.length) props.push(property('flags', 'Scheduling flags', { valueCode: flags }));

  const note: Annotation[] = [{ text: `Power states are simulated. ${APP_NAME} never controls a scanner.` }];
  if (scanner.modality === 'MR') note.push({ text: 'Magnet is always ON — MR safety zones unchanged.' });

  return {
    resourceType: 'Device',
    id: scanner.id,
    meta: meta(),
    status: 'active',
    deviceName: [{ name: scanner.name, type: 'user-friendly-name' }],
    type: { coding: [MODALITY_CODING[scanner.modality]], text: scanner.modality === 'MR' ? 'MRI scanner' : 'CT scanner' },
    property: props,
    note,
  };
}

// ── Patient ─────────────────────────────────────────────────────────────────

const LANGUAGE_DISPLAY: Record<string, string> = { en: 'English', es: 'Spanish' };

/** Display name and language only. The /p/[token] link token and linkOpenedAt are never exported. */
export function patientFor(p: AppPatient): Patient {
  const display = LANGUAGE_DISPLAY[p.language];
  return {
    resourceType: 'Patient',
    id: p.id,
    meta: meta(),
    active: true,
    name: [{ text: p.displayName }],
    communication: [{
      language: { coding: [{ system: BCP47, code: p.language, ...(display ? { display } : {}) }], ...(display ? { text: display } : {}) },
      preferred: true,
    }],
  };
}

// ── Collections ─────────────────────────────────────────────────────────────

export const EXPORTED_TYPES: readonly ExportedType[] = ['Task', 'Appointment', 'Device', 'Patient'];

export function isExportedType(type: string): type is ExportedType {
  return (EXPORTED_TYPES as readonly string[]).includes(type);
}

/** Every resource of one type, in a stable order: Tasks by authoredOn, Appointments by start, then id. */
export function resourcesOf(state: AppState, type: ExportedType, ix: StateIndex = indexState(state)): ExportedResource[] {
  const byTimeThenId = <T extends { id: string }>(time: (x: T) => string) => (a: T, b: T) =>
    compareISO(time(a), time(b)) || a.id.localeCompare(b.id);
  switch (type) {
    case 'Task':
      return state.concerns.slice().sort(byTimeThenId((c) => c.createdAt)).map((c) => taskFor(c, ix));
    case 'Appointment':
      return state.slots.slice().sort(byTimeThenId((s) => s.start)).map((s) => appointmentFor(s, ix));
    case 'Device':
      return state.scanners.map(deviceFor);
    case 'Patient':
      return state.patients.map(patientFor);
  }
}
