/**
 * Pure view model for /about (CLAUDE.md §4, §7.1, §12). Workstream D.
 * The editable assumptions, their bounds (ASSUMPTION_BOUNDS, the same ones config.set
 * enforces), input parsing, the scanner power table, and the sources. No React, so it is
 * unit-tested in about-model.test.ts.
 */
import {
  ASSUMPTION_BOUNDS, CO2_FACTOR_AVOIDED, CO2_FACTOR_USED, DEFAULT_ASSUMPTIONS, isValidAssumption, resolveAssumptions,
  type AssumptionKey,
} from '@/lib/config';
import type { AppState } from '@/lib/types';

/** The numeric fields on /about, in display order. The CO2 factor is a choice of two, below. */
export const NUMBER_KEYS = [
  'PREP_LEAD_MIN', 'SAFETY_BUFFER_MIN', 'EXTRA_SETUP_CAP_MIN', 'MIN_NAP_MIN', 'MIN_SAVED_KWH', 'ELECTRICITY_USD_PER_KWH',
] as const satisfies readonly AssumptionKey[];
export type NumberKey = (typeof NUMBER_KEYS)[number];

/** Every key /about can change, for "Restore defaults". */
export const EDITABLE_KEYS = [...NUMBER_KEYS, 'GRID_KG_CO2_PER_KWH'] as const satisfies readonly AssumptionKey[];

const COPY: Record<NumberKey, { label: string; unit: string; help: string }> = {
  PREP_LEAD_MIN: { label: 'Ready before the next exam', unit: 'min', help: 'The scanner is fully ready this long before the next slot starts.' },
  SAFETY_BUFFER_MIN: { label: 'Safety margin on wake-up', unit: 'min', help: 'Wake-up finishes this much earlier than needed, on top of the above.' },
  EXTRA_SETUP_CAP_MIN: { label: 'Most extra setup from a concern', unit: 'min', help: 'Cap on the extra prep time a resolved concern can add, such as a comfort plan.' },
  MIN_NAP_MIN: { label: 'Shortest nap worth offering', unit: 'min', help: 'Shorter rests are not offered.' },
  MIN_SAVED_KWH: { label: 'Smallest saving worth a card', unit: 'kWh', help: 'Below this, stay quiet to avoid alert fatigue.' },
  ELECTRICITY_USD_PER_KWH: { label: 'Electricity price', unit: '$ per kWh', help: 'Used for every dollar figure on Impact.' },
};

export interface AssumptionField {
  key: NumberKey; label: string; unit: string; help: string;
  value: number; defaultValue: number; changed: boolean;
  min: number; max: number; step: number;
}

export function assumptionFields(state: AppState): AssumptionField[] {
  const a = resolveAssumptions(state.assumptions);
  return NUMBER_KEYS.map((key) => ({
    key, ...COPY[key], ...ASSUMPTION_BOUNDS[key],
    value: a[key], defaultValue: DEFAULT_ASSUMPTIONS[key], changed: a[key] !== DEFAULT_ASSUMPTIONS[key],
  }));
}

export type Parsed = { ok: true; value: number } | { ok: false; error: string };

/** Parse what someone typed into an assumption field, with the bounds config.set enforces. */
export function parseAssumption(key: AssumptionKey, raw: string): Parsed {
  const { min, max } = ASSUMPTION_BOUNDS[key];
  const text = raw.trim().replace(/^\$/, '');
  const value = Number(text);
  if (!text || !Number.isFinite(value)) return { ok: false, error: 'Enter a number.' };
  if (!isValidAssumption(key, value)) return { ok: false, error: `Enter a number from ${min} to ${max}.` };
  return { ok: true, value };
}

export const CO2_CHOICES = [
  { value: CO2_FACTOR_USED, label: 'Average grid, electricity used', note: 'EPA, eGRID 2022' },
  { value: CO2_FACTOR_AVOIDED, label: 'Electricity avoided', note: 'EPA, eGRID 2022' },
] as const;

/** The CO2 factor in use, and whether it is one of the two EPA choices (an env override may set another). */
export function co2Choice(state: AppState): { value: number; isChoice: boolean } {
  const value = resolveAssumptions(state.assumptions).GRID_KG_CO2_PER_KWH;
  return { value, isChoice: CO2_CHOICES.some((c) => c.value === value) };
}

/** config.set actions that put every key /about edits back to its default; empty when nothing changed. */
export function restoreDefaultsActions(state: AppState): { type: 'config.set'; key: AssumptionKey; value: number }[] {
  const a = resolveAssumptions(state.assumptions);
  return EDITABLE_KEYS
    .filter((key) => a[key] !== DEFAULT_ASSUMPTIONS[key])
    .map((key) => ({ type: 'config.set' as const, key, value: DEFAULT_ASSUMPTIONS[key] }));
}

export interface PowerRow { id: string; name: string; readyKw: string; states: string; exempt: boolean }

/** The scanner power profiles in use (illustrative, §7.4), one line per scanner. */
export function powerRows(state: AppState): PowerRow[] {
  return state.scanners.map((s) => ({
    id: s.id, name: s.name, readyKw: `${s.readyKw.toFixed(1)} kW`, exempt: s.alwaysReady,
    states: s.alwaysReady
      ? 'Always ready, never naps'
      : s.lowPower.map((l) => `${l.label} ${l.kw.toFixed(1)} kW (${l.wakeMin} min)`).join(' · '),
  }));
}

/**
 * The only evidence ScanReady cites (CLAUDE.md §12), paraphrased and kept short. Do not add
 * sources or statistics here that are not in §12.
 */
export const SOURCES = [
  { claim: 'A CT used about four times more energy idle than scanning; CT, MRI and cooling were 4% of one hospital’s energy.', cite: 'Heye, Radiology 2020' },
  { claim: 'MRI off overnight cut energy 25–33%; a power-save mode cut a further 22–28%.', cite: 'Woolen, Radiology 2023' },
  { claim: 'CT power-save between exams: 1.6 kW against 2.1 kW idle, 7.2% less energy, no workflow disruption reported.', cite: 'Hehenkamp, AJR 2026' },
  { claim: 'MRI scanners spent up to 90% of time in non-productive modes; staff often don’t know low-power options exist.', cite: 'Ghatpande, Applied Energy 2026; Van Sant, ACEEE 2026' },
  { claim: 'One 3T scanner measured 27.5 kW ready, 11.1 kW eco, 7.4 kW standby.', cite: 'Brühl, Magn Reson Med 2025' },
  { claim: '16.7% of 34,587 MRI exams had an unanticipated event, most patient-related.', cite: 'Sadigh, J Am Coll Radiol 2017' },
  { claim: '0.394 kg CO2 per kWh of electricity used; 0.672 per kWh avoided.', cite: 'EPA, eGRID 2022' },
] as const;

/** Full references for the README and the hover title on each short cite. */
export const FULL_CITES: Record<string, string> = {
  'Heye, Radiology 2020': 'Heye et al., Radiology 2020;295:593–605',
  'Woolen, Radiology 2023': 'Woolen et al., Radiology 2023',
  'Hehenkamp, AJR 2026': 'Hehenkamp et al., AJR 2026;226:e2533951',
  'Ghatpande, Applied Energy 2026; Van Sant, ACEEE 2026': 'Ghatpande et al., Applied Energy 2026;422:128290; Van Sant et al., ACEEE Summer Study 2026',
  'Brühl, Magn Reson Med 2025': 'Brühl et al., Magn Reson Med 2025;94:1824–1825',
  'Sadigh, J Am Coll Radiol 2017': 'Sadigh et al., J Am Coll Radiol 2017;14:765–772',
  'EPA, eGRID 2022': 'EPA Greenhouse Gas Equivalencies Calculator, eGRID 2022 data',
};
