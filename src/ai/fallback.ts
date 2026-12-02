/**
 * Deterministic fallback triage (CLAUDE.md §8.2, §10). Workstream B.
 *
 * `fallbackTriage` is a `TriageFn` (src/lib/actions.ts): pure, no I/O, no clock,
 * same output for the same input. The `concern.submit` reducer calls it through
 * `safeTriage` in src/server/triage.ts, so the demo works offline (rule 11).
 *
 * It sorts and routes only. It never clears a safety question (rule 5), and the
 * patient reply never diagnoses, advises or promises clearance (rule 6). Resolve-by
 * is not computed here: the reducer uses `resolveByFor` in src/lib/rules.ts.
 *
 * Steps: normalize the text → EN/ES keyword match per category (plus any chips) →
 * §8.2 routing with the exam context (MR, contrast) → summaries, actions and red
 * flags from templates → a template reply in the patient's language that names
 * who follows up. One message can produce several concerns (Elena: pacemaker plus
 * interpreter).
 */
import type { TriageConcern, TriageFn, TriageInput, TriageResult } from '@/lib/actions';
import {
  CONCERN_CATEGORIES, type ConcernCategory, type ConcernSeverity, type Role,
} from '@/lib/types';

export type UiLang = 'en' | 'es';
export const uiLang = (language: string | undefined): UiLang => (language === 'es' ? 'es' : 'en');

// ── Text normalization ──────────────────────────────────────────────────────

/** Lowercase, accents stripped, apostrophes removed: "Can't … intérprete" → "cant … interprete". */
export function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’`]/g, '');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Keyword match at a word start, so 'eat' does not match 'great'. Keywords are normalized. */
function hasAny(norm: string, keywords: readonly string[]): boolean {
  return keywords.some((k) => new RegExp(`(^|[^a-z0-9])${escapeRe(k)}`).test(norm));
}

// ── Keywords (EN + ES, normalized, matched at word starts) ──────────────────

export const KEYWORDS: Record<Exclude<ConcernCategory, 'other'>, readonly string[]> = {
  implant_device: [
    'pacemaker', 'pace maker', 'marcapaso', 'implant', 'defibrillator', 'desfibrilador', 'stent', 'cochlear',
    'coclear', 'neurostimulator', 'neuroestimulador', 'insulin pump', 'bomba de insulina', 'icd', 'aneurysm clip',
    'clip de aneurisma', 'shunt', 'valvula',
  ],
  metal_foreign_body: [
    'metal', 'shrapnel', 'metralla', 'bullet', 'bala', 'welder', 'welding', 'soldador', 'piercing', 'esquirla',
    'screws', 'tornillo', 'plate in', 'placa',
  ],
  pregnancy_breastfeeding: [
    'pregnan', 'embarazada', 'embarazo', 'breastfeed', 'breast feed', 'nursing my baby', 'amamant', 'lactancia',
    'lactando',
  ],
  contrast_allergy: [
    'allerg', 'hives', 'alergi', 'urticaria', 'ronchas', 'contrast reaction', 'reaction to contrast', 'reaction to dye',
    'reaccion al contraste',
  ],
  kidney_function: ['kidney', 'renal', 'dialysis', 'rinon', 'rinones', 'dialisis'],
  sedation_medication: [
    'sedat', 'sedac', 'sedant', 'medication', 'medicine', 'valium', 'lorazepam', 'medicamento', 'medicina', 'pastilla',
    'calmante',
  ],
  claustrophobia_anxiety: [
    'panic', 'nervous', 'claustrophob', 'anxious', 'anxiety', 'scared', 'afraid', 'freak out', 'freaked out',
    'small space', 'tight space', 'enclosed', 'panico', 'nervios', 'nerviosa', 'nervioso', 'ansiedad', 'miedo',
    'claustrofob', 'espacios cerrados', 'lugares cerrados',
  ],
  pain_positioning: [
    'pain', 'hurt', 'lie flat', 'lie still', 'lying', 'back problem', 'dolor', 'duele', 'acostar', 'quieto', 'quieta',
  ],
  mobility_transfer: [
    'wheelchair', 'walker', 'cane', 'cant walk', 'cannot walk', 'transfer', 'help moving', 'silla de ruedas',
    'andador', 'baston', 'no puedo caminar', 'ayuda para moverme',
  ],
  language_interpreter: [
    'interpreter', 'interprete', 'translator', 'traductor', 'sign language', 'lengua de senas', 'idioma',
    'no hablo ingles', 'dont speak english',
  ],
  prep_instructions: [
    'fast', 'eat', 'drink', 'prepar', 'prep', 'instruction', 'ayuno', 'ayunar', 'comer', 'beber', 'instruccion',
  ],
  logistics: [
    'parking', 'park', 'estacionamiento', 'estacionar', 'directions', 'entrance', 'entrada', 'ride', 'transport',
    'transporte', 'reschedule', 'cambiar la cita', 'running late', 'llegar tarde',
  ],
};

export const EMERGENCY_KEYWORDS = [
  'chest pain', 'cant breathe', 'cannot breathe', 'can not breathe', 'trouble breathing', 'dolor de pecho',
  'no puedo respirar', 'suicid', 'kill myself', 'matarme', 'quitarme la vida', 'stroke', 'derrame cerebral',
] as const;

/** Signals that an implant needs a radiologist too (§8.2: "then radiologist if conditional or unknown"). */
const IMPLANT_UNSURE = ['conditional', 'condicional', 'unknown', 'not sure', 'dont know', 'no se', 'desconocido'];

/** Common Spanish words, to tell the text's language apart from the UI language. */
const SPANISH_HINTS = [
  'tengo', 'necesito', 'estoy', 'que', 'por favor', 'gracias', 'el', 'la', 'los', 'las', 'mi', 'una', 'desde', 'pero',
  'soy', 'tuve', 'puedo',
] as const;

/** Safety questions that rules and AI never clear, downgrade or drop (rule 5). */
export const SAFETY_CATEGORIES: readonly ConcernCategory[] = [
  'implant_device', 'metal_foreign_body', 'pregnancy_breastfeeding', 'contrast_allergy', 'kidney_function', 'sedation_medication',
];

// ── Routing table (CLAUDE.md §8.2) ──────────────────────────────────────────

export interface Route { ownerRole: Role; severity: ConcernSeverity; extraSetupMinEstimate: TriageConcern['extraSetupMinEstimate'] }

/** §8.2 defaults with the exam context applied. Exported for the tests and the board. */
export function routeFor(category: ConcernCategory, ctx: Pick<TriageInput, 'modality' | 'exam'>): Route {
  const mr = ctx.modality === 'MR';
  const contrast = ctx.exam.contrast;
  switch (category) {
    case 'implant_device': return { ownerRole: 'technologist', severity: mr ? 'blocker' : 'needs_action', extraSetupMinEstimate: 0 };
    case 'metal_foreign_body': return { ownerRole: 'technologist', severity: mr ? 'blocker' : 'needs_action', extraSetupMinEstimate: 0 };
    case 'pregnancy_breastfeeding': return { ownerRole: 'radiologist', severity: 'blocker', extraSetupMinEstimate: 0 };
    case 'contrast_allergy': return { ownerRole: 'radiologist', severity: contrast ? 'blocker' : 'info', extraSetupMinEstimate: contrast ? 5 : 0 };
    case 'kidney_function': return { ownerRole: 'nurse', severity: contrast ? 'needs_action' : 'info', extraSetupMinEstimate: 0 };
    case 'sedation_medication': return { ownerRole: 'nurse', severity: 'needs_action', extraSetupMinEstimate: 10 };
    case 'claustrophobia_anxiety': return { ownerRole: 'nurse', severity: 'needs_action', extraSetupMinEstimate: 10 };
    case 'pain_positioning': return { ownerRole: 'technologist', severity: 'needs_action', extraSetupMinEstimate: 5 };
    case 'mobility_transfer': return { ownerRole: 'technologist', severity: 'needs_action', extraSetupMinEstimate: 10 };
    case 'language_interpreter': return { ownerRole: 'scheduler', severity: 'needs_action', extraSetupMinEstimate: 5 };
    case 'prep_instructions': return { ownerRole: 'scheduler', severity: 'info', extraSetupMinEstimate: 0 };
    case 'logistics': return { ownerRole: 'scheduler', severity: 'info', extraSetupMinEstimate: 0 };
    case 'other': return { ownerRole: 'nurse', severity: 'needs_action', extraSetupMinEstimate: 0 };
  }
}

/** Staff-facing summaries (English, ≤ 140 chars). Sort and route only; never a clearance. */
const SUMMARY: Record<ConcernCategory, string> = {
  implant_device: 'Reports an implant or device; MR safety status needs checking.',
  metal_foreign_body: 'Reports possible metal in the body; needs screening.',
  pregnancy_breastfeeding: 'Reports pregnancy or breastfeeding; radiologist to review.',
  contrast_allergy: 'Reports an allergy or a past reaction; contrast plan needs review.',
  kidney_function: 'Reports a kidney problem; review before contrast.',
  sedation_medication: 'Asks about medicine or sedation for the scan.',
  claustrophobia_anxiety: 'Feels anxious or claustrophobic about the scan.',
  pain_positioning: 'Has pain or trouble lying still for the scan.',
  mobility_transfer: 'Needs help moving or transferring to the table.',
  language_interpreter: 'Needs an interpreter.',
  prep_instructions: 'Has questions about how to prepare.',
  logistics: 'Has a question about parking, directions or timing.',
  other: 'Patient question that needs a staff review.',
};

const ACTIONS: Record<ConcernCategory, string[]> = {
  implant_device: ['Identify the device make and model', 'Check MR conditions with the radiologist'],
  metal_foreign_body: ['Complete metal screening', 'Radiologist to review if metal is confirmed'],
  pregnancy_breastfeeding: ['Radiologist to review before the scan'],
  contrast_allergy: ['Radiologist to review the prior reaction', 'Nurse to contact the patient with the plan'],
  kidney_function: ['Check recent kidney function results', 'Radiologist to review if needed'],
  sedation_medication: ['Nurse to call the patient', 'Confirm a driver if sedation is planned'],
  claustrophobia_anxiety: ['Nurse to call and discuss comfort options', 'Plan extra time to settle'],
  pain_positioning: ['Plan positioning aids', 'Allow extra setup time'],
  mobility_transfer: ['Plan an assisted transfer', 'Allow extra setup time'],
  language_interpreter: ['Book an interpreter for the scan time'],
  prep_instructions: ['Send the preparation instructions'],
  logistics: ['Send parking and entrance directions'],
  other: ['Nurse to review and route'],
};

// ── Patient-facing words (plain language, EN + ES) ──────────────────────────

/** Chip labels in English and Spanish. Used on the patient page and as rawText for chip-only messages. */
export const CHIP_LABELS: Record<UiLang, Record<ConcernCategory, string>> = {
  en: {
    implant_device: 'Implant or device', metal_foreign_body: 'Metal in my body',
    pregnancy_breastfeeding: 'Pregnant or breastfeeding', contrast_allergy: 'Allergy to contrast dye',
    kidney_function: 'Kidney problems', sedation_medication: 'Medicine or sedation',
    claustrophobia_anxiety: 'Nervous in small spaces', pain_positioning: 'Pain or trouble lying still',
    mobility_transfer: 'Need help moving', language_interpreter: 'Need an interpreter',
    prep_instructions: 'How to prepare', logistics: 'Parking or directions', other: 'Something else',
  },
  es: {
    implant_device: 'Implante o dispositivo', metal_foreign_body: 'Metal en el cuerpo',
    pregnancy_breastfeeding: 'Embarazo o lactancia', contrast_allergy: 'Alergia al contraste',
    kidney_function: 'Problemas de riñón', sedation_medication: 'Medicina o sedación',
    claustrophobia_anxiety: 'Nervios en lugares cerrados', pain_positioning: 'Dolor o dificultad para estar quieto',
    mobility_transfer: 'Necesito ayuda para moverme', language_interpreter: 'Necesito un intérprete',
    prep_instructions: 'Cómo prepararme', logistics: 'Estacionamiento o direcciones', other: 'Otra cosa',
  },
};

export function chipLabels(chips: readonly ConcernCategory[], language: string): string {
  const lang = uiLang(language);
  return chips.map((c) => CHIP_LABELS[lang][c]).join(', ');
}

/** "a nurse", "una enfermera" … for sentences that name who follows up. */
export const ROLE_PHRASE: Record<UiLang, Record<Role, string>> = {
  en: { nurse: 'a nurse', technologist: 'a technologist', radiologist: 'a radiologist', scheduler: 'our scheduling team' },
  es: { nurse: 'una enfermera', technologist: 'un tecnólogo', radiologist: 'un radiólogo', scheduler: 'el equipo de citas' },
};

function joinNames(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;
}

/** Template reply: thanks, who follows up, nothing else (≤ 60 words, no advice, no clearance). */
export function replyFor(lang: UiLang, roles: readonly Role[], emergency: boolean): string {
  const unique = [...new Set(roles)];
  const names = joinNames(unique.map((r) => ROLE_PHRASE[lang][r]), lang === 'es' ? 'y' : 'and');
  const cap = names.charAt(0).toUpperCase() + names.slice(1);
  if (lang === 'es') {
    const [review, contact] = unique.length > 1 ? ['revisarán', 'se comunicarán'] : ['revisará', 'se comunicará'];
    const urgent = emergency ? 'Si es una emergencia, llame al 911 ahora. ' : '';
    return `${urgent}Gracias por avisarnos. ${cap} ${review} su mensaje y ${contact} con usted antes de su estudio.`;
  }
  const urgent = emergency ? 'If this is an emergency, call 911 now. ' : '';
  return `${urgent}Thank you for telling us. ${cap} will review your message and follow up with you before your scan.`;
}

// ── Classifier ──────────────────────────────────────────────────────────────

/** Spanish if it has Spanish letters or at least two common Spanish words; else the UI language decides. */
export function detectLanguage(text: string, uiLanguage: string): string {
  if (!text.trim()) return uiLanguage;
  if (/[ñáéíóú¿¡]/i.test(text)) return 'es';
  const norm = normalize(text);
  const hits = SPANISH_HINTS.filter((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(norm)).length;
  return hits >= 2 ? 'es' : uiLanguage;
}

/** Categories found in the text and chips, in CONCERN_CATEGORIES order (stable output). */
export function classify(text: string, chips: readonly ConcernCategory[]): ConcernCategory[] {
  const norm = normalize(text);
  const found = new Set<ConcernCategory>(chips);
  for (const [cat, words] of Object.entries(KEYWORDS) as [ConcernCategory, readonly string[]][]) {
    if (hasAny(norm, words)) found.add(cat);
  }
  if (found.size === 0) found.add('other');
  // "Something else" plus a real topic: the real topic is enough.
  if (found.size > 1) found.delete('other');
  return CONCERN_CATEGORIES.filter((c) => found.has(c));
}

export const fallbackTriage: TriageFn = (input: TriageInput): TriageResult => {
  const norm = normalize(input.text);
  const categories = classify(input.text, input.chips);
  const emergency = hasAny(norm, EMERGENCY_KEYWORDS);
  const language = detectLanguage(input.text, input.language);
  const mr = input.modality === 'MR';

  const concerns: TriageConcern[] = categories.map((category) => {
    const route = routeFor(category, input);
    const actions = [...ACTIONS[category]];
    const redFlags: string[] = [];
    if (category === 'implant_device' && mr) redFlags.push('implanted device');
    if (category === 'implant_device' && hasAny(norm, IMPLANT_UNSURE)) {
      redFlags.push('device may be MR-conditional or unknown');
      actions.push('Radiologist to review before the scan');
    }
    if (category === 'metal_foreign_body' && mr) redFlags.push('possible metal in body');
    if (category === 'pregnancy_breastfeeding') redFlags.push('possible pregnancy');
    if (category === 'contrast_allergy' && input.exam.contrast) redFlags.push('prior reaction with a contrast exam');
    if (emergency) redFlags.push('possible emergency');
    return {
      category, ...route,
      summary: SUMMARY[category], suggestedActions: [...new Set(actions)].slice(0, 4), redFlags,
    };
  });

  const text = input.text.trim() || chipLabels(input.chips, input.language);
  const topics = categories.map((c) => CHIP_LABELS.en[c].toLowerCase()).join('; ');
  return {
    language,
    // Offline rules do not translate. Staff see the original plus the topics found in English.
    englishText: language === 'en' ? text : `[${language}, not translated by offline rules; topics: ${topics}] ${text}`,
    emergency,
    concerns,
    patientReply: replyFor(uiLang(language), emergency ? ['nurse'] : concerns.map((c) => c.ownerRole), emergency),
  };
};
