/**
 * Shared data contracts (CLAUDE.md §6). Owned by workstream A.
 *
 * Change ADDITIVELY ONLY, and tell the team first (CLAUDE.md rule 12).
 * All times are sim time, ISO 8601 with offset, e.g. '2026-12-01T14:10:00-06:00'.
 *
 * Literal unions are declared as `as const` arrays so zod schemas (actions.ts)
 * and UI pickers can reuse the exact same values.
 *
 * Additions beyond §6 are marked `ADDED` and listed in docs/DECISIONS.md.
 */

// ── Enumerations ────────────────────────────────────────────────────────────

export const MODALITIES = ['MR', 'CT'] as const;
export type Modality = (typeof MODALITIES)[number];

export const ROLES = ['nurse', 'technologist', 'radiologist', 'scheduler'] as const;
export type Role = (typeof ROLES)[number];

export type ISO = string;

export const POWER_STATES = ['scanning', 'ready', 'entering', 'napping', 'waking'] as const;
export type PowerState = (typeof POWER_STATES)[number];

export const SLOT_KINDS = ['exam', 'qa', 'service'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];

export const SLOT_PRIORITIES = ['routine', 'urgent', 'stat'] as const;
export type SlotPriority = (typeof SLOT_PRIORITIES)[number];

export const SLOT_STATUSES = [
  'scheduled', 'arrived', 'in_progress', 'completed', 'cancelled', 'moved', 'no_show',
] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

/** Slot statuses that make a slot busy for gap finding (§7.2 step 1). */
export const BUSY_SLOT_STATUSES = ['scheduled', 'arrived', 'in_progress'] as const satisfies readonly SlotStatus[];

export const CONCERN_CATEGORIES = [
  'implant_device', 'metal_foreign_body', 'pregnancy_breastfeeding', 'contrast_allergy',
  'kidney_function', 'sedation_medication', 'claustrophobia_anxiety', 'pain_positioning',
  'mobility_transfer', 'language_interpreter', 'prep_instructions', 'logistics', 'other',
] as const;
export type ConcernCategory = (typeof CONCERN_CATEGORIES)[number];

export const CONCERN_SEVERITIES = ['info', 'needs_action', 'blocker'] as const;
export type ConcernSeverity = (typeof CONCERN_SEVERITIES)[number];

/**
 * Concern lifecycle. Board columns (§4): New ← new, triaged · Assigned ← assigned ·
 * In progress ← in_progress · Resolved ← resolved.
 * `triaged` is not set by the Phase 0 flow (fallback triage runs inside concern.submit,
 * so concerns start as `new`); render it as New.
 * `escalated` = overdue (§8.3) or emergency (see Concern.emergency). It renders in
 * Assigned / In progress if `assignee` is set, else in New, and pulses. The patient
 * tracker shows it as "reviewing".
 */
export const CONCERN_STATUSES = [
  'new', 'triaged', 'assigned', 'in_progress', 'resolved', 'escalated',
] as const;
export type ConcernStatus = (typeof CONCERN_STATUSES)[number];

export const AI_SOURCES = ['llm', 'cache', 'fallback'] as const;
export type AiSource = (typeof AI_SOURCES)[number];

export const RESOLUTION_OUTCOMES = [
  'cleared', 'plan_in_place', 'info_given', 'moved_scanner', 'rescheduled', 'exam_changed', 'cancelled',
] as const;
export type ResolutionOutcome = (typeof RESOLUTION_OUTCOMES)[number];

/** Outcomes that free the slot and open a fill-or-nap GapDecision (L4). */
export const SLOT_FREEING_OUTCOMES = ['rescheduled', 'moved_scanner', 'cancelled'] as const satisfies readonly ResolutionOutcome[];

export const NAP_KINDS = ['gap', 'overnight'] as const;
export type NapKind = (typeof NAP_KINDS)[number];

/**
 * Nap lifecycle (§7.2 step 8): planned → offered → accepted → napping → waking → completed.
 * Side exits: declined, expired, woken_early, vetoed.
 * ADDED `planned`: the engine's plan for a future gap, recomputed every tick and drawn on
 *   /day and in the day brief; it becomes `offered` (a card on /tech) when its gap starts.
 * ADDED `vetoed`: removed by the day brief (nap.veto). Counts as neither realized nor missed.
 */
export const NAP_STATUSES = [
  'planned', 'offered', 'accepted', 'napping', 'waking', 'completed', 'declined', 'expired', 'woken_early',
  'vetoed',
] as const;
export type NapStatus = (typeof NAP_STATUSES)[number];

export const CONFIDENCES = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const DECLINE_REASONS = [
  'add_on_expected', 'patient_care', 'qa_or_service', 'not_convenient', 'other',
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

/** Declines that do NOT count as missed opportunity (§7.2 step 9). */
export const EXEMPT_DECLINE_REASONS = ['patient_care', 'add_on_expected', 'qa_or_service'] as const satisfies readonly DeclineReason[];

export const GAP_DECISION_STATUSES = ['open', 'filled', 'released_to_nap'] as const;
export type GapDecisionStatus = (typeof GAP_DECISION_STATUSES)[number];

export const READINESS = ['ready', 'attention', 'blocked', 'overdue', 'no_response'] as const;
/** Derived slot readiness (§8.4), computed in engine/readiness.ts. ADDED as a named type. */
export type Readiness = (typeof READINESS)[number];

// ── Nap reason codes (ADDED) ────────────────────────────────────────────────
// The engine explains every offer and refusal with codes; the UI turns codes
// into sentences with templates (§7.6, §13). The LLM never writes these.

/** Codes in `Nap.reasons`: why this offer looks the way it does ("Why?"). */
export const NAP_REASON_CODES = [
  'deepest_saving',          // picked the state with the largest saving
  'shallow_preferred',       // faster-waking state within SHALLOW_PREFERENCE of the best (T8)
  'deep_infeasible',         // a deeper state does not fit the gap (T3)
  'overnight',               // end-of-day tuck-in
  'conf_overrun_risk',       // previous slot has an open overrun-prone concern (L3)
  'conf_inpatient_hours',    // inpatient scanner between 8 AM and 6 PM
  'conf_new_gap',            // gap opened less than 15 min ago
  'low_conf_quick_wake_only',// low confidence: only wakeMin <= 5 states allowed
  'on_call_quick_wake_only', // on-call scanner: only wakeMin <= 5 states allowed
  'deep_nap_limit_reached',  // maxDeepNapsPerDay reached, quick-wake state chosen
  'readyby_moved_earlier',   // accepted nap: next patient's ready-by moved, wake moved earlier
  'woken_early',             // accepted nap became infeasible; woke now
  'stat_wake',               // woken for a STAT add-on
  'brief_veto',              // day brief vetoed this nap (status `vetoed`)
  'brief_shallower',         // day brief switched it to a faster-waking state
] as const;
/**
 * Also `extra_setup_<min>`, e.g. `extra_setup_10`: ready-by moved earlier by
 * <min> minutes for the next patient's prep plan (L2, T1 → T2).
 */
export type NapReasonCode = (typeof NAP_REASON_CODES)[number] | `extra_setup_${number}`;

/** Codes for "Why not?" when a gap gets no offer (§7.3). */
export const NAP_REFUSAL_CODES = [
  'always_ready',            // T7: alwaysReady scanner (ED CT)
  'no_low_power_states',     // scanner profile has no low-power states
  'fleet_rule',              // another scanner of this modality must stay out of nap
  'patient_arrived',         // a patient for this scanner has arrived: start them early
  'addon_waiting',           // STAT / add-on waiting and no other ready scanner fits
  'gap_decision_open',       // fill-or-nap decision still open: fill beats nap
  'too_short',               // no state reaches MIN_NAP_MIN
  'below_min_saving',        // T4: best saving under MIN_SAVED_KWH
  'deep_nap_limit',          // only deep states fit and the daily deep-nap limit is used up
  'on_call_no_quick_state',  // on-call: no wakeMin <= 5 state fits
  'low_conf_no_quick_state', // low confidence: no wakeMin <= 5 state fits
  'brief_shallower_no_quick_state', // day brief asked for a shallower nap and no wakeMin <= 5 state fits
] as const;
export type NapRefusalCode = (typeof NAP_REFUSAL_CODES)[number];

// ── Entities ────────────────────────────────────────────────────────────────

export interface LowPowerState {
  id: string; label: string; kw: number; enterMin: number; wakeMin: number; wakeKwh?: number;
}

export interface Scanner {
  id: string; name: string; modality: Modality; fieldT?: 1.5 | 3;
  tags: string[];                                   // 'wide-bore' | 'inpatient' | 'cardiac'
  alwaysReady: boolean; onCall: boolean;
  hours: { open: string; close: string };           // 'HH:mm'; close '24:00' = end of day
  readyKw: number; scanKw: number; lowPower: LowPowerState[]; maxDeepNapsPerDay: number;
  power: { state: PowerState; lowPowerId?: string; since: ISO };
}

/** Static part of a scanner, as stored in data/scanner-profiles.json. ADDED. */
export type ScannerProfile = Omit<Scanner, 'power'>;

export interface Patient {
  id: string; displayName: string; language: string; token: string;
  /**
   * ADDED: first time the patient opened their /p/[token] link. Unset = never (readiness
   * `no_response`), EXCEPT that no link is sent for slots on `alwaysReady` scanners (ED) or
   * with priority `stat`: those never show `no_response`; derive readiness from concerns alone.
   */
  linkOpenedAt?: ISO;
}

export interface StandbyEntry {                      // a patient who agreed to come at short notice
  patientId: string; modality: Modality; examName: string; durationMin: number;
  needs?: string[]; noticeMin: number; priority: 'routine' | 'urgent'; waitingSince: ISO;
}

export interface Slot {
  id: string; scannerId: string; kind: SlotKind; patientId?: string;
  exam?: { name: string; contrast: boolean; needs?: string[] };   // needs: '1.5T' | '3T' | 'wide-bore'
  start: ISO; end: ISO; priority: SlotPriority;
  status: SlotStatus;
  backfilledFrom?: string;
}

export interface Concern {
  id: string; slotId: string; patientId: string; createdAt: ISO; source: 'patient' | 'staff';
  /** ADDED: groups the concerns triage split out of one patient message, so an AI result can replace the fallback. */
  submissionId?: string;
  rawText: string; language: string; englishText: string;
  category: ConcernCategory; severity: ConcernSeverity;
  ownerRole: Role; assignee?: string; resolveBy: ISO; late?: boolean;
  status: ConcernStatus;
  /**
   * ADDED: triage flagged a possible emergency (§10). Created `escalated`, owned by the nurse.
   * The patient page shows the emergency message when this is true, never on status alone
   * (`escalated` also means overdue).
   */
  emergency?: boolean;
  /** ADDED: first time it was assigned to a person (for "median time to owner", §12). */
  assignedAt?: ISO;
  ai: {
    summary: string; suggestedActions: string[]; redFlags: string[]; replyDraft: string;
    source: AiSource;
    /** ADDED: triage's estimate (§10). The board may pre-fill the resolve form; staff decide. */
    extraSetupMinEstimate?: number;
  };
  reply?: { text: string; approvedBy: string; at: ISO };
  resolution?: {
    outcome: ResolutionOutcome;
    note: string; extraSetupMin: number; by: string; at: ISO;
  };
  feedback?: { helpful: boolean; comment?: string };
}

export interface Nap {
  /**
   * `nap-<scannerId>-<nextSlotId>`: one nap per gap, stable across recomputes. After an
   * early wake, the rest of the same gap is planned as `<that id>-<HHmm of its readyAt>`.
   */
  id: string; scannerId: string; lowPowerId: string; kind: NapKind;
  gapStart: ISO; nextSlotId?: string; napStart: ISO; wakeStart: ISO;
  /** When wake-up finishes: readyBy − SAFETY_BUFFER_MIN ("ready 1:45 PM" on the card). */
  readyAt: ISO;
  projectedKwh: number; realizedKwh?: number; confidence: Confidence;
  reasons: string[];                                 // NapReasonCode values → UI sentence templates
  status: NapStatus;
  declineReason?: DeclineReason;
  /** ADDED: when it first became `offered`; it expires OFFER_EXPIRES_MIN later if unanswered. */
  offeredAt?: ISO;
  /**
   * ADDED: projectedKwh when the card was first offered. Refreshes shrink projectedKwh as
   * the gap runs out; an `expired` nap counts this value as missed opportunity (§7.2 step 9).
   */
  firstProjectedKwh?: number;
  /** ADDED: when the technologist accepted it. */
  acceptedAt?: ISO;
}

/** What the PowerNap engine returns for the whole fleet at `now`. ADDED (engine output, Phase 2). */
export interface NapPlan {
  naps: Nap[];              // planned and offered naps for current and future gaps
  refusals: NapRefusal[];   // gaps with no nap, and why ("Why not?")
}

/** "Why not?" for a gap the engine will not offer. Engine output, not stored in state. ADDED. */
export interface NapRefusal {
  scannerId: string; gapStart: ISO; gapEnd: ISO; nextSlotId?: string;
  code: NapRefusalCode;
  /** Numbers for the sentence template, e.g. { bestSavedKwh: 0.083 } for T4. */
  detail?: Record<string, number | string>;
}

export interface GapDecision {                       // "fill it or nap it"
  id: string; freedSlotId: string; scannerId: string; start: ISO; end: ISO;   // bounds of the resulting gap
  candidates: {
    patientId: string; examName: string; durationMin: number; earliestArrival: ISO;
    /**
     * ADDED: start per §9 (first 5-min mark that fits) as of the last recompute. Candidates
     * are recomputed every tick while the decision is open, so this moves with the clock.
     */
    proposedStart: ISO;
  }[];
  status: GapDecisionStatus; decidedBy?: string;
  /** ADDED: when the decision opened; it auto-releases after FILL_DECISION_TIMEOUT_MIN. */
  openedAt?: ISO;
}

export interface DaySummary {                        // one per past day, seeded; today's is derived
  date: string; slotsRescued: number; resolvedBeforeArrivalPct: number; medianMinToOwner: number;
  perScanner: { scannerId: string; realizedKwh: number; missedKwh: number }[];
  concernsByCategory: Partial<Record<ConcernCategory, number>>;
  /** ADDED: share of feedback taps that were "helpful", 0–100 (§8.5 trends). */
  feedbackHelpfulPct?: number;
}

export interface LoggedAction { at: ISO; actor: string; action: unknown }

export const SCENARIO_MODES = ['autoplay', 'interactive'] as const;
export type ScenarioMode = (typeof SCENARIO_MODES)[number];

/** ADDED: day brief text (§10), stored by the server-only `ai.brief` action. */
export interface DayBrief { lines: string[]; source: AiSource; at: ISO }

/** ADDED: weekly summary and prep suggestions (§10, L7), stored by the server-only `ai.summary` action. */
export interface WeeklySummary {
  care: string; cost: string; carbon: string; actions: string[];
  prepSuggestions: { category: ConcernCategory; text: string }[];
  source: AiSource; at: ISO;
}

export interface AppState {
  version: number; clock: { now: ISO; speed: number; playing: boolean };
  scanners: Scanner[]; patients: Patient[]; slots: Slot[]; concerns: Concern[];
  naps: Nap[]; gapDecisions: GapDecision[]; standby: StandbyEntry[]; prepTips: string[];
  assumptions: Record<string, number>;               // overrides of config.ts defaults, edited on /about
  history: DaySummary[]; log: LoggedAction[];
  /** ADDED: the scenario the runner is playing, if any. */
  scenario?: {
    name: string; mode: ScenarioMode;
    /** ADDED: the next scripted beat ("Next event" stops there). In interactive mode, staff beats are for the presenter to click. */
    next?: { at: ISO; label: string; staff: boolean };
  };
  /** ADDED: the engine's current "Why not?" list (gaps with no nap), refreshed after every action and tick. */
  refusals?: NapRefusal[];
  /** ADDED: latest AI or template text. Absent until generated. */
  brief?: DayBrief;
  weeklySummary?: WeeklySummary;
}
