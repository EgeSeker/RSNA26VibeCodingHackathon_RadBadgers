/**
 * Actions (CLAUDE.md §6): one zod discriminated union on `type`.
 * Owned by workstream A. Change ADDITIVELY ONLY, and tell the team first.
 *
 * Every state change goes through store.dispatch(action) (rule 10).
 * POST /api/actions validates `ActionEnvelopeSchema`, then dispatches.
 * IDs for new entities are made by the reducers, deterministically, so
 * scenario replays and the AI cache stay stable.
 *
 * ── Concern intake flow (HeadsUp ↔ core hand-off) ─────────────────────────
 * 1. The patient page dispatches `concern.submit` (token, chips, text, language).
 * 2. The concern.submit REDUCER (workstream A) looks up the slot by token and calls
 *    `fallbackTriage(input)` from src/ai/fallback.ts (workstream B; pure, a `TriageFn`).
 *    It creates one Concern per result concern, all sharing one `submissionId`, with
 *    ai.source 'fallback', status 'new' (or 'escalated' + nurse + `emergency` when the
 *    result says emergency), and resolve-by from `resolveByFor` in src/lib/rules.ts.
 *    The patient page shows "Received" at once; the board shows the cards at once.
 * 3. The POST route then calls the AI (src/ai/triage.ts) in the background. On success it
 *    dispatches `concern.triaged` (source 'llm' or 'cache') with the same submissionId.
 *    That reducer replaces only the concerns of that submission that staff have not
 *    touched (status 'new', no assignee); touched ones keep their IDs and staff fields.
 *    On timeout or invalid output nothing more happens: the fallback result stands.
 */
import { z } from 'zod';
import {
  ASSUMPTION_KEYS, EXTRA_SETUP_OPTIONS, FREE_TEXT_MAX, SIM_SPEEDS, isValidAssumption, type AssumptionKey,
} from './config.ts';
import {
  AI_SOURCES, CONCERN_CATEGORIES, CONCERN_SEVERITIES, DECLINE_REASONS, MODALITIES,
  RESOLUTION_OUTCOMES, ROLES, SCENARIO_MODES, type Modality,
} from './types.ts';

// ── Building blocks ─────────────────────────────────────────────────────────

/** Sim time: 'YYYY-MM-DDTHH:mm:ss±HH:MM' only (no 'Z', no milliseconds), so times compare safely. */
export const IsoSchema = z.iso.datetime({ offset: true, precision: 0 }).regex(/[+-]\d{2}:\d{2}$/, 'time must carry a ±HH:MM offset');
const Id = z.string().min(1).max(80);
/** Staff display name or role label, e.g. 'Dana K.' or 'nurse'. */
const Person = z.string().trim().min(1).max(40);
/** Untrusted free text (rule 15): capped, rendered as text only. */
const FreeText = z.string().max(FREE_TEXT_MAX);

export const RoleSchema = z.enum(ROLES);
export const ConcernCategorySchema = z.enum(CONCERN_CATEGORIES);
export const SeveritySchema = z.enum(CONCERN_SEVERITIES);
export const ModalitySchema = z.enum(MODALITIES);
export const ExtraSetupSchema = z.literal(EXTRA_SETUP_OPTIONS);
export const AiSourceSchema = z.enum(AI_SOURCES);

// ── Triage (§10) ────────────────────────────────────────────────────────────
// What the LLM must return, and what the fallback classifier returns.

export const TriageConcernSchema = z.object({
  category: ConcernCategorySchema,
  severity: SeveritySchema,
  ownerRole: RoleSchema,
  summary: z.string().min(1).max(140),               // English
  suggestedActions: z.array(z.string().max(200)).max(4),
  redFlags: z.array(z.string().max(200)),
  extraSetupMinEstimate: ExtraSetupSchema,
});

export const TriageResultSchema = z.object({
  language: z.string().min(2).max(10),
  englishText: z.string().max(FREE_TEXT_MAX * 2),
  emergency: z.boolean(),
  concerns: z.array(TriageConcernSchema).min(1).max(CONCERN_CATEGORIES.length),
  /** Patient's language, ≤ 60 words, says who follows up; no clearance, no advice. */
  patientReply: z.string().min(1).max(600)
    .refine((s) => s.trim().split(/\s+/).length <= 60, 'patientReply must be 60 words or fewer'),
});
export type TriageResult = z.infer<typeof TriageResultSchema>;
export type TriageConcern = z.infer<typeof TriageConcernSchema>;

/** Input to both the fallback and the AI triage. The slot gives the exam context. */
export interface TriageInput {
  text: string;                       // untrusted patient text, ≤ 600 chars; may be empty if chips given
  chips: (typeof CONCERN_CATEGORIES)[number][];
  language: string;                   // UI language the patient chose ('en' | 'es')
  modality: Modality;
  exam: { name: string; contrast: boolean };
}
/** Signature of `fallbackTriage` in src/ai/fallback.ts: pure and deterministic. */
export type TriageFn = (input: TriageInput) => TriageResult;

// ── AI text stored in state (§10) ───────────────────────────────────────────

export const DayBriefSchema = z.object({
  lines: z.array(z.string().min(1).max(200)).min(1).max(5),
  source: AiSourceSchema,
  at: IsoSchema,
});

export const WeeklySummarySchema = z.object({
  care: z.string().max(1200), cost: z.string().max(1200), carbon: z.string().max(1200),
  actions: z.array(z.string().max(200)).max(3),
  prepSuggestions: z.array(z.object({ category: ConcernCategorySchema, text: z.string().max(280) })).max(3),
  source: AiSourceSchema,
  at: IsoSchema,
});

// ── Actions ─────────────────────────────────────────────────────────────────

const act = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), ...shape });

export const ActionSchema = z.discriminatedUnion('type', [
  // HeadsUp — patient
  act('concern.submit', {
    token: z.string().min(4).max(64),
    /** Duplicates are dropped. */
    chips: z.array(ConcernCategorySchema).max(CONCERN_CATEGORIES.length).default([])
      .transform((a) => [...new Set(a)]),
    text: FreeText.default(''),
    language: z.string().min(2).max(10).default('en'),
    /** Optional; the reducer assigns one if missing and returns it. */
    submissionId: Id.optional(),
  }).refine((a) => a.chips.length > 0 || a.text.trim().length > 0, {
    message: 'Pick a topic or write a message', path: ['text'],
  }),
  /** ADDED: the patient opened /p/[token] (sets Patient.linkOpenedAt the first time). */
  act('patient.open', { token: z.string().min(4).max(64) }),
  act('concern.feedback', {
    concernId: Id, helpful: z.boolean(), comment: FreeText.optional(),
  }),

  // HeadsUp — AI triage result (server only; see the flow at the top of this file)
  act('concern.triaged', {
    submissionId: Id,
    result: TriageResultSchema,
    source: z.enum(['llm', 'cache']),
  }),

  // HeadsUp — staff
  act('concern.assign', { concernId: Id, ownerRole: RoleSchema.optional(), assignee: Person.optional() }),
  act('concern.start', { concernId: Id }),
  act('concern.reply', { concernId: Id, text: FreeText.min(1), approvedBy: Person }),
  act('concern.resolve', {
    concernId: Id,
    /** rescheduled / moved_scanner / cancelled free the slot and open a GapDecision (L4) by themselves. */
    outcome: z.enum(RESOLUTION_OUTCOMES),
    note: FreeText.default(''),
    /** Handoff to PowerNap (L2). Board offers 0/5/10/15/20; engine caps at EXTRA_SETUP_CAP_MIN. */
    extraSetupMin: z.number().int().min(0).max(60).default(0),
    by: Person,
  }),
  act('concern.escalate', { concernId: Id, reason: z.string().max(200).optional() }),

  // Schedule
  act('slot.cancel', { slotId: Id, reason: z.enum(['cancelled', 'no_show']).default('cancelled') }),
  act('slot.move', {
    slotId: Id,
    /** Where it went, if known. The original slot becomes `moved` either way. */
    toScannerId: Id.optional(), toStart: IsoSchema.optional(),
  }),
  act('slot.extend', { slotId: Id, minutes: z.number().int().min(1).max(120) }),
  /**
   * The reducer recomputes the §9 start at dispatch time and uses it; a `start` that no
   * longer fits is ignored. (Scenario: card opens 8:20, scheduler acts 8:26 → 10:50 AM.)
   */
  act('slot.backfill', { gapDecisionId: Id, patientId: Id, start: IsoSchema.optional() }),
  act('slot.addon', {
    modality: ModalitySchema,
    examName: z.string().min(1).max(80),
    durationMin: z.number().int().min(5).max(240),
    priority: z.enum(['urgent', 'stat']),
    needs: z.array(z.string().max(20)).max(5).optional(),
    patientId: Id.optional(),
    /** Optional target; otherwise the reducer routes it (§7.3 STAT rule). */
    scannerId: Id.optional(),
  }),
  act('gap.release', { gapDecisionId: Id }),

  // PowerNap
  act('nap.accept', { napId: Id }),
  act('nap.decline', { napId: Id, reason: z.enum(DECLINE_REASONS) }),
  act('nap.wake', { napId: Id }),
  /** Day brief only (server): may veto a nap or make it shallower, never add or deepen one (§10). */
  act('nap.veto', { napId: Id, mode: z.enum(['veto', 'shallower']), reason: z.string().max(200) }),

  // AI text (server only)
  /** ADDED: store the day brief (§10). */
  act('ai.brief', { brief: DayBriefSchema }),
  /** ADDED: store the weekly summary and prep suggestions (§10, L7). */
  act('ai.summary', { summary: WeeklySummarySchema }),

  // Learning loop and settings
  act('prep.adopt', { tip: z.string().trim().min(1).max(280), category: ConcernCategorySchema.optional() }),
  act('config.set', {
    key: z.enum(ASSUMPTION_KEYS as [AssumptionKey, ...AssumptionKey[]]),
    value: z.number().finite(),
  }).refine((a) => isValidAssumption(a.key, a.value), {
    message: 'Value is outside the allowed range for this assumption', path: ['value'],
  }),

  // Simulation
  act('sim.play', {}),
  act('sim.pause', {}),
  act('sim.speed', { speed: z.literal(SIM_SPEEDS) }),
  act('sim.jump', { to: IsoSchema.optional() }),
  act('sim.reset', {
    scenario: z.string().max(80).optional(),
    /** ADDED: autoplay performs staff actions too (video); interactive skips them (§11). */
    mode: z.enum(SCENARIO_MODES).default('autoplay'),
  }),
  /** Internal: advances the clock. Not logged. */
  act('sim.tick', { now: IsoSchema }),
]);

export type Action = z.infer<typeof ActionSchema>;
export type ActionInput = z.input<typeof ActionSchema>;
export type ActionType = Action['type'];
export type ActionOf<T extends ActionType> = Extract<Action, { type: T }>;

/** Extra data a dispatch returns (POST /api/actions → `result`). */
export interface DispatchResult {
  submissionId?: string;
  concernIds?: string[];
  slotId?: string;
  gapDecisionId?: string;
  /** slot.addon: the nap woken for a STAT, so the UI can show the wake ETA. */
  napId?: string;
}

/** Body of POST /api/actions. `actor` is a staff name from STAFF, a role, or 'patient'. */
export const ActionEnvelopeSchema = z.object({
  actor: Person,
  action: ActionSchema,
});
export type ActionEnvelope = z.infer<typeof ActionEnvelopeSchema>;

/** Never accepted from a browser: produced by the server (AI layer, clock). */
export const SERVER_ONLY_ACTION_TYPES = [
  'concern.triaged', 'nap.veto', 'ai.brief', 'ai.summary', 'sim.tick',
] as const satisfies readonly ActionType[];

/** Reachable without staff context: rate-limit these (rule 15). */
export const PUBLIC_ACTION_TYPES = ['concern.submit', 'patient.open', 'concern.feedback'] as const satisfies readonly ActionType[];

/** Not written to the action log. */
export const UNLOGGED_ACTION_TYPES = ['sim.tick'] as const satisfies readonly ActionType[];

/** Every action type, for tests and docs. */
export const ACTION_TYPES = ActionSchema.options.map((o) => o.shape.type.value) as ActionType[];
