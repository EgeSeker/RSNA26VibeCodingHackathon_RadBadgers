/**
 * Minimal deterministic triage (a `TriageFn`) so the core works before
 * workstream B's src/ai/fallback.ts exists. EN/ES keyword classifier plus the
 * CLAUDE.md §8.2 routing table and a template reply.
 *
 * It sorts and routes only. It never clears a safety question (rule 5), and the
 * reply never gives advice or promises clearance (rule 6).
 */
import type { TriageConcern, TriageFn, TriageInput, TriageResult } from '@/lib/actions';
import {
  CONCERN_CATEGORIES, type ConcernCategory, type ConcernSeverity, type Role,
} from '@/lib/types';

// ── Text normalization ──────────────────────────────────────────────────────

/** Lowercase, accents stripped, apostrophes removed: "Can't … intérprete" → "cant … interprete". */
export function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’`]/g, '');
}

/** Keyword matches at a word start, so 'eat' does not match 'great'. Keywords are normalized. */
function hasAny(norm: string, keywords: readonly string[]): boolean {
  return keywords.some((k) => new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(norm));
}

// ── Keywords (EN + ES, normalized) ─────────────────────────────────────────

const KEYWORDS: Record<Exclude<ConcernCategory, 'other'>, readonly string[]> = {
  implant_device: [
    'pacemaker', 'marcapaso', 'implant', 'defibrillator', 'desfibrilador', 'stent', 'cochlear', 'coclear',
    'neurostimulator', 'neuroestimulador', 'insulin pump', 'bomba de insulina', 'icd',
  ],
  metal_foreign_body: [
    'metal', 'shrapnel', 'metralla', 'bullet', 'bala', 'welder', 'welding', 'soldador', 'piercing', 'esquirla',
  ],
  pregnancy_breastfeeding: [
    'pregnan', 'embarazada', 'embarazo', 'breastfeed', 'breast feed', 'amamant', 'lactancia', 'lactando',
  ],
  contrast_allergy: [
    'allerg', 'hives', 'alergi', 'urticaria', 'ronchas', 'contrast reaction', 'reaction to contrast', 'reaction to dye',
  ],
  kidney_function: ['kidney', 'renal', 'dialysis', 'rinon', 'dialisis'],
  sedation_medication: [
    'sedat', 'sedac', 'sedant', 'medication', 'medicine', 'valium', 'lorazepam', 'medicamento', 'medicina', 'pastilla',
  ],
  claustrophobia_anxiety: [
    'panic', 'nervous', 'claustrophob', 'anxious', 'anxiety', 'scared', 'afraid', 'panico', 'nervios', 'ansiedad',
    'miedo', 'claustrofob',
  ],
  pain_positioning: [
    'pain', 'hurt', 'lie flat', 'lie still', 'lying', 'dolor', 'duele', 'acostar',
  ],
  mobility_transfer: [
    'wheelchair', 'walker', 'cane', 'cant walk', 'cannot walk', 'transfer', 'silla de ruedas', 'andador', 'baston',
    'no puedo caminar',
  ],
  language_interpreter: [
    'interpreter', 'interprete', 'translator', 'traductor', 'sign language', 'lengua de senas', 'idioma',
  ],
  prep_instructions: [
    'fast', 'eat', 'drink', 'prepar', 'prep', 'instruction', 'ayuno', 'ayunar', 'comer', 'beber', 'instruccion',
  ],
  logistics: [
    'parking', 'park', 'estacionamiento', 'estacionar', 'directions', 'entrance', 'entrada', 'ride', 'transport',
    'transporte', 'reschedule', 'cambiar la cita',
  ],
};

const EMERGENCY_KEYWORDS = [
  'chest pain', 'cant breathe', 'cannot breathe', 'can not breathe', 'dolor de pecho', 'no puedo respirar',
  'suicid', 'kill myself', 'matarme',
] as const;

/** Common Spanish words, to tell the text's language apart from the UI language. */
const SPANISH_HINTS = [
  'tengo', 'necesito', 'estoy', 'que', 'por favor', 'gracias', 'el', 'la', 'los', 'las', 'mi', 'una', 'desde', 'pero',
] as const;

// ── Routing table (CLAUDE.md §8.2) ──────────────────────────────────────────

interface Route { ownerRole: Role; severity: ConcernSeverity; extraSetupMinEstimate: TriageConcern['extraSetupMinEstimate'] }

function routeFor(category: ConcernCategory, input: TriageInput): Route {
  const mr = input.modality === 'MR';
  const contrast = input.exam.contrast;
  switch (category) {
    case 'implant_device': return { ownerRole: 'technologist', severity: mr ? 'blocker' : 'needs_action', extraSetupMinEstimate: 0 };
    case 'metal_foreign_body': return { ownerRole: 'technologist', severity: mr ? 'blocker' : 'needs_action', extraSetupMinEstimate: 0 };
    case 'pregnancy_breastfeeding': return { ownerRole: 'radiologist', severity: 'blocker', extraSetupMinEstimate: 0 };
    case 'contrast_allergy': return { ownerRole: 'radiologist', severity: contrast ? 'blocker' : 'info', extraSetupMinEstimate: 0 };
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

const RED_FLAGS: Partial<Record<ConcernCategory, string>> = {
  implant_device: 'implanted device',
  metal_foreign_body: 'possible metal in body',
  pregnancy_breastfeeding: 'possible pregnancy',
};

// ── Patient-facing text (plain language, no advice, no clearance) ───────────

/** Chip labels in English and Spanish. Also used as rawText when the patient only taps chips. */
export const CHIP_LABELS: Record<'en' | 'es', Record<ConcernCategory, string>> = {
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
  const lang = language === 'es' ? 'es' : 'en';
  return chips.map((c) => CHIP_LABELS[lang][c]).join(', ');
}

const ROLE_NAME = {
  en: { nurse: 'a nurse', technologist: 'a technologist', radiologist: 'a radiologist', scheduler: 'our scheduling team' },
  es: { nurse: 'una enfermera', technologist: 'un tecnólogo', radiologist: 'un radiólogo', scheduler: 'el equipo de citas' },
} as const;

function joinNames(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;
}

function replyFor(lang: 'en' | 'es', roles: Role[], emergency: boolean): string {
  const unique = [...new Set(roles)];
  const names = joinNames(unique.map((r) => ROLE_NAME[lang][r]), lang === 'es' ? 'y' : 'and');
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
function detectLanguage(text: string, uiLanguage: string): string {
  if (!text.trim()) return uiLanguage;
  if (/[ñáéíóú¿¡]/i.test(text)) return 'es';
  const norm = normalize(text);
  const hits = SPANISH_HINTS.filter((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(norm)).length;
  return hits >= 2 ? 'es' : uiLanguage;
}

export const fallbackTriageStub: TriageFn = (input: TriageInput): TriageResult => {
  const norm = normalize(input.text);
  const found = new Set<ConcernCategory>(input.chips);
  for (const [cat, words] of Object.entries(KEYWORDS) as [ConcernCategory, readonly string[]][]) {
    if (hasAny(norm, words)) found.add(cat);
  }
  if (found.size === 0) found.add('other');

  const emergency = hasAny(norm, EMERGENCY_KEYWORDS);
  const language = detectLanguage(input.text, input.language);
  const replyLang = language === 'es' ? 'es' : 'en';

  // Keep the order of CONCERN_CATEGORIES so results are stable.
  const concerns: TriageConcern[] = CONCERN_CATEGORIES.filter((c) => found.has(c)).map((category) => {
    const route = routeFor(category, input);
    const redFlags: string[] = [];
    const flag = RED_FLAGS[category];
    if (flag && (category !== 'implant_device' && category !== 'metal_foreign_body' || input.modality === 'MR')) redFlags.push(flag);
    if (category === 'contrast_allergy' && input.exam.contrast) redFlags.push('prior reaction with a contrast exam');
    if (emergency) redFlags.push('possible emergency');
    return {
      category, ...route,
      summary: SUMMARY[category], suggestedActions: ACTIONS[category].slice(0, 4), redFlags,
    };
  });

  const text = input.text.trim() || chipLabels(input.chips, input.language);
  return {
    language,
    englishText: language === 'en' ? text : `[${language}, not translated by offline rules] ${text}`,
    emergency,
    concerns,
    patientReply: replyFor(replyLang, emergency ? ['nurse'] : concerns.map((c) => c.ownerRole), emergency),
  };
};
