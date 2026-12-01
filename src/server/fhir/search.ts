/**
 * The FHIR REST layer as pure functions: capabilities, read and search over the mapped
 * resources. Route handlers in src/app/api/fhir/ only turn a Request into these inputs and
 * a FhirResult into a Response (http.ts).
 *
 * Search follows R4 search.html for the small set of parameters each type supports:
 * - repeated parameters AND together; comma-separated values in one parameter OR together;
 * - empty values are ignored;
 * - every value is parsed before any matching, so a value that cannot be parsed is always a
 *   400, whatever the data;
 * - unknown or unsupported parameters are ignored (and left out of the self link) unless the
 *   client sends `Prefer: handling=strict`, which turns them into a 400;
 * - a modifier (`status:not`) on a supported parameter is always a 400;
 * - `_count` caps the entries returned (`_count=0`: total only). There is no paging: the
 *   whole data set is a few hundred resources;
 * - the self link lists the parameters that were used.
 */
import { APP_NAME, DEMO_TZ } from '@/lib/config';
import { addDays, atLocal, toMs } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { FHIR_CS, SIMULATED_DATA } from './codes';
import { EXPORTED_TYPES, indexState, isExportedType, resourcesOf } from './map';
import {
  FHIR_VERSION, type Appointment, type Bundle, type CapabilityStatement, type Coding, type Device,
  type ExportedResource, type ExportedType, type FhirBody, type OperationOutcome, type Patient, type Reference,
  type Task,
} from './types';

export interface FhirResult { status: number; body: FhirBody }

/** What a request carries besides the path: query parameters and content negotiation. */
export interface FhirRequestOptions {
  params?: URLSearchParams;
  /** The Accept header, if any. */
  accept?: string | null;
}

export interface FhirSearchRequest extends FhirRequestOptions {
  /** Service base, e.g. http://localhost:3000/api/fhir (no trailing slash). */
  base: string;
  type: string;
  params: URLSearchParams;
  /** The client sent `Prefer: handling=strict`. */
  strict: boolean;
}

export function outcome(status: number, code: string, diagnostics: string): FhirResult {
  const body: OperationOutcome = { resourceType: 'OperationOutcome', issue: [{ severity: 'error', code, diagnostics }] };
  return { status, body };
}

const unsupportedType = (type: string) =>
  outcome(404, 'not-supported', `Resource type "${type}" is not supported here. Supported: ${EXPORTED_TYPES.join(', ')}.`);

// ── Content negotiation ─────────────────────────────────────────────────────

const JSON_FORMATS = new Set(['json', 'application/json', 'application/fhir+json', 'application/json+fhir', 'text/json']);

/** Does an Accept header allow JSON? Absent or empty means anything (curl, plain fetch). */
export function acceptsJson(accept: string | null | undefined): boolean {
  if (!accept?.trim()) return true;
  return accept.split(',').some((range) => {
    const [media, ...params] = range.split(';').map((s) => s.trim().toLowerCase());
    const q = params.find((p) => p.startsWith('q='));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) return false;
    return media === '*/*' || media === 'application/*' || JSON_FORMATS.has(media) || media.endsWith('+json');
  });
}

/**
 * A 406 unless the client accepts JSON, the only format served here. `_format` overrides the
 * Accept header (R4 http.html); it is read from params where '+' is literal (http.ts).
 */
export function checkFormat(opts: FhirRequestOptions = {}): FhirResult | undefined {
  const f = opts.params?.get('_format');
  if (f) {
    if (JSON_FORMATS.has(f.split(';')[0].trim().toLowerCase())) return undefined;
    return outcome(406, 'not-supported', `Only JSON is served (_format=json or application/fhir+json), not "${f}".`);
  }
  if (acceptsJson(opts.accept)) return undefined;
  return outcome(406, 'not-supported', 'Only JSON is served (application/fhir+json); the Accept header allows no JSON type.');
}

// ── Values ──────────────────────────────────────────────────────────────────

/** A search value that cannot be parsed: answered with 400. */
class BadValue extends Error {}

type Predicate = (r: ExportedResource) => boolean;

/** Token value: code, system|code, |code (no system) or system| (any code in the system). */
function compileToken(value: string): (codings: Coding[]) => boolean {
  const bar = value.indexOf('|');
  if (bar < 0) return (codings) => codings.some((c) => c.code === value);
  const system = value.slice(0, bar);
  const code = value.slice(bar + 1);
  return (codings) => codings.some((c) => (system === '' ? !c.system : c.system === system) && (code === '' || c.code === code));
}

/**
 * Reference value: `Type/id`, a bare `id`, or an absolute URL on this server. Only references
 * to the parameter's target `types` match (`patient=Device/MR-2` matches nothing).
 */
function compileReference(value: string, base: string, types: readonly string[]): (ref: Reference | undefined) => boolean {
  const v = value.startsWith(`${base}/`) ? value.slice(base.length + 1) : value;
  const slash = v.indexOf('/');
  const wanted = slash < 0 ? types.map((t) => `${t}/${v}`) : types.includes(v.slice(0, slash)) ? [v] : [];
  return (ref) => !!ref?.reference && wanted.includes(ref.reference);
}

const DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?)?)?$/;
const DATE_PREFIXES = ['eq', 'ne', 'gt', 'lt', 'ge', 'le'] as const;
type DatePrefix = (typeof DATE_PREFIXES)[number];

const pad2 = (n: number) => String(n).padStart(2, '0');
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y: number, m: number) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
/** Local midnight in ms; the start of year 10000 (past FHIR's last date) is +Infinity. */
const localMidnight = (date: string) => (date.startsWith('10000') ? Number.POSITIVE_INFINITY : toMs(atLocal(date, '00:00', DEMO_TZ)));
/** Years before this lie wholly before any data; they map to an empty range at -Infinity. */
const FIRST_YEAR = 1900;

/**
 * The half-open range [lo, hi) in ms that a FHIR date search value stands for, at its
 * precision (a year, month, day, minute, second or fraction). Values without a time zone are
 * read in the site's zone (DEMO_TZ). Valid FHIR years are 0001–9999.
 */
export function dateRange(value: string): { lo: number; hi: number } {
  const m = DATE_RE.exec(value);
  if (!m) throw new BadValue(`"${value}" is not a FHIR date or dateTime`);
  const [, ys, mos, ds, hh, mi, ss, frac, tz] = m;
  const y = Number(ys);
  if (y < 1) throw new BadValue(`"${value}" has year 0000`);
  const mo = mos ? Number(mos) : 1;
  if (mo < 1 || mo > 12) throw new BadValue(`"${value}" has an invalid month`);
  const d = ds ? Number(ds) : 1;
  if (d < 1 || d > daysInMonth(y, mo)) throw new BadValue(`"${value}" is not a calendar date`);
  if (hh && (Number(hh) > 23 || Number(mi) > 59 || (ss !== undefined && Number(ss) > 59))) {
    throw new BadValue(`"${value}" has an invalid time`);
  }
  if (y < FIRST_YEAR) return { lo: Number.NEGATIVE_INFINITY, hi: Number.NEGATIVE_INFINITY };
  try {
    if (!mos) return { lo: localMidnight(`${ys}-01-01`), hi: localMidnight(`${y + 1}-01-01`) };
    if (!ds) {
      const next = mo === 12 ? `${y + 1}-01-01` : `${ys}-${pad2(mo + 1)}-01`;
      return { lo: localMidnight(`${ys}-${mos}-01`), hi: localMidnight(next) };
    }
    const date = `${ys}-${mos}-${ds}`;
    if (!hh) return { lo: localMidnight(date), hi: localMidnight(addDays(date, 1)) };
    const seconds = ss ? Number(ss) : 0;
    const fractionMs = frac ? Math.floor(Number(frac) * 1000) : 0;
    const lo = (tz
      ? Date.parse(`${date}T${hh}:${mi}:${pad2(seconds)}${tz}`)
      : toMs(atLocal(date, `${hh}:${mi}`, DEMO_TZ)) + seconds * 1000) + fractionMs;
    if (Number.isNaN(lo)) throw new BadValue(`"${value}" is not a valid dateTime`);
    // Width of the value's precision: a minute, a second, or the fraction's last digit (≥ 1 ms).
    const width = frac ? Math.max(1, 1000 / 10 ** (frac.length - 1)) : ss ? 1000 : 60_000;
    return { lo, hi: lo + width };
  } catch (err) {
    if (err instanceof BadValue) throw err;
    throw new BadValue(`"${value}" cannot be searched`);
  }
}

/** Date value with an optional prefix eq, ne, gt, lt, ge or le, matched against an instant. */
function compileDate(value: string): (iso: string | undefined) => boolean {
  const head = /^([a-z]{2})(?=\d)/.exec(value)?.[1];
  if (head && !(DATE_PREFIXES as readonly string[]).includes(head)) {
    throw new BadValue(`Date prefix "${head}" is not supported (use eq, ne, gt, lt, ge or le)`);
  }
  const prefix = (head ?? 'eq') as DatePrefix;
  const { lo, hi } = dateRange(head ? value.slice(2) : value);
  return (iso) => {
    if (!iso) return false;
    const t = toMs(iso);
    switch (prefix) {
      case 'eq': return t >= lo && t < hi;
      case 'ne': return !(t >= lo && t < hi);
      case 'gt': return t >= hi;
      case 'lt': return t < lo;
      case 'ge': return t >= lo;
      case 'le': return t < hi;
    }
  };
}

// ── Search parameters per type ──────────────────────────────────────────────

interface ParamDef {
  type: 'token' | 'reference' | 'date';
  documentation: string;
  /** Parse one (OR-) value up front (throws BadValue) and return its matcher. */
  compile: (value: string, base: string) => Predicate;
}

/** The search only ever hands a parameter resources of its own type. */
const as = <R extends ExportedResource>(f: (r: R) => boolean): Predicate => (r) => f(r as R);

const tokenParam = <R extends ExportedResource>(documentation: string, codings: (r: R) => Coding[]): ParamDef => ({
  type: 'token', documentation,
  compile: (value) => { const match = compileToken(value); return as<R>((r) => match(codings(r))); },
});

/** Token search on a code-typed element, whose system is implied by its required binding. */
const codeParam = <R extends ExportedResource>(documentation: string, system: string, code: (r: R) => string | undefined): ParamDef =>
  tokenParam<R>(documentation, (r) => { const c = code(r); return c ? [{ system, code: c }] : []; });

const refParam = <R extends ExportedResource>(documentation: string, types: readonly string[], refs: (r: R) => (Reference | undefined)[]): ParamDef => ({
  type: 'reference', documentation,
  compile: (value, base) => { const match = compileReference(value, base, types); return as<R>((r) => refs(r).some(match)); },
});

const dateParam = <R extends ExportedResource>(documentation: string, instant: (r: R) => string | undefined): ParamDef => ({
  type: 'date', documentation,
  compile: (value) => { const match = compileDate(value); return as<R>((r) => match(instant(r))); },
});

const ID_PARAM: ParamDef = {
  type: 'token', documentation: 'Logical id (exact, case-sensitive).', compile: (value) => (r) => r.id === value,
};

const PARAMS: Record<ExportedType, Record<string, ParamDef>> = {
  Task: {
    _id: ID_PARAM,
    status: codeParam<Task>('Task.status', FHIR_CS.taskStatus, (r) => r.status),
    'business-status': tokenParam<Task>(
      'Task.businessStatus: the exact concern status (new, triaged, assigned, in_progress, resolved, escalated).',
      (r) => r.businessStatus?.coding ?? []),
    code: tokenParam<Task>('Task.code: the concern category, e.g. implant_device.', (r) => r.code?.coding ?? []),
    priority: codeParam<Task>('Task.priority', FHIR_CS.requestPriority, (r) => r.priority),
    performer: tokenParam<Task>('Task.performerType: the owner role (nurse, technologist, radiologist, scheduler).',
      (r) => (r.performerType ?? []).flatMap((p) => p.coding ?? [])),
    patient: refParam<Task>('Task.for (Patient)', ['Patient'], (r) => [r.for]),
    subject: refParam<Task>('Task.for', ['Patient'], (r) => [r.for]),
    focus: refParam<Task>('Task.focus (Appointment): the slot the concern is about.', ['Appointment'], (r) => [r.focus]),
  },
  Appointment: {
    _id: ID_PARAM,
    status: codeParam<Appointment>('Appointment.status', FHIR_CS.appointmentStatus, (r) => r.status),
    'appointment-type': tokenParam<Appointment>('Appointment.appointmentType: exam, qa or service.',
      (r) => r.appointmentType?.coding ?? []),
    date: dateParam<Appointment>(
      `Appointment.start. Prefixes eq, ne, gt, lt, ge, le. Values without a time zone are read in ${DEMO_TZ}.`,
      (r) => r.start),
    patient: refParam<Appointment>('A Patient participant.', ['Patient'], (r) => r.participant.map((p) => p.actor)),
    actor: refParam<Appointment>('Any participant: a Patient or a Device (scanner).', ['Patient', 'Device'],
      (r) => r.participant.map((p) => p.actor)),
  },
  Device: {
    _id: ID_PARAM,
    status: codeParam<Device>('Device.status', FHIR_CS.deviceStatus, (r) => r.status),
    type: tokenParam<Device>('Device.type: DICOM modality code, MR or CT.', (r) => r.type.coding ?? []),
  },
  Patient: {
    _id: ID_PARAM,
    language: tokenParam<Patient>('Patient.communication.language (BCP-47, e.g. en, es).',
      (r) => (r.communication ?? []).flatMap((c) => c.language.coding ?? [])),
  },
};

/** Parameters that shape the response, not the match: never "unknown". */
const CONTROL_PARAMS = new Set(['_format', '_pretty', '_count']);

// ── Interactions ────────────────────────────────────────────────────────────

export function search(state: AppState, req: FhirSearchRequest): FhirResult {
  if (!isExportedType(req.type)) return unsupportedType(req.type);
  const format = checkFormat(req);
  if (format) return format;
  const defs = PARAMS[req.type];

  const used = new URLSearchParams();
  const criteria: Predicate[][] = [];
  let count: number | undefined;
  try {
    for (const [rawName, value] of req.params) {
      if (rawName === '_count') {
        if (value === '') continue;
        if (!/^\d+$/.test(value)) throw new BadValue(`_count must be a whole number, not "${value}"`);
        // Any count at or above the matches returns them all; clamp so the self link stays a plain integer.
        count = Math.min(Number(value), Number.MAX_SAFE_INTEGER);
        continue;
      }
      if (CONTROL_PARAMS.has(rawName)) continue;
      const [name, modifier] = rawName.split(':', 2);
      const def = Object.hasOwn(defs, name) ? defs[name] : undefined;
      if (!def) {
        if (req.strict) return outcome(400, 'not-supported', `Search parameter "${rawName}" is not supported for ${req.type}.`);
        continue;
      }
      if (modifier !== undefined) return outcome(400, 'not-supported', `Modifier ":${modifier}" is not supported on "${name}".`);
      const values = value.split(',').filter((v) => v !== '');
      if (!values.length) continue;
      used.append(name, value);
      criteria.push(values.map((v) => def.compile(v, req.base)));
    }
  } catch (err) {
    if (err instanceof BadValue) return outcome(400, 'invalid', err.message);
    throw err;
  }
  if (count !== undefined) used.append('_count', String(count));

  const matches = resourcesOf(state, req.type, indexState(state))
    .filter((r) => criteria.every((anyOf) => anyOf.some((match) => match(r))));
  const shown = count === undefined ? matches : matches.slice(0, count);

  const query = used.toString();
  const body: Bundle = {
    resourceType: 'Bundle',
    meta: { lastUpdated: state.clock.now, security: [SIMULATED_DATA] },
    type: 'searchset',
    timestamp: state.clock.now,
    total: matches.length,
    link: [{ relation: 'self', url: `${req.base}/${req.type}${query ? `?${query}` : ''}` }],
    ...(shown.length ? {
      entry: shown.map((resource) => ({
        fullUrl: `${req.base}/${resource.resourceType}/${resource.id}`,
        resource,
        search: { mode: 'match' as const },
      })),
    } : {}),
  };
  return { status: 200, body };
}

export function read(state: AppState, type: string, id: string, opts: FhirRequestOptions = {}): FhirResult {
  if (!isExportedType(type)) return unsupportedType(type);
  const format = checkFormat(opts);
  if (format) return format;
  // FHIR ids never start with '_' or '$': these are history (_history), _search or operations.
  if (/^[_$]/.test(id)) return outcome(404, 'not-supported', `${type}/${id} is not supported: this export offers read and search only.`);
  const found = resourcesOf(state, type, indexState(state)).find((r) => r.id === id);
  return found ? { status: 200, body: found } : outcome(404, 'not-found', `${type}/${id} was not found.`);
}

export function capabilities(state: AppState, base: string, opts: FhirRequestOptions = {}): FhirResult {
  const format = checkFormat(opts);
  if (format) return format;
  const body: CapabilityStatement = {
    resourceType: 'CapabilityStatement',
    status: 'active',
    date: state.clock.now,
    publisher: APP_NAME,
    kind: 'instance',
    software: { name: APP_NAME },
    implementation: {
      description: `${APP_NAME} read-only FHIR R4 export. All data is simulated (meta.security HTEST).`,
      url: base,
    },
    fhirVersion: FHIR_VERSION,
    format: ['application/fhir+json', 'json'],
    rest: [{
      mode: 'server',
      documentation: 'Read and search (GET, or POST [type]/_search with a form body) only. Concerns are Tasks, '
        + 'scanner slots are Appointments, scanners are Devices. Unknown search parameters are ignored unless the '
        + 'request sends Prefer: handling=strict. _count caps the entries returned; there is no paging.',
      security: { cors: false, description: 'No authentication: this is a demo that serves simulated data only.' },
      resource: EXPORTED_TYPES.map((type) => ({
        type,
        interaction: [{ code: 'read' as const }, { code: 'search-type' as const }],
        searchParam: Object.entries(PARAMS[type]).map(([name, def]) => ({ name, type: def.type, documentation: def.documentation })),
      })),
    }],
  };
  return { status: 200, body };
}
