/**
 * The LLM day brief (CLAUDE.md §10 "Day brief", §11 6:30 AM). Workstream D. Server only:
 * it imports the provider, so never import it from a client component (the template,
 * src/ai/brief-template.ts, is the client-safe part).
 *
 * The template brief is stored first (src/server/day-brief.ts); this runs after it, in the
 * background, and either returns a result that replaces it or null (the template stands).
 *
 * Fences (rules 3, 4, 5, 7, 11):
 * - The input is a compact JSON of the engine's plan, built by `briefInput` (pure): planned and
 *   offered daytime naps with their times and projected kWh, scanners waking from last night,
 *   always-ready and on-call scanners, and open concerns with resolve-by. No patient names and
 *   no patient free text go in, so there is no untrusted text to inject instructions with.
 * - Exactly five lines, each at most BRIEF_LINE_MAX characters and BRIEF_TEXT_MAX together: the
 *   hub fits 1280×720 in presenter mode with only a few pixels to spare under the template.
 * - Number grounding: every clock time must be one written in the input, and every other number
 *   must exist in the input after the same rounding (src/ai/grounding.ts). Otherwise the whole
 *   result is discarded.
 * - Wording: no "MRI is off", nothing that sounds like a clearance, no hype (src/ai/text-guards.ts).
 *   No "saved" or "savings": every kWh in the input is projected (rule 7).
 * - Vetoes (`nap.veto`): only for a nap listed in the input (status planned or offered), and only
 *   'veto' or 'shallower': never add or deepen a nap. A veto that names any other nap, or names a
 *   nap twice, discards the whole result. A 'shallower' for a nap already in its quickest state
 *   is dropped (it would change nothing). Each kept veto's scanner must be named in one of the
 *   five lines, so the hub says why a window is gone; /day and /tech mark the gap "Removed by the
 *   day brief" from reason codes (§7.6, §13). The server checks again, when the result arrives,
 *   that each nap is still planned or offered.
 * - Results are cached by hash of the input (src/ai/cache.ts); with AI_PROVIDER=mock only the
 *   cache answers, so the demo never needs the network.
 */
import { z } from 'zod';
import { DayBriefSchema } from '@/lib/actions';
import { aiConfig } from '@/lib/config';
import { fmtTime, localDate, toMs } from '@/lib/format';
import type { AppState, ConcernCategory, ConcernSeverity, ConcernStatus, Confidence, DayBrief, ISO, Nap, Role, Slot } from '@/lib/types';
import { cacheGet, cacheKey, cacheSet } from './cache';
import { isGroundedWithTimes } from './grounding';
import { liveAiEnabled, structuredCall } from './provider';
import { CATEGORY_LABEL } from './summary-template';
import { wordingProblem } from './text-guards';

// ── Input (pure) ────────────────────────────────────────────────────────────

/** A daytime nap the brief may comment on, veto or make shallower. Times as the screen shows them. */
export interface BriefNap {
  napId: string;
  scannerId: string;
  status: 'planned' | 'offered';
  /** Low-power state label, e.g. 'standby'. */
  state: string;
  wakeMin: number;
  /** True when the scanner has a quicker-waking state, so 'shallower' would change something. */
  canGoShallower: boolean;
  gapStart: string;
  napStart: string;
  wakeStart: string;
  readyAt: string;
  nextExamAt?: string;
  /** Minutes in the low-power state. */
  restMin: number;
  /** Projected, not saved; 1 decimal like the cards. */
  projectedKwh: number;
  confidence: Confidence;
  /** Plain-words reasons the engine lowered confidence or limited the state (no digits). */
  risks: string[];
  /** Extra setup minutes for the next patient's prep plan (L2), when any. */
  extraSetupMin?: number;
  /** Open concerns on the exam that ends where the gap starts, and on the next exam. */
  openConcernsBefore: string[];
  openConcernsAfter: string[];
}

export interface BriefConcern {
  scannerId: string;
  examAt: string;
  category: string;
  severity: ConcernSeverity;
  ownerRole: Role;
  status: ConcernStatus;
  resolveBy: string;
  overdue: boolean;
}

export interface BriefInput {
  now: string;
  plannedNaps: BriefNap[];
  plannedNapCount: number;
  /** Sum of the planned naps' projectedKwh, 1 decimal. */
  plannedKwhTotal: number;
  wakingFromOvernight: { scannerId: string; state: string; readyAt: string }[];
  alwaysReady: string[];
  onCallQuickWakeOnly: string[];
  openConcerns: BriefConcern[];
  openConcernCount: number;
  blockerCount: number;
  firstResolveBy?: string;
}

const OPEN_CONCERN = new Set<ConcernStatus>(['new', 'triaged', 'assigned', 'in_progress', 'escalated']);
const VETOABLE = new Set<Nap['status']>(['planned', 'offered']);
const RESTING = new Set<Nap['status']>(['napping', 'waking']);
const RISK_TEXT: Record<string, string> = {
  conf_overrun_risk: 'the exam before has an open concern that can make it run long',
  conf_inpatient_hours: 'inpatient scanner during busy daytime hours',
  conf_new_gap: 'the gap opened only minutes ago',
  low_conf_quick_wake_only: 'low confidence, so only a quick-wake state is offered',
  on_call_quick_wake_only: 'on-call scanner, so only a quick-wake state is offered',
  deep_nap_limit_reached: 'daily limit of deep naps reached, so only a quick-wake state is offered',
};
const r1 = (x: number) => Math.round(x * 10) / 10;
const minutes = (a: ISO, b: ISO) => Math.round((toMs(b) - toMs(a)) / 60_000);
const label = (c: ConcernCategory) => CATEGORY_LABEL[c] ?? c;

/**
 * What the brief model sees: the engine's plan for the sim day at `state.clock.now`. Pure and
 * deterministic, so the cache key of the scripted 6:30 AM brief is the same on every run.
 */
export function briefInput(state: AppState): BriefInput {
  const now = state.clock.now;
  const today = localDate(now);
  const nowMs = toMs(now);
  const byId = new Map(state.slots.map((s) => [s.id, s]));
  const openOn = (slotId: string | undefined) => (slotId
    ? state.concerns.filter((c) => c.slotId === slotId && OPEN_CONCERN.has(c.status)).map((c) => label(c.category))
    : []);
  /** The exam on this scanner that ends where the gap starts (the one that can run long). */
  const examBefore = (n: Nap): Slot | undefined => state.slots
    .filter((s) => s.scannerId === n.scannerId && s.kind === 'exam' && toMs(s.end) <= toMs(n.gapStart))
    .sort((a, b) => toMs(b.end) - toMs(a.end))[0];

  const plannedNaps = state.naps
    .filter((n) => n.kind === 'gap' && VETOABLE.has(n.status) && localDate(n.gapStart) === today)
    .sort((a, b) => toMs(a.napStart) - toMs(b.napStart) || a.scannerId.localeCompare(b.scannerId))
    .map((n): BriefNap => {
      const scanner = state.scanners.find((s) => s.id === n.scannerId);
      const lp = scanner?.lowPower.find((l) => l.id === n.lowPowerId);
      const quickest = scanner?.lowPower.reduce((m, l) => Math.min(m, l.wakeMin), Infinity) ?? Infinity;
      const next = n.nextSlotId ? byId.get(n.nextSlotId) : undefined;
      const extra = n.reasons.find((r) => r.startsWith('extra_setup_'));
      const before = examBefore(n);
      return {
        napId: n.id, scannerId: n.scannerId, status: n.status as 'planned' | 'offered',
        state: lp?.label ?? n.lowPowerId, wakeMin: lp?.wakeMin ?? 0,
        canGoShallower: !!lp && quickest < lp.wakeMin,
        gapStart: fmtTime(n.gapStart), napStart: fmtTime(n.napStart), wakeStart: fmtTime(n.wakeStart), readyAt: fmtTime(n.readyAt),
        ...(next ? { nextExamAt: fmtTime(next.start) } : {}),
        restMin: Math.max(0, minutes(n.napStart, n.wakeStart)),
        projectedKwh: r1(n.projectedKwh), confidence: n.confidence,
        risks: n.reasons.flatMap((r) => (RISK_TEXT[r] ? [RISK_TEXT[r]] : [])),
        ...(extra ? { extraSetupMin: Number(extra.slice('extra_setup_'.length)) } : {}),
        openConcernsBefore: openOn(before?.id),
        openConcernsAfter: openOn(n.nextSlotId),
      };
    });

  const wakingFromOvernight = state.naps
    .filter((n) => n.kind === 'overnight' && RESTING.has(n.status) && toMs(n.readyAt) > nowMs)
    .sort((a, b) => toMs(a.readyAt) - toMs(b.readyAt) || a.scannerId.localeCompare(b.scannerId))
    .map((n) => ({
      scannerId: n.scannerId,
      state: state.scanners.find((s) => s.id === n.scannerId)?.lowPower.find((l) => l.id === n.lowPowerId)?.label ?? n.lowPowerId,
      readyAt: fmtTime(n.readyAt),
    }));

  const openConcerns = state.concerns
    .filter((c) => {
      const slot = byId.get(c.slotId);
      return OPEN_CONCERN.has(c.status) && !!slot && localDate(slot.start) === today;
    })
    .sort((a, b) => toMs(a.resolveBy) - toMs(b.resolveBy) || a.id.localeCompare(b.id))
    .map((c): BriefConcern => {
      const slot = byId.get(c.slotId)!;
      return {
        scannerId: slot.scannerId, examAt: fmtTime(slot.start), category: label(c.category),
        severity: c.severity, ownerRole: c.ownerRole, status: c.status,
        resolveBy: fmtTime(c.resolveBy), overdue: toMs(c.resolveBy) < nowMs,
      };
    });

  return {
    now: fmtTime(now),
    plannedNaps,
    plannedNapCount: plannedNaps.length,
    plannedKwhTotal: r1(state.naps
      .filter((n) => plannedNaps.some((p) => p.napId === n.id))
      .reduce((s, n) => s + n.projectedKwh, 0)),
    wakingFromOvernight,
    alwaysReady: state.scanners.filter((s) => s.alwaysReady).map((s) => s.id),
    onCallQuickWakeOnly: state.scanners.filter((s) => s.onCall).map((s) => s.id),
    openConcerns,
    openConcernCount: openConcerns.length,
    blockerCount: openConcerns.filter((c) => c.severity === 'blocker').length,
    ...(openConcerns[0] ? { firstResolveBy: openConcerns[0].resolveBy } : {}),
  };
}

// ── Model output and guards (pure) ──────────────────────────────────────────

export const BRIEF_LINES = 5;
/**
 * Length caps, measured in a browser at 1280×720 (normal and ?present=1) with lines at the caps.
 * The scripted 6:30 AM template is 418 characters in five lines; its longest line is 125.
 */
export const BRIEF_LINE_MAX = 130;
export const BRIEF_TEXT_MAX = 440;

/** What the model returns. Lengths are checked after (structured outputs do not enforce them). */
export const BriefLlmSchema = z.object({
  lines: z.array(z.string()).describe('Exactly five plain lines for staff, one short sentence of at most 12 words each'),
  vetoes: z.array(z.object({
    napId: z.string().describe('napId of a nap in plannedNaps'),
    mode: z.enum(['veto', 'shallower']).describe("'veto' removes the nap; 'shallower' keeps it in a quicker-waking state"),
    reason: z.string().describe('Short reason a technologist would understand'),
  })).describe('Usually empty. Only for a nap with a specific risk in the input'),
});
export type BriefLlm = z.infer<typeof BriefLlmSchema>;

export const BriefVetoSchema = z.object({
  napId: z.string().min(1).max(80),
  mode: z.enum(['veto', 'shallower']),
  reason: z.string().min(1).max(200),
});
export type BriefVeto = z.infer<typeof BriefVetoSchema>;

/** A guarded brief: what is cached, and what the server applies. */
export const GuardedBriefSchema = z.object({
  lines: z.array(z.string().min(1).max(BRIEF_LINE_MAX)).length(BRIEF_LINES),
  vetoes: z.array(BriefVetoSchema),
});
export type GuardedBrief = z.infer<typeof GuardedBriefSchema>;

/**
 * Apply the fences to a model result (or a cached one). Pure. Returns the result to store,
 * or null when the whole result must be discarded (the template stands).
 */
export function guardBrief(raw: BriefLlm, input: BriefInput): GuardedBrief | null {
  const lines = raw.lines.map((l) => l.replace(/\s+/g, ' ').trim());
  if (lines.length !== BRIEF_LINES || lines.some((l) => !l || l.length > BRIEF_LINE_MAX)) return null;
  if (lines.reduce((n, l) => n + l.length, 0) > BRIEF_TEXT_MAX) return null;

  const naps = new Map(input.plannedNaps.map((n) => [n.napId, n]));
  const seen = new Set<string>();
  const vetoes: BriefVeto[] = [];
  for (const v of raw.vetoes) {
    const nap = naps.get(v.napId);
    if (!nap || seen.has(v.napId)) return null;          // unknown, not planned/offered, or named twice
    seen.add(v.napId);
    const reason = v.reason.replace(/\s+/g, ' ').trim();
    if (!reason || reason.length > 200) return null;
    if (v.mode === 'shallower' && !nap.canGoShallower) continue;   // would change nothing
    vetoes.push({ napId: v.napId, mode: v.mode, reason });
  }

  // Staff see a removed or shallower nap on /day and /tech as "Removed by the day brief" (from
  // reason codes); the brief itself must say which scanner, so the hub carries the why.
  if (vetoes.some((v) => !lines.some((l) => namesScanner(l, naps.get(v.napId)!.scannerId)))) return null;

  const texts = [...lines, ...vetoes.map((v) => v.reason)];
  if (texts.some((t) => REALIZED.test(t))) return null;   // rule 7: every kWh in the input is projected
  if (!isGroundedWithTimes(texts, input) || wordingProblem(texts)) return null;
  const parsed = GuardedBriefSchema.safeParse({ lines, vetoes });
  return parsed.success ? parsed.data : null;
}

/** Words that claim energy was already saved. Nothing in the brief's input is realized ("saves about" is fine). */
const REALIZED = /\b(?:saved|savings)\b/i;

/** Does `line` name the scanner `id` ("MR-1", not "MR-10")? */
function namesScanner(line: string, id: string): boolean {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9-])${esc}(?![A-Za-z0-9])`, 'i').test(line);
}

export const BRIEF_SYSTEM = `You write the 6:30 AM day brief for the staff of an imaging department (MRI and CT). The input is JSON from the scheduling engine: the naps (power-save windows) it plans in today's gaps between exams, scanners still waking from last night's rest, scanners that never nap, and patient concerns still open on today's exams.

Write exactly five lines for a busy technologist. Keep them short: they must fit one screen. Each line is one plain sentence at about a 6th-grade reading level, at most 12 words. Calm and factual: no hype words, no exclamation marks. A good order: today's planned naps and their total projected kWh; scanners waking from last night and when they are ready; scanners that always stay ready; open patient concerns and the first resolve-by time; the one thing to watch today.

Numbers and times: copy every number and clock time exactly as the input writes it (for example "12:22 PM" or "10.5 kWh"). Never calculate, add, round or estimate a number, never write a time or date that is not in the input, and write a count as digits only when that count is in the input. Name scanners by their id (MR-2, CT-ED), never by field strength. Projected kWh is a plan, not a saving: say "planned" or "projected", never "saved" or "savings".

MRI wording: the magnet is always on. Say "power-save", "eco" or "standby". Never say an MRI is off, turned off, shut down or powered down.

Patients come first. You may remove a planned nap (mode "veto") or ask for a quicker-waking state (mode "shallower", only when canGoShallower is true) when the input shows a specific risk for that nap: its confidence is not high, or an open concern on the exam before or after it could make that exam run long or start early. Never add a nap, never make one deeper and never change its times. Most days need no veto: return an empty list unless there is a clear reason. Each veto names a napId from plannedNaps and gives a short reason a technologist would understand. When you veto a nap or make it shallower, one of your five lines must say so and name that nap's scanner id, for example "MR-1 stays ready over lunch: the exam before may run long."`;

/** The user turn: the engine's plan as JSON. Nothing in it is patient free text. */
export function briefUserMessage(input: BriefInput): string {
  return `Engine plan for today:\n${JSON.stringify(input, null, 1)}`;
}

// ── The call ────────────────────────────────────────────────────────────────

export interface AiBriefResult { brief: DayBrief; vetoes: BriefVeto[] }

export interface AiBriefDeps {
  live: () => boolean;
  call: (input: BriefInput) => Promise<BriefLlm | null>;
}

const defaultDeps: AiBriefDeps = {
  live: liveAiEnabled,
  call: (input) => structuredCall({
    job: 'brief', model: aiConfig().modelSmart, system: BRIEF_SYSTEM, user: briefUserMessage(input),
    schema: BriefLlmSchema, effort: 'low', maxTokens: 4000,
  }),
};

/** The cache key the app and the bake use for a brief input. */
export const briefCacheKey = (input: BriefInput) => cacheKey('brief', input);

function result(g: GuardedBrief, source: 'llm' | 'cache', at: ISO): AiBriefResult | null {
  const brief = DayBriefSchema.safeParse({ lines: g.lines, source, at });
  return brief.success ? { brief: brief.data, vetoes: g.vetoes } : null;
}

/**
 * Cache first, then the model (when live). Never throws; null means "keep the template".
 * `at` stamps the brief: the sim time the input was taken (the template's time).
 */
export async function aiBrief(input: BriefInput, at: ISO, deps: AiBriefDeps = defaultDeps): Promise<AiBriefResult | null> {
  try {
    const key = briefCacheKey(input);
    const cached = BriefLlmSchema.safeParse(cacheGet(key));
    if (cached.success) {
      const g = guardBrief(cached.data, input);   // re-checked: the file can be edited by hand
      if (g) return result(g, 'cache', at);
    }
    if (!deps.live()) return null;
    const raw = await deps.call(input);
    const g = raw && guardBrief(raw, input);
    if (!g) {
      if (raw) console.warn('[ai:brief] model result failed the guards (lines, grounding, wording or vetoes); the template stands');
      return null;
    }
    cacheSet(key, g);
    return result(g, 'llm', at);
  } catch (err) {
    console.warn('[ai:brief] failed; the template stands', err instanceof Error ? err.message : err);
    return null;
  }
}
