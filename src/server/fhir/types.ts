/**
 * The subset of FHIR R4 (4.0.1) that the read-only export emits (CLAUDE.md §14, P2-19).
 * Hand-written, no FHIR library (rule 14: keep it small). Element names, cardinalities
 * and required value sets follow the R4 spec pages for each resource; see
 * docs/DECISIONS.md for the mapping choices.
 */

export const FHIR_VERSION = '4.0.1';

// ── Data types ──────────────────────────────────────────────────────────────

export interface Coding { system?: string; code?: string; display?: string }
export interface CodeableConcept { coding?: Coding[]; text?: string }
export interface Reference { reference?: string; display?: string }
export interface Period { start?: string; end?: string }
/** Quantity and Duration (UCUM units, system http://unitsofmeasure.org). */
export interface Quantity { value: number; unit: string; system: string; code: string }
export interface Annotation { authorString?: string; time?: string; text: string }
export interface HumanName { text: string }
export interface Extension {
  url: string;
  valueCode?: string; valueBoolean?: boolean; valueString?: string; valueReference?: Reference;
}
export interface Meta { lastUpdated?: string; security?: Coding[] }

interface DomainResource {
  id: string;
  meta: Meta;
  extension?: Extension[];
}

// ── Resources ───────────────────────────────────────────────────────────────

export const TASK_STATUSES = [
  'draft', 'requested', 'received', 'accepted', 'rejected', 'ready', 'cancelled', 'in-progress',
  'on-hold', 'failed', 'completed', 'entered-in-error',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_INTENTS = [
  'unknown', 'proposal', 'plan', 'order', 'original-order', 'reflex-order', 'filler-order',
  'instance-order', 'option',
] as const;
export type TaskIntent = (typeof TASK_INTENTS)[number];

export const REQUEST_PRIORITIES = ['routine', 'urgent', 'asap', 'stat'] as const;
export type RequestPriority = (typeof REQUEST_PRIORITIES)[number];

export interface TaskParameter {
  type: CodeableConcept;
  valueString?: string; valueCodeableConcept?: CodeableConcept; valueDuration?: Quantity;
}

export interface Task extends DomainResource {
  resourceType: 'Task';
  status: TaskStatus;
  businessStatus?: CodeableConcept;
  intent: TaskIntent;
  priority?: RequestPriority;
  code?: CodeableConcept;
  description?: string;
  focus?: Reference;
  for?: Reference;
  executionPeriod?: Period;
  authoredOn?: string;
  lastModified?: string;
  requester?: Reference;
  performerType?: CodeableConcept[];
  owner?: Reference;
  note?: Annotation[];
  restriction?: { period?: Period };
  input?: TaskParameter[];
  output?: TaskParameter[];
}

export const APPOINTMENT_STATUSES = [
  'proposed', 'pending', 'booked', 'arrived', 'fulfilled', 'cancelled', 'noshow', 'entered-in-error',
  'checked-in', 'waitlist',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const PARTICIPANT_REQUIRED = ['required', 'optional', 'information-only'] as const;
export const PARTICIPATION_STATUSES = ['accepted', 'declined', 'tentative', 'needs-action'] as const;

export interface AppointmentParticipant {
  actor: Reference;
  required: (typeof PARTICIPANT_REQUIRED)[number];
  status: (typeof PARTICIPATION_STATUSES)[number];
}

export interface Appointment extends DomainResource {
  resourceType: 'Appointment';
  status: AppointmentStatus;
  cancelationReason?: CodeableConcept;
  serviceType?: CodeableConcept[];
  appointmentType?: CodeableConcept;
  priority?: number;
  description?: string;
  supportingInformation?: Reference[];
  start?: string;
  end?: string;
  minutesDuration?: number;
  participant: AppointmentParticipant[];
}

export const DEVICE_STATUSES = ['active', 'inactive', 'entered-in-error', 'unknown'] as const;
export const DEVICE_NAME_TYPES = [
  'udi-label-name', 'user-friendly-name', 'patient-reported-name', 'manufacturer-name', 'model-name', 'other',
] as const;

export interface DeviceProperty {
  type: CodeableConcept;
  valueQuantity?: Quantity[];
  valueCode?: CodeableConcept[];
}

export interface Device extends DomainResource {
  resourceType: 'Device';
  status: (typeof DEVICE_STATUSES)[number];
  deviceName: { name: string; type: (typeof DEVICE_NAME_TYPES)[number] }[];
  type: CodeableConcept;
  property?: DeviceProperty[];
  note?: Annotation[];
}

export interface Patient extends DomainResource {
  resourceType: 'Patient';
  active: boolean;
  name: HumanName[];
  communication?: { language: CodeableConcept; preferred?: boolean }[];
}

export type ExportedResource = Task | Appointment | Device | Patient;
export type ExportedType = ExportedResource['resourceType'];

export interface BundleEntry {
  fullUrl: string;
  resource: ExportedResource;
  search: { mode: 'match' };
}

export interface Bundle {
  resourceType: 'Bundle';
  meta: Meta;
  type: 'searchset';
  timestamp: string;
  total: number;
  link: { relation: 'self'; url: string }[];
  /** Absent when nothing is returned: JSON arrays are never empty in FHIR. */
  entry?: BundleEntry[];
}

export interface CapabilityStatement {
  resourceType: 'CapabilityStatement';
  status: 'active';
  date: string;
  publisher?: string;
  kind: 'instance';
  software?: { name: string };
  implementation: { description: string; url: string };
  fhirVersion: typeof FHIR_VERSION;
  format: string[];
  rest: {
    mode: 'server';
    documentation?: string;
    security?: { cors?: boolean; description?: string };
    resource: {
      type: ExportedType;
      documentation?: string;
      interaction: { code: 'read' | 'search-type' }[];
      searchParam: { name: string; type: 'token' | 'reference' | 'date'; documentation?: string }[];
    }[];
  }[];
}

export const ISSUE_SEVERITIES = ['fatal', 'error', 'warning', 'information'] as const;

export interface OperationOutcome {
  resourceType: 'OperationOutcome';
  issue: {
    severity: (typeof ISSUE_SEVERITIES)[number];
    code: string;
    diagnostics: string;
  }[];
}

export type FhirBody = Bundle | ExportedResource | CapabilityStatement | OperationOutcome;
