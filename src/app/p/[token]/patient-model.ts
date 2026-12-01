/**
 * Pure helpers for the patient page (/p/[token]). Workstream B.
 * Words live here too: a small EN/ES dictionary, no i18n framework (§17).
 * Patient text is plain language, about 6th-grade level: no diagnosis, no advice,
 * no promise of clearance (rule 6).
 */
import { CHIP_LABELS, uiLang, type UiLang } from '@/ai/fallback';
import { toMs } from '@/lib/format';
import type { AppState, Concern, ConcernCategory, ISO, Patient, Role, Slot } from '@/lib/types';

export { CHIP_LABELS, uiLang, type UiLang };

/** Chips offered on the intake form, in this order (§6 categories, most common first). */
export const INTAKE_CHIPS: readonly ConcernCategory[] = [
  'claustrophobia_anxiety', 'pain_positioning', 'implant_device', 'metal_foreign_body',
  'pregnancy_breastfeeding', 'contrast_allergy', 'kidney_function', 'sedation_medication',
  'mobility_transfer', 'language_interpreter', 'prep_instructions', 'logistics', 'other',
];

export const TRACKER_STEPS = ['received', 'reviewing', 'plan_ready'] as const;
export type TrackerStep = (typeof TRACKER_STEPS)[number];

/**
 * Received → <Role> reviewing → Plan ready (Marcus's three steps in the demo).
 * `escalated` shows as reviewing (types.ts CONCERN_STATUSES); new and triaged as received.
 */
export function trackerStep(c: Pick<Concern, 'status'>): TrackerStep {
  switch (c.status) {
    case 'resolved': return 'plan_ready';
    case 'assigned': case 'in_progress': case 'escalated': return 'reviewing';
    default: return 'received';
  }
}

/** Patient for a link token. */
export function patientForToken(state: Pick<AppState, 'patients'>, token: string): Patient | undefined {
  return state.patients.find((p) => p.token === token);
}

/**
 * The visit to show at the top: the earliest exam that is still ahead (scheduled,
 * arrived, in progress); else the most recent completed one (for feedback).
 * Moved and cancelled slots are skipped (Elena sees her new Thursday slot).
 */
export function visitSlot(state: Pick<AppState, 'slots'>, patientId: string): Slot | undefined {
  const mine = state.slots.filter((s) => s.patientId === patientId && s.kind === 'exam');
  const ahead = mine.filter((s) => s.status === 'scheduled' || s.status === 'arrived' || s.status === 'in_progress')
    .sort((a, b) => toMs(a.start) - toMs(b.start));
  if (ahead.length) return ahead[0];
  return mine.filter((s) => s.status === 'completed').sort((a, b) => toMs(b.start) - toMs(a.start))[0];
}

export interface Submission { id: string; createdAt: ISO; rawText: string; concerns: Concern[] }

/** The patient's concerns grouped by submission, newest first; concerns keep their triage order. */
export function submissionsFor(state: Pick<AppState, 'concerns'>, patientId: string): Submission[] {
  const groups = new Map<string, Submission>();
  for (const c of state.concerns) {
    if (c.patientId !== patientId || c.source !== 'patient') continue;
    const key = c.submissionId ?? c.id;
    const g = groups.get(key);
    if (g) g.concerns.push(c);
    else groups.set(key, { id: key, createdAt: c.createdAt, rawText: c.rawText, concerns: [c] });
  }
  return [...groups.values()].sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt) || b.id.localeCompare(a.id));
}

// ── Dictionary ──────────────────────────────────────────────────────────────

const ROLE_SUBJECT: Record<UiLang, Record<Role, string>> = {
  en: { nurse: 'A nurse', technologist: 'A technologist', radiologist: 'A radiologist', scheduler: 'Our scheduling team' },
  es: { nurse: 'Una enfermera', technologist: 'Un tecnólogo', radiologist: 'Un radiólogo', scheduler: 'El equipo de citas' },
};
const ROLE_SHORT: Record<UiLang, Record<Role, string>> = {
  en: { nurse: 'Nurse', technologist: 'Technologist', radiologist: 'Radiologist', scheduler: 'Scheduler' },
  es: { nurse: 'Enfermera', technologist: 'Tecnólogo', radiologist: 'Radiólogo', scheduler: 'Equipo de citas' },
};

export const T = {
  en: {
    simulated: 'Simulated data',
    demoNotice: "Demo — please don't enter real health information.",
    emergencyNotice: 'For emergencies call 911. This form is not monitored for urgent problems.',
    emergencyNow: 'If this is an emergency, call 911 now.',
    site: 'Lakeside Imaging',
    yourScan: 'Your scan',
    at: 'at',
    notFound: 'We could not find this link. Please call the imaging desk.',
    noVisit: 'You have no upcoming scan.',
    loading: 'Loading…',
    goodToKnow: 'Good to know before your scan',
    askTitle: 'Anything we should know before your scan?',
    askHelp: 'Tap any that fit, write a note, or both.',
    messageLabel: 'Your message (optional)',
    messagePlaceholder: 'For example: I felt nervous in my last scan.',
    chars: 'characters',
    send: 'Send to my care team',
    sending: 'Sending…',
    sent: 'Sent. You can follow it below.',
    pickOne: 'Tap a topic or write a message.',
    sendError: 'Could not send. Please try again.',
    yourMessages: 'Your messages',
    youWrote: 'You wrote',
    stepReceived: 'Received',
    stepReviewing: (r: Role) => `${ROLE_SHORT.en[r]} reviewing`,
    stepPlan: 'Plan ready',
    receivedLine: (r: Role) => `We got your message. ${ROLE_SUBJECT.en[r]} will look at it.`,
    reviewingLine: (r: Role) => `${ROLE_SUBJECT.en[r]} is reviewing your question.`,
    planLine: 'Your care team has a plan for this.',
    changeLine: 'Your visit is changing. We will contact you.',
    replyFrom: (name: string, r: Role) => `Reply from ${name}, ${ROLE_SHORT.en[r].toLowerCase()}`,
    feedbackAsk: 'Did we help with this?',
    yes: 'Yes', no: 'No',
    thanks: 'Thank you for your feedback.',
    language: 'Language',
  },
  es: {
    simulated: 'Datos simulados',
    demoNotice: 'Demostración: por favor no escriba información de salud real.',
    emergencyNotice: 'En caso de emergencia llame al 911. Este formulario no se revisa para problemas urgentes.',
    emergencyNow: 'Si es una emergencia, llame al 911 ahora.',
    site: 'Lakeside Imaging',
    yourScan: 'Su estudio',
    at: 'a las',
    notFound: 'No encontramos este enlace. Por favor llame a la recepción de imágenes.',
    noVisit: 'No tiene un estudio próximo.',
    loading: 'Cargando…',
    goodToKnow: 'Bueno saber antes de su estudio',
    askTitle: '¿Hay algo que debamos saber antes de su estudio?',
    askHelp: 'Toque lo que aplique, escriba una nota, o ambos.',
    messageLabel: 'Su mensaje (opcional)',
    messagePlaceholder: 'Por ejemplo: Me puse nervioso en mi último estudio.',
    chars: 'caracteres',
    send: 'Enviar a mi equipo médico',
    sending: 'Enviando…',
    sent: 'Enviado. Puede seguirlo abajo.',
    pickOne: 'Toque un tema o escriba un mensaje.',
    sendError: 'No se pudo enviar. Intente de nuevo.',
    yourMessages: 'Sus mensajes',
    youWrote: 'Usted escribió',
    stepReceived: 'Recibido',
    stepReviewing: (r: Role) => `${ROLE_SHORT.es[r]} revisando`,
    stepPlan: 'Plan listo',
    receivedLine: (r: Role) => `Recibimos su mensaje. ${ROLE_SUBJECT.es[r]} lo revisará.`,
    reviewingLine: (r: Role) => `${ROLE_SUBJECT.es[r]} está revisando su pregunta.`,
    planLine: 'Su equipo médico tiene un plan para esto.',
    changeLine: 'Su cita va a cambiar. Nos comunicaremos con usted.',
    replyFrom: (name: string, r: Role) => `Respuesta de ${name}, ${ROLE_SHORT.es[r].toLowerCase()}`,
    feedbackAsk: '¿Le ayudamos con esto?',
    yes: 'Sí', no: 'No',
    thanks: 'Gracias por su opinión.',
    language: 'Idioma',
  },
} as const;

/** One plain line under the tracker, in the patient's language. */
export function statusLine(c: Pick<Concern, 'status' | 'ownerRole' | 'resolution'>, lang: UiLang): string {
  const t = T[lang];
  const step = trackerStep(c);
  if (step === 'received') return t.receivedLine(c.ownerRole);
  if (step === 'reviewing') return t.reviewingLine(c.ownerRole);
  const changed = c.resolution && ['rescheduled', 'moved_scanner', 'cancelled', 'exam_changed'].includes(c.resolution.outcome);
  return changed ? t.changeLine : t.planLine;
}

/** 'Tuesday, December 1' / 'martes, 1 de diciembre' in the demo time zone. */
export function fmtVisitDay(iso: ISO, lang: UiLang, tz: string): string {
  return new Intl.DateTimeFormat(lang === 'es' ? 'es-US' : 'en-US', {
    timeZone: tz, weekday: 'long', month: 'long', day: 'numeric',
  }).format(new Date(toMs(iso)));
}
