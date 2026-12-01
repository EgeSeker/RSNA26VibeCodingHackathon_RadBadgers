/**
 * Constants and environment (CLAUDE.md §5, §7.1, §8.3). Owned by workstream A.
 * Change ADDITIVELY ONLY, and tell the team first (CLAUDE.md rule 12).
 *
 * Type-only imports only: scripts/ load this file directly with Node.
 *
 * Assumptions are the numbers editable on /about. The engine never reads
 * process.env: it takes `resolveAssumptions(state.assumptions)` as input, so
 * the server and every browser compute with the same numbers.
 */

import type { Role } from './types.ts';

// ── Assumptions (editable on /about, dispatched with `config.set`) ─────────

export const DEFAULT_ASSUMPTIONS = {
  /** Scanner must be ready this long before the next slot starts. */
  PREP_LEAD_MIN: 10,
  /** Margin on top of wake time. */
  SAFETY_BUFFER_MIN: 5,
  /** Cap on extra setup carried over from resolved concerns. */
  EXTRA_SETUP_CAP_MIN: 20,
  /** Shortest stay in a low-power state worth offering. */
  MIN_NAP_MIN: 10,
  /** Below this saving, stay quiet (alert fatigue). */
  MIN_SAVED_KWH: 0.25,
  /** Prefer a faster-waking state whose saving is within this share of the best. */
  SHALLOW_PREFERENCE: 0.1,
  /** An unanswered nap card expires and is recomputed. */
  OFFER_EXPIRES_MIN: 5,
  /** An open fill-or-nap decision auto-releases to nap. */
  FILL_DECISION_TIMEOUT_MIN: 10,
  /** USD per kWh (§12). */
  ELECTRICITY_USD_PER_KWH: 0.13,
  /** kg CO2 per kWh. 0.394 = EPA average grid (electricity used). Alternative: CO2_FACTOR_AVOIDED. */
  GRID_KG_CO2_PER_KWH: 0.394,
} as const;

export type AssumptionKey = keyof typeof DEFAULT_ASSUMPTIONS;
export type Assumptions = Record<AssumptionKey, number>;
export const ASSUMPTION_KEYS = Object.keys(DEFAULT_ASSUMPTIONS) as AssumptionKey[];

/** EPA factors (§12). Always label which one is in use. */
export const CO2_FACTOR_USED = 0.394;
export const CO2_FACTOR_AVOIDED = 0.672;

/**
 * Allowed range per assumption. config.set rejects values outside it and
 * resolveAssumptions ignores them, so no edit can plan a wake after ready-by
 * (rule 3, §7.3). /about can reuse these for input min, max and step.
 */
export const ASSUMPTION_BOUNDS: Record<AssumptionKey, { min: number; max: number; step: number }> = {
  PREP_LEAD_MIN: { min: 0, max: 60, step: 1 },
  SAFETY_BUFFER_MIN: { min: 0, max: 30, step: 1 },
  EXTRA_SETUP_CAP_MIN: { min: 0, max: 60, step: 5 },
  MIN_NAP_MIN: { min: 1, max: 120, step: 1 },
  MIN_SAVED_KWH: { min: 0, max: 10, step: 0.05 },
  SHALLOW_PREFERENCE: { min: 0, max: 1, step: 0.01 },
  OFFER_EXPIRES_MIN: { min: 1, max: 60, step: 1 },
  FILL_DECISION_TIMEOUT_MIN: { min: 1, max: 60, step: 1 },
  ELECTRICITY_USD_PER_KWH: { min: 0, max: 2, step: 0.01 },
  GRID_KG_CO2_PER_KWH: { min: 0, max: 2, step: 0.001 },
};

export function isValidAssumption(key: AssumptionKey, value: number): boolean {
  const b = ASSUMPTION_BOUNDS[key];
  return Number.isFinite(value) && value >= b.min && value <= b.max;
}

/** Defaults merged with overrides from state (unknown keys and out-of-range values ignored). */
export function resolveAssumptions(overrides: Record<string, number> = {}): Assumptions {
  const out: Assumptions = { ...DEFAULT_ASSUMPTIONS };
  for (const key of ASSUMPTION_KEYS) {
    const v = overrides[key];
    if (typeof v === 'number' && isValidAssumption(key, v)) out[key] = v;
  }
  return out;
}

// ── Engine constants (not editable) ─────────────────────────────────────────

/** A low-power state with wakeMin above this is "deep" (§7.3 deep-nap limit, on-call and low-confidence rules). */
export const QUICK_WAKE_MAX_MIN = 5;
/** Concern categories that make the previous slot likely to overrun (§7.2 step 7, L3). */
export const OVERRUN_PRONE_CATEGORIES = ['claustrophobia_anxiety', 'pain_positioning', 'mobility_transfer'] as const;
/** Inpatient scanners lose one confidence level between these local hours (§7.2 step 7). */
export const INPATIENT_BUSY_HOURS = { from: '08:00', to: '18:00' } as const;
/** A gap younger than this loses one confidence level (§7.2 step 7). */
export const NEW_GAP_MIN = 15;
/** Backfill start times snap to this grid (§9). */
export const BACKFILL_GRID_MIN = 5;

// ── HeadsUp constants ───────────────────────────────────────────────────────

/** Resolve-by = slot start minus this many minutes (§8.3). */
export const RESOLVE_BY_OFFSET_MIN = { blocker: 120, needs_action: 60, info: 15 } as const;
/** If resolve-by has already passed: now plus this, and mark `late` (§8.3). */
export const LATE_RESOLVE_GRACE_MIN = 15;
/** Patient free text cap (rule 15). */
export const FREE_TEXT_MAX = 600;
/** Choices on the resolve form for extraSetupMin. */
export const EXTRA_SETUP_OPTIONS = [0, 5, 10, 15, 20] as const;

/**
 * Synthetic staff, one per role (no login, §4). The header's role switcher acts as
 * that role's person: "Mine" on the board means `assignee === STAFF_BY_ROLE[role].name`,
 * and assign / reply / resolve record that name. The seed and scenario use these names.
 */
export const STAFF: readonly { name: string; role: Role }[] = [
  { name: 'Dana K.', role: 'nurse' },
  { name: 'Omar F.', role: 'technologist' },
  { name: 'Ruth P.', role: 'radiologist' },
  { name: 'Kim L.', role: 'scheduler' },
];
export const STAFF_BY_ROLE = Object.fromEntries(STAFF.map((s) => [s.role, s])) as Record<Role, { name: string; role: Role }>;

// ── Sim and polling ─────────────────────────────────────────────────────────

export const SIM_SPEEDS = [1, 60, 300] as const;
export const SIM_TICK_MS = 500;
export const POLL_MS = 1000;

// ── Environment ─────────────────────────────────────────────────────────────

/** Inlined at build time, safe on client and server. */
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || 'ScanReady';
/**
 * Demo day and time zone. Fixed literals (not read from env), so the browser,
 * the server, the seed and the tests always agree. The seed's slot IDs and the
 * scenario depend on this date.
 */
export const DEMO_DATE = '2026-12-01';
export const DEMO_TZ = 'America/Chicago';

/**
 * Assumption overrides from env, applied once when the store seeds state.
 * Server only: on the client these variables are undefined.
 */
export function envAssumptionOverrides(): Partial<Assumptions> {
  const out: Partial<Assumptions> = {};
  const price = Number(process.env.ELECTRICITY_USD_PER_KWH);
  const co2 = Number(process.env.GRID_KG_CO2_PER_KWH);
  if (process.env.ELECTRICITY_USD_PER_KWH && Number.isFinite(price)) out.ELECTRICITY_USD_PER_KWH = price;
  if (process.env.GRID_KG_CO2_PER_KWH && Number.isFinite(co2)) out.GRID_KG_CO2_PER_KWH = co2;
  return out;
}

/** Dollar value of a rescued slot. Undefined unless set from a real source (§12). Server only. */
export function slotValueUsd(): number | undefined {
  const v = Number(process.env.SLOT_VALUE_USD);
  return process.env.SLOT_VALUE_USD && Number.isFinite(v) ? v : undefined;
}

export const AI_PROVIDERS = ['mock', 'anthropic', 'bedrock', 'foundry'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** AI settings. Server only. The API key is read in src/ai/provider.ts, never here. */
export function aiConfig(): { provider: AiProvider; modelFast: string; modelSmart: string; timeoutMs: number } {
  const p = process.env.AI_PROVIDER as AiProvider | undefined;
  return {
    provider: p && (AI_PROVIDERS as readonly string[]).includes(p) ? p : 'mock',
    modelFast: process.env.AI_MODEL_FAST || 'claude-haiku-5-5',
    modelSmart: process.env.AI_MODEL_SMART || 'claude-sonnet-5-5',
    timeoutMs: 10_000,
  };
}
