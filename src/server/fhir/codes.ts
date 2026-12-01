/**
 * Code systems, extension URLs and the status maps of the FHIR export.
 *
 * Our own vocabularies (concern category, role, slot kind …) live under LOCAL_BASE.
 * `.example` is a reserved top-level domain (RFC 2606), so these URLs are clearly local to
 * the fictional Lakeside Imaging site and can never resolve to someone else's server. The
 * app name is not in them (CLAUDE.md: never hardcode it).
 */
import type {
  ConcernCategory, ConcernSeverity, ConcernStatus, Modality, PowerState, ResolutionOutcome, Role,
  SlotKind, SlotPriority, SlotStatus,
} from '@/lib/types';
import type { AppointmentStatus, Coding, RequestPriority, TaskStatus } from './types';

export const LOCAL_BASE = 'https://lakeside-imaging.example/fhir';

const cs = (name: string) => `${LOCAL_BASE}/CodeSystem/${name}`;
const ext = (name: string) => `${LOCAL_BASE}/StructureDefinition/${name}`;

export const CS = {
  concernCategory: cs('concern-category'),
  concernSeverity: cs('concern-severity'),
  concernStatus: cs('concern-status'),
  role: cs('staff-role'),
  resolutionOutcome: cs('resolution-outcome'),
  taskParameter: cs('task-parameter'),
  slotKind: cs('slot-kind'),
  slotStatus: cs('slot-status'),
  deviceProperty: cs('device-property'),
  powerState: cs('power-state'),
  lowPowerState: cs('low-power-state'),
  scannerFlag: cs('scanner-flag'),
} as const;

export const EXT = {
  concernSeverity: ext('concern-severity'),
  resolveByLate: ext('resolve-by-late'),
  aiSource: ext('triage-source'),
  slotStatus: ext('slot-status'),
  backfilledFrom: ext('backfilled-from'),
} as const;

/**
 * Code systems implied by the R4 required bindings of code-typed elements, for token search
 * with `system|code` on status and priority.
 */
export const FHIR_CS = {
  taskStatus: 'http://hl7.org/fhir/task-status',
  requestPriority: 'http://hl7.org/fhir/request-priority',
  appointmentStatus: 'http://hl7.org/fhir/appointmentstatus',
  deviceStatus: 'http://hl7.org/fhir/device-status',
} as const;

/** External systems. */
export const UCUM = 'http://unitsofmeasure.org';
export const BCP47 = 'urn:ietf:bcp:47';
export const DICOM_DCM = 'http://dicom.nema.org/resources/ontology/DCM';

/**
 * Every exported resource is marked as test data in meta.security: the whole site is
 * simulated (rule 1). R4's security-labels page names the test-data label "ActCode.HTEST",
 * but the R4 v3-ActCode code system has no HTEST; v3-ActReason does ("test health data",
 * under SYSDEV), so that is the system used here (docs/DECISIONS.md).
 */
export const SIMULATED_DATA: Coding = {
  system: 'http://terminology.hl7.org/CodeSystem/v3-ActReason',
  code: 'HTEST',
  display: 'test health data',
};

// ── Displays ────────────────────────────────────────────────────────────────

export const CATEGORY_DISPLAY: Record<ConcernCategory, string> = {
  implant_device: 'Implant or device',
  metal_foreign_body: 'Metal or foreign body',
  pregnancy_breastfeeding: 'Pregnancy or breastfeeding',
  contrast_allergy: 'Contrast allergy',
  kidney_function: 'Kidney function',
  sedation_medication: 'Sedation or medication',
  claustrophobia_anxiety: 'Claustrophobia or anxiety',
  pain_positioning: 'Pain or positioning',
  mobility_transfer: 'Mobility or transfer',
  language_interpreter: 'Language or interpreter',
  prep_instructions: 'Prep instructions',
  logistics: 'Logistics',
  other: 'Other',
};

export const CONCERN_STATUS_DISPLAY: Record<ConcernStatus, string> = {
  new: 'New', triaged: 'Triaged', assigned: 'Assigned', in_progress: 'In progress',
  resolved: 'Resolved', escalated: 'Escalated',
};

export const ROLE_DISPLAY: Record<Role, string> = {
  nurse: 'Nurse', technologist: 'Technologist', radiologist: 'Radiologist', scheduler: 'Scheduler',
};

export const OUTCOME_DISPLAY: Record<ResolutionOutcome, string> = {
  cleared: 'Cleared', plan_in_place: 'Plan in place', info_given: 'Information given',
  moved_scanner: 'Moved to another scanner', rescheduled: 'Rescheduled', exam_changed: 'Exam changed',
  cancelled: 'Cancelled',
};

export const SLOT_KIND_DISPLAY: Record<SlotKind, string> = {
  exam: 'Exam', qa: 'Scanner quality assurance', service: 'Scanner service',
};

export const POWER_STATE_DISPLAY: Record<PowerState, string> = {
  scanning: 'Scanning', ready: 'Ready', entering: 'Entering a low-power state',
  napping: 'In a low-power state', waking: 'Waking up',
};

/** DICOM CID 29 (Acquisition Modality) meanings for our modalities. */
export const MODALITY_CODING: Record<Modality, Coding> = {
  MR: { system: DICOM_DCM, code: 'MR', display: 'Magnetic Resonance' },
  CT: { system: DICOM_DCM, code: 'CT', display: 'Computed Tomography' },
};

// ── Status maps ─────────────────────────────────────────────────────────────

/**
 * Concern → Task.status. The exact concern status always travels in Task.businessStatus.
 * `escalated` (overdue, emergency, or escalated by staff) is still open work: requested until
 * someone owns it, accepted once someone does, in-progress if work had started (staff can
 * escalate a concern that is in progress; R4 has no in-progress → accepted transition).
 */
export function taskStatusFor(status: ConcernStatus, hasAssignee: boolean, started = false): TaskStatus {
  switch (status) {
    case 'new':
    case 'triaged':
      return 'requested';
    case 'assigned':
      return 'accepted';
    case 'in_progress':
      return 'in-progress';
    case 'resolved':
      return 'completed';
    case 'escalated':
      if (!hasAssignee) return 'requested';
      return started ? 'in-progress' : 'accepted';
  }
}

/** Concern → Task.priority: an emergency is stat; otherwise by severity. */
export function taskPriorityFor(severity: ConcernSeverity, emergency: boolean): RequestPriority {
  if (emergency) return 'stat';
  return severity === 'blocker' ? 'asap' : severity === 'needs_action' ? 'urgent' : 'routine';
}

/**
 * Slot → Appointment.status. The exact slot status always travels in the slot-status
 * extension (R4 has no in-progress or moved appointment status). R4's workflow puts an
 * appointment at `fulfilled` once the patient and staff meet and the service begins (the
 * Encounter then tracks progress), so a running exam is already `fulfilled`.
 */
export const APPOINTMENT_STATUS: Record<SlotStatus, AppointmentStatus> = {
  scheduled: 'booked',
  arrived: 'arrived',
  in_progress: 'fulfilled',
  completed: 'fulfilled',
  cancelled: 'cancelled',
  moved: 'cancelled',
  no_show: 'noshow',
};

/**
 * Slot priority → Appointment.priority (unsignedInt). R4 follows iCal: 0 undefined,
 * 1 highest, 9 lowest; iCal maps a three-level scheme to 1–4 high, 5 medium, 6–9 low.
 */
export const APPOINTMENT_PRIORITY: Record<SlotPriority, number> = { stat: 1, urgent: 2, routine: 5 };
