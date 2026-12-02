/**
 * PowerNap card copy (CLAUDE.md §7.6, §13). Every sentence here is a template filled
 * from engine reason codes and state. Nothing is written by an LLM (rule 2 of the card).
 *
 * MRI wording (rule 4): "power-save", "eco", "standby". Never "turn off the MRI".
 * Pure: no clock reads, no React.
 */
import { withCostAndCarbon } from '@/engine/metrics';
import type { Assumptions } from '@/lib/config';
import { fmtKgCo2, fmtKwh, fmtTime, fmtUsd, toMs } from '@/lib/format';
import type {
  AppState, ConcernCategory, Confidence, DeclineReason, ISO, Modality, Nap, NapRefusal, Scanner, Slot,
} from '@/lib/types';

/** 'MRI 2 · 3T' → 'MRI 2'. */
export function shortScannerName(scanner: Pick<Scanner, 'name'>): string {
  return scanner.name.split(' · ')[0];
}

export const MODALITY_LABEL: Record<Modality, string> = { MR: 'MRI', CT: 'CT' };

export function stateLabel(scanner: Scanner, lowPowerId: string): string {
  return scanner.lowPower.find((l) => l.id === lowPowerId)?.label ?? lowPowerId;
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: 'high', medium: 'medium', low: 'low' };

export const DECLINE_LABEL: Record<DeclineReason, string> = {
  add_on_expected: 'Add-on expected',
  patient_care: 'Patient care',
  qa_or_service: 'QA or service',
  not_convenient: 'Not convenient',
  other: 'Other',
};

/** What a resolved concern's prep plan is called on the card and in the heads-up (L2, L6). */
export const PLAN_NAME: Record<ConcernCategory, string> = {
  implant_device: 'device check',
  metal_foreign_body: 'metal screening',
  pregnancy_breastfeeding: 'pregnancy check',
  contrast_allergy: 'contrast plan',
  kidney_function: 'kidney check',
  sedation_medication: 'medication plan',
  claustrophobia_anxiety: 'comfort plan',
  pain_positioning: 'positioning plan',
  mobility_transfer: 'transfer help',
  language_interpreter: 'interpreter',
  prep_instructions: 'prep instructions',
  logistics: 'logistics',
  other: 'prep plan',
};

/** Card header: 'POWER-SAVE WINDOW · MRI 2' or 'OVERNIGHT TUCK-IN · MRI 2'. */
export function napHeader(nap: Nap, scanner: Scanner): string {
  const kind = nap.kind === 'overnight' ? 'OVERNIGHT TUCK-IN' : 'POWER-SAVE WINDOW';
  return `${kind} · ${shortScannerName(scanner).toUpperCase()}`;
}

/** 'Standby now → wake-up starts 1:25 PM → ready 1:45 PM'. "now" only while the card is on offer. */
export function napTimeline(nap: Nap, scanner: Scanner): string {
  const state = stateLabel(scanner, nap.lowPowerId);
  const start = nap.status === 'offered' ? `${state} now` : `${state} from ${fmtTime(nap.napStart)}`;
  return `${start} → wake-up starts ${fmtTime(nap.wakeStart)} → ready ${fmtTime(nap.readyAt)}`;
}

/** Category of the resolved concern with the most extra setup on the next slot (for "comfort plan"). */
export function extraSetupCategory(state: AppState, slotId: string | undefined): ConcernCategory | undefined {
  if (!slotId) return undefined;
  const withSetup = state.concerns
    .filter((c) => c.slotId === slotId && c.status === 'resolved' && (c.resolution?.extraSetupMin ?? 0) > 0)
    .sort((a, b) => (b.resolution?.extraSetupMin ?? 0) - (a.resolution?.extraSetupMin ?? 0));
  return withSetup[0]?.category;
}

export interface ReasonContext {
  scanner: Scanner;
  nap: Nap;
  /** Category behind an `extra_setup_<n>` code, to name the plan. */
  planCategory?: ConcernCategory;
}

/** One reason code → one sentence, or undefined for codes the card does not explain. */
export function reasonSentence(code: string, ctx: ReasonContext): string | undefined {
  const state = stateLabel(ctx.scanner, ctx.nap.lowPowerId);
  const extra = /^extra_setup_(\d+)$/.exec(code);
  if (extra) {
    const plan = PLAN_NAME[ctx.planCategory ?? 'other'];
    return `Ready ${extra[1]} min earlier than usual: ${plan} for the next patient`;
  }
  switch (code) {
    case 'deepest_saving': return `${state} saves the most in this gap and still wakes in time`;
    case 'shallow_preferred': return `${state} wakes faster and saves almost as much as a deeper state`;
    case 'deep_infeasible': return `A deeper state would not wake in time for this gap, so ${state.toLowerCase()} is used`;
    case 'overnight': return 'End-of-day tuck-in: rests until the first patient tomorrow';
    case 'conf_overrun_risk': return 'The patient before may run long (open comfort, pain or transfer concern)';
    case 'conf_inpatient_hours': return 'Inpatient scanner during the day: add-ons are more likely';
    case 'conf_new_gap': return 'This gap opened less than 15 minutes ago';
    case 'low_conf_quick_wake_only': return 'Lower confidence, so only a quick-wake state (5 min or less) is offered';
    case 'on_call_quick_wake_only': return 'On-call scanner: quick-wake states only (5 min or less)';
    case 'deep_nap_limit_reached': return 'Daily limit for deep power-save reached, so a quick-wake state is used';
    case 'readyby_moved_earlier': return "The next patient's ready time moved earlier, so wake-up moved earlier";
    case 'woken_early': return 'Woken early, before the planned wake-up time';
    case 'stat_wake': return 'Woken for a STAT add-on';
    case 'brief_veto': return 'Removed by the day brief';
    case 'brief_shallower': return 'Day brief asked for a faster-waking state';
    default: return undefined;
  }
}

/** Order in which codes compete for the single reason line on the card. */
const HEADLINE_ORDER = [
  'stat_wake', 'woken_early', 'readyby_moved_earlier', 'extra_setup', 'brief_shallower',
  'on_call_quick_wake_only', 'low_conf_quick_wake_only', 'deep_nap_limit_reached', 'overnight',
  'shallow_preferred', 'deep_infeasible', 'deepest_saving',
];

/** The reason code that wins the single reason line. */
export function headlineCode(nap: Pick<Nap, 'reasons'>): string | undefined {
  const rank = (code: string) => {
    const i = HEADLINE_ORDER.indexOf(code.startsWith('extra_setup_') ? 'extra_setup' : code);
    return i < 0 ? Infinity : i;
  };
  return [...nap.reasons].sort((a, b) => rank(a) - rank(b))[0];
}

/** The one reason line under the timeline (§7.6). */
export function headlineReason(ctx: ReasonContext): string | undefined {
  const best = headlineCode(ctx.nap);
  return best === undefined ? undefined : reasonSentence(best, ctx);
}

/** Reasons that only describe the routine state choice. The card keeps them in "Why?". */
const ROUTINE_REASONS = new Set(['deepest_saving', 'shallow_preferred', 'deep_infeasible']);

/** Is the headline reason worth a highlighted strip on the card (something changed the plan)? */
export function isNotableReason(nap: Pick<Nap, 'reasons'>): boolean {
  const code = headlineCode(nap);
  return code !== undefined && !ROUTINE_REASONS.has(code);
}

export interface TimelineStep { label: string; value: string }

/**
 * The timeline as three big steps for the card:
 *   STANDBY now → WAKE-UP STARTS 1:25 PM → READY 1:45 PM
 * Same facts as napTimeline(), laid out for reading at arm's length.
 */
export function timelineSteps(nap: Nap, scanner: Scanner): [TimelineStep, TimelineStep, TimelineStep] {
  const state = stateLabel(scanner, nap.lowPowerId);
  const first = nap.status === 'offered'
    ? { label: state, value: 'now' }
    : { label: `${state} from`, value: fmtTime(nap.napStart) };
  return [first, { label: 'Wake-up starts', value: fmtTime(nap.wakeStart) }, { label: 'Ready', value: fmtTime(nap.readyAt) }];
}

/** Every explainable reason, for the "Why?" panel. */
export function allReasons(ctx: ReasonContext): string[] {
  return ctx.nap.reasons.map((c) => reasonSentence(c, ctx)).filter((s): s is string => !!s);
}

export interface Savings { kwh: number; usd: number; kgCo2: number }

/** kWh → dollars and CO2 with the assumptions in state, from src/engine/metrics.ts (rule 7). */
export function savingsFor(kwh: number, a: Assumptions): Savings {
  return withCostAndCarbon(kwh, a);
}

/** 'Saves about 9.0 kWh · $1.17 · 3.6 kg CO2'. */
export function savingsLine(s: Savings, verb = 'Saves about'): string {
  return `${verb} ${fmtKwh(s.kwh)} · ${fmtUsd(s.usd)} · ${fmtKgCo2(s.kgCo2)}`;
}

export const MAGNET_LINE = 'Magnet is always ON — MR safety zones unchanged';

// ── Naps the day brief removed (nap.veto, §10) ──────────────────────────────

const BUSY: ReadonlySet<Slot['status']> = new Set(['scheduled', 'arrived', 'in_progress']);

export interface StandingVeto { nap: Nap; gapEnd: ISO }

/**
 * Naps on this scanner that the day brief vetoed (status `vetoed`) whose gap still stands: the
 * exam after it is still on the schedule. The engine never re-plans a vetoed gap and records no
 * refusal for it, so these are the gap's "Why not?" on /day and /tech (§13). Once that exam is
 * cancelled or moved, the engine plans the new, longer gap under another id and the old veto
 * no longer explains anything. Soonest first.
 */
export function standingVetoes(state: AppState, scannerId: string): StandingVeto[] {
  return state.naps
    .filter((n) => n.scannerId === scannerId && n.status === 'vetoed')
    .flatMap((nap): StandingVeto[] => {
      const next = nap.nextSlotId ? state.slots.find((s) => s.id === nap.nextSlotId) : undefined;
      if (nap.nextSlotId && (!next || !BUSY.has(next.status))) return [];
      return [{ nap, gapEnd: next?.start ?? nap.readyAt }];
    })
    .sort((a, b) => toMs(a.nap.napStart) - toMs(b.nap.napStart));
}

/** Engine codes that say why a nap was at risk (L3 confidence): the reasons a brief may veto for. */
const VETO_CONTEXT = ['conf_overrun_risk', 'conf_inpatient_hours', 'conf_new_gap'];

/**
 * "Why not?" for a gap whose nap the day brief removed: 'Removed by the day brief', then the
 * engine's own risk sentences for that nap. Reason codes only, like every card line (§7.6, §10:
 * explanations on cards come from engine reason codes); the brief's own words are on the hub,
 * whose guard makes it name the scanner, and the veto's reason is in the action log.
 */
export function vetoSentences(nap: Nap, scanner: Scanner): string[] {
  const ctx = { scanner, nap };
  return ['brief_veto', ...nap.reasons.filter((c) => VETO_CONTEXT.includes(c))]
    .map((c) => reasonSentence(c, ctx))
    .filter((s): s is string => !!s);
}

/** "Why not?" sentence for a gap with no offer (§7.3). */
export function refusalSentence(r: NapRefusal, scanner: Scanner, a: Pick<Assumptions, 'MIN_NAP_MIN' | 'MIN_SAVED_KWH'>): string {
  const mod = MODALITY_LABEL[scanner.modality];
  const name = shortScannerName(scanner);
  switch (r.code) {
    case 'always_ready': return `${name} is always ready for emergencies, so it never power-saves`;
    case 'no_low_power_states': return `${name} has no low-power states in its profile`;
    case 'fleet_rule': return `Fleet rule: at least one ${mod} scanner stays ready during opening hours`;
    case 'patient_arrived': return 'A patient for this scanner has arrived: start them early instead';
    case 'addon_waiting': return `A STAT or add-on is waiting and no other ready ${mod} scanner can take it`;
    case 'gap_decision_open': return 'This time may still be filled from the standby list. Fill beats nap';
    case 'too_short': {
      const best = Number(r.detail?.bestNapMin ?? 0);
      return `Gap too short: at most ${Math.floor(best)} min in a low-power state, under the ${a.MIN_NAP_MIN} min minimum`;
    }
    case 'below_min_saving': {
      const best = Number(r.detail?.bestSavedKwh ?? 0);
      return `Would save only ${fmtKwh(best, 2)}, under the ${fmtKwh(a.MIN_SAVED_KWH, 2)} threshold`;
    }
    case 'deep_nap_limit': return 'Only a deep state fits and the daily limit for deep power-save is used up';
    case 'on_call_no_quick_state': return 'On-call scanner: no quick-wake state (5 min or less) fits this gap';
    case 'low_conf_no_quick_state': return 'Lower confidence: no quick-wake state (5 min or less) fits this gap';
    case 'brief_shallower_no_quick_state': return 'Day brief asked for a faster-waking state and none fits this gap';
  }
}
