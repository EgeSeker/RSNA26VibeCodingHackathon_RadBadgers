/**
 * The logic behind `npm run bake-ai` (scripts/bake-ai.ts). Kept apart from the entry
 * so Vitest can import it: the entry has side effects and exits the process.
 *
 * Why it replays instead of hand-building inputs: the AI cache is keyed by a hash of
 * the exact TriageInput (src/ai/cache.ts), so a baked entry only helps if its input is
 * byte-for-byte what the running app builds. The safest way to get that is to let the
 * app build it: play each scenario through the real store, clock and runner, and call
 * the server's own `aiTriageInput` with the state and action the post-submit hook
 * (`afterSubmit` in src/server/triage.ts) receives.
 *
 * Why it verifies before writing: the scenario's staff steps find concerns by category
 * (for example `$concern: { patientId: 'pt-elena', category: 'language_interpreter' }`),
 * and a `concern.triaged` result replaces the fallback's concerns. A baked result with a
 * different split would break the scripted day, so the bake replays every scenario with
 * AI_PROVIDER=mock, the demo's path, and refuses to write if a step fails.
 *
 * The day brief and the weekly summary (CLAUDE.md §10) are baked the same way: the replay
 * records the input the server's own hooks build (src/server/day-brief.ts at 6:30 AM,
 * src/server/weekly-summary.ts at 7:05 PM) through `observeAiRequests`. Two more rules:
 * - The summary is baked last. Its input is the whole day's numbers, which change when baked
 *   triage results and the brief's vetoes apply, so it is collected from a replay that already
 *   uses every other baked result (`bakeScripted` runs rounds until a replay finds nothing new).
 * - A baked brief may veto a nap. If that nap is one a scripted step accepts, the verify replay
 *   reports the failed step and nothing is written.
 */
import { renameSync, writeFileSync } from 'node:fs';
import { aiBrief, BriefLlmSchema, guardBrief, type AiBriefResult, type BriefInput } from '@/ai/brief';
import { cacheGet, cacheKey } from '@/ai/cache';
import { aiSummary, guardSummary, SummaryLlmSchema } from '@/ai/summary';
import type { SummaryInput } from '@/ai/summary-template';
import { aiTriage } from '@/ai/triage';
import { TriageResultSchema, type TriageInput, type TriageResult } from '@/lib/actions';
import { localHHmm } from '@/lib/format';
import type { AiSource, ISO, WeeklySummary } from '@/lib/types';
import { observeAiRequests, type AiTextRequest } from '@/server/ai-requests';
import { advance } from '@/server/clock';
import { ensureScenarioRunner, nextScenarioEventTime, scenarioStatus, type ScenarioError } from '@/server/scenario';
import { SCENARIO_NAMES } from '@/server/scenario-files';
import { loadSeed } from '@/server/seed';
import { dispatch, getState, subscribe } from '@/server/store';
import { aiTriageInput } from '@/server/triage';

// For the entry (scripts/bake-ai.ts), so it shares these module instances (one cache).
export { cacheEntries } from '@/ai/cache';
export { aiConfig } from '@/lib/config';
export { localHHmm } from '@/lib/format';
export { SCENARIO_NAMES } from '@/server/scenario-files';

/** One scripted `concern.submit`, with the TriageInput and cache key the app computes for it. */
export interface ScriptedSubmission {
  scenario: string;
  at: ISO;
  label: string;
  submissionId: string;
  input: TriageInput;
  key: string;
  /** The submission's concerns once background triage has landed (before the next event). */
  after: { sources: string[]; categories: string[] };
}

/** One day brief or weekly summary the server asked for during a replay, with the input and cache key it used. */
export interface ScriptedText {
  scenario: string;
  job: AiTextRequest['job'];
  at: ISO;
  input: unknown;
  key: string;
  /** Where the stored text came from once background work landed: 'cache', 'llm', 'fallback', or undefined (none stored). */
  after: { source?: AiSource };
}

export interface ReplayResult { scenario: string; submissions: ScriptedSubmission[]; texts: ScriptedText[]; errors: ScenarioError[] }

/** Far more than any scenario has events; stops a runaway loop. */
const MAX_STEPS = 1000;

/**
 * Let background work land: the post-submit AI triage resolves its cache lookup and
 * dispatches `concern.triaged` a few promise turns later. The server's clock loop
 * (500 ms real) gives it that time before the next event; so does this.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Run `fn` with AI_PROVIDER set to `provider`, then put the old value back. */
export async function withProvider<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  const before = process.env.AI_PROVIDER;
  process.env.AI_PROVIDER = provider;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = before;
  }
}

/**
 * Play one scenario in autoplay through the real store, clock and runner, event to
 * event, and record every scripted `concern.submit` as the post-submit hook sees it.
 * The runner's own post-submit AI triage runs with whatever AI_PROVIDER is set, so
 * callers choose it (see `withProvider`).
 */
export async function replayScenario(scenario: string): Promise<ReplayResult> {
  ensureScenarioRunner();
  const seen = new Set(loadSeed().concerns.flatMap((c) => (c.submissionId ? [c.submissionId] : [])));
  const submissions: ScriptedSubmission[] = [];
  let fresh: ScriptedSubmission[] = [];
  const texts: ScriptedText[] = [];
  const stopObserving = observeAiRequests((r) => {
    texts.push({ scenario, job: r.job, at: r.at, input: r.input, key: r.key, after: {} });
  });

  // Called with the same (state, action) the runner then passes to afterSubmit.
  const unsubscribe = subscribe((state, action) => {
    if (action.type !== 'concern.submit') return;
    for (const c of state.concerns) {
      if (!c.submissionId || seen.has(c.submissionId)) continue;
      seen.add(c.submissionId);
      const input = aiTriageInput(state, c.submissionId, action);
      if (!input) continue;
      const sub: ScriptedSubmission = {
        scenario, at: state.clock.now, label: scenarioStatus().fired.at(-1)?.label ?? 'concern.submit',
        submissionId: c.submissionId, input, key: cacheKey('triage', input), after: { sources: [], categories: [] },
      };
      submissions.push(sub);
      fresh.push(sub);
    }
  });

  try {
    dispatch({ type: 'sim.reset', scenario, mode: 'autoplay' }, 'bake-ai');
    for (let steps = 0; steps < MAX_STEPS; steps++) {
      const next = nextScenarioEventTime();
      if (!next) break;
      const before = getState().clock.now;
      advance(next);
      await settle();
      for (const sub of fresh) {
        const concerns = getState().concerns.filter((c) => c.submissionId === sub.submissionId);
        sub.after = { sources: concerns.map((c) => c.ai.source), categories: concerns.map((c) => c.category) };
      }
      fresh = [];
      for (const t of texts) t.after = { source: storedTextSource(t) };
      if (getState().clock.now === before && nextScenarioEventTime() === next) break;   // no progress
    }
  } finally {
    unsubscribe();
    stopObserving();
  }
  return { scenario, submissions, texts, errors: scenarioStatus().errors };
}

/** The source of the brief or summary stored for this request (same time stamp), if any. */
function storedTextSource(t: ScriptedText): AiSource | undefined {
  const s = getState();
  const stored = t.job === 'brief' ? s.brief : s.weeklySummary;
  return stored && stored.at === t.at ? stored.source : undefined;
}

/** Every scenario's scripted submissions, replayed with AI_PROVIDER=mock so nothing calls out. */
export async function collectScriptedSubmissions(
  scenarios: readonly string[] = SCENARIO_NAMES,
): Promise<{ submissions: ScriptedSubmission[]; texts: ScriptedText[]; errors: (ScenarioError & { scenario: string })[] }> {
  return withProvider('mock', async () => {
    const submissions: ScriptedSubmission[] = [];
    const texts: ScriptedText[] = [];
    const errors: (ScenarioError & { scenario: string })[] = [];
    for (const s of scenarios) {
      const r = await replayScenario(s);
      submissions.push(...r.submissions);
      texts.push(...r.texts);
      errors.push(...r.errors.map((e) => ({ ...e, scenario: s })));
    }
    return { submissions, texts, errors };
  });
}

/** One AI call per distinct input: the same text on the same slot in two scenarios is one key. */
export interface BakeJob { key: string; input: TriageInput; submissions: ScriptedSubmission[] }

export function jobsFrom(submissions: readonly ScriptedSubmission[]): BakeJob[] {
  const byKey = new Map<string, BakeJob>();
  for (const s of submissions) {
    const job = byKey.get(s.key) ?? { key: s.key, input: s.input, submissions: [] };
    job.submissions.push(s);
    byKey.set(s.key, job);
  }
  return [...byKey.values()];
}

/** True when the cache (data/ai-cache.json, preloaded) already holds a valid result for `key`. */
export function isBaked(key: string): boolean {
  return TriageResultSchema.safeParse(cacheGet(key)).success;
}

export type TriageRunner =(input: TriageInput) => Promise<{ result: TriageResult; source: 'llm' | 'cache' } | null>;

export interface BakeOutcome extends BakeJob {
  /** 'cache' = already in data/ai-cache.json (no call made); null = the call failed. */
  outcome: { result: TriageResult; source: 'llm' | 'cache' } | null;
}

/**
 * Run each job through the live triage (`aiTriage`: cache first, then the model, then
 * the guards), one at a time. A success lands in the in-memory cache, from which
 * `cacheEntries()` returns it.
 */
export async function bakeJobs(jobs: readonly BakeJob[], run: TriageRunner = (input) => aiTriage(input)): Promise<BakeOutcome[]> {
  const out: BakeOutcome[] = [];
  for (const job of jobs) out.push({ ...job, outcome: await run(job.input) });
  return out;
}

// ── Day brief and weekly summary ────────────────────────────────────────────

/** One AI call per distinct brief or summary input. */
export interface TextJob { key: string; job: AiTextRequest['job']; at: ISO; input: unknown; texts: ScriptedText[] }

export function textJobsFrom(texts: readonly ScriptedText[]): TextJob[] {
  const byKey = new Map<string, TextJob>();
  for (const t of texts) {
    const job = byKey.get(t.key) ?? { key: t.key, job: t.job, at: t.at, input: t.input, texts: [] };
    job.texts.push(t);
    byKey.set(t.key, job);
  }
  return [...byKey.values()];
}

/** True when the cache holds a result for this brief or summary input that still passes its guards. */
export function isTextBaked(job: Pick<TextJob, 'key' | 'job' | 'input'>): boolean {
  const v = cacheGet(job.key);
  if (job.job === 'brief') {
    const r = BriefLlmSchema.safeParse(v);
    return r.success && guardBrief(r.data, job.input as BriefInput) !== null;
  }
  const r = SummaryLlmSchema.safeParse(v);
  return r.success && guardSummary(r.data, job.input as SummaryInput) !== null;
}

export interface TextResult { source: 'llm' | 'cache'; brief?: AiBriefResult; summary?: WeeklySummary }
export type TextRunner = (job: TextJob) => Promise<TextResult | null>;

/** The app's own calls: cache first, then the model, then the guards (src/ai/brief.ts, src/ai/summary.ts). */
export const defaultTextRunner: TextRunner = async (job) => {
  if (job.job === 'brief') {
    const r = await aiBrief(job.input as BriefInput, job.at);
    return r && { source: r.brief.source === 'llm' ? 'llm' : 'cache', brief: r };
  }
  const s = await aiSummary(job.input as SummaryInput, job.at);
  return s && { source: s.source === 'llm' ? 'llm' : 'cache', summary: s };
};

export interface TextBakeOutcome extends TextJob { outcome: TextResult | null }

export async function bakeTextJobs(jobs: readonly TextJob[], run: TextRunner = defaultTextRunner): Promise<TextBakeOutcome[]> {
  const out: TextBakeOutcome[] = [];
  for (const job of jobs) out.push({ ...job, outcome: await run(job) });
  return out;
}

export interface BakeRound { round: number; triage: BakeOutcome[]; texts: TextBakeOutcome[] }

export interface ScriptedBake {
  rounds: BakeRound[];
  /** The jobs of the last replay: the keys the app will look up. */
  jobs: BakeJob[];
  textJobs: TextJob[];
  /** Calls that returned nothing; non-empty means stop and write nothing. */
  failed: (BakeOutcome | TextBakeOutcome)[];
}

/**
 * Bake every scripted AI input, in rounds. Each round replays the scenarios with
 * AI_PROVIDER=mock and the cache baked so far, then calls the model for what is not baked
 * yet: triage and the day brief first; the weekly summary only once nothing else is missing,
 * because its input (the whole day's numbers) depends on every earlier AI result. Stops when
 * a replay finds nothing new, after a failed call, or after `maxRounds`.
 */
export async function bakeScripted(opts: {
  scenarios?: readonly string[]; triage?: TriageRunner; text?: TextRunner; maxRounds?: number;
  onRound?: (r: BakeRound) => void;
} = {}): Promise<ScriptedBake> {
  const scenarios = opts.scenarios ?? SCENARIO_NAMES;
  const rounds: BakeRound[] = [];
  for (let round = 1; round <= (opts.maxRounds ?? 4); round++) {
    const { submissions, texts } = await collectScriptedSubmissions(scenarios);
    const jobs = jobsFrom(submissions);
    const textJobs = textJobsFrom(texts);
    const triageTodo = jobs.filter((j) => !isBaked(j.key));
    const early = textJobs.filter((j) => j.job !== 'summary' && !isTextBaked(j));
    const late = textJobs.filter((j) => j.job === 'summary' && !isTextBaked(j));
    if (!triageTodo.length && !early.length && !late.length) return { rounds, jobs, textJobs, failed: [] };
    const r: BakeRound = triageTodo.length || early.length
      ? { round, triage: await bakeJobs(triageTodo, opts.triage), texts: await bakeTextJobs(early, opts.text) }
      : { round, triage: [], texts: await bakeTextJobs(late, opts.text) };
    rounds.push(r);
    opts.onRound?.(r);
    const failed = [...r.triage, ...r.texts].filter((o) => !o.outcome);
    if (failed.length) return { rounds, jobs, textJobs, failed };
  }
  const { submissions, texts } = await collectScriptedSubmissions(scenarios);
  const jobs = jobsFrom(submissions);
  const textJobs = textJobsFrom(texts);
  // Still something new after maxRounds: report it as not baked rather than loop on.
  const failed = [
    ...jobs.filter((j) => !isBaked(j.key)).map((j) => ({ ...j, outcome: null })),
    ...textJobs.filter((j) => !isTextBaked(j)).map((j) => ({ ...j, outcome: null })),
  ];
  return { rounds, jobs, textJobs, failed };
}

/**
 * Replay every scenario the way the demo runs it (AI_PROVIDER=mock, so only the cache
 * answers) and list what is wrong: a scripted step that fails, or a scripted submission
 * that does not end up with the baked AI result (`ai.source === 'cache'`). With
 * `{ texts: true }`, also every day brief and weekly summary the server asked for.
 */
export async function verifyBakedDemo(
  scenarios: readonly string[] = SCENARIO_NAMES, opts: { texts?: boolean } = {},
): Promise<string[]> {
  const { submissions, texts, errors } = await collectScriptedSubmissions(scenarios);
  const problems = errors.map((e) => `${e.scenario} ${localHHmm(e.at)} "${e.label}": ${e.error}`);
  for (const s of submissions) {
    const notCached = s.after.sources.filter((src) => src !== 'cache');
    if (!s.after.sources.length || notCached.length) {
      problems.push(`${s.scenario} ${localHHmm(s.at)} "${s.label}": concerns show ${s.after.sources.join(', ') || 'nothing'} instead of the baked AI result`);
    }
  }
  if (opts.texts) {
    for (const t of texts) {
      if (t.after.source !== 'cache') {
        problems.push(`${t.scenario} ${localHHmm(t.at)} ${TEXT_NAME[t.job]}: shows ${t.after.source ?? 'nothing'} instead of the baked AI result`);
      }
    }
  }
  return problems;
}

export const TEXT_NAME: Record<AiTextRequest['job'], string> = { brief: 'day brief', summary: 'weekly summary' };

/** The checks to run before baking. Returns why it cannot run, or undefined. Never echoes the key. */
export function preflight(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (env.AI_PROVIDER !== 'anthropic') {
    return `AI_PROVIDER is ${env.AI_PROVIDER ? `"${env.AI_PROVIDER}"` : 'not set'}. Baking calls the model once, so it needs `
      + 'AI_PROVIDER=anthropic (in .env.local or the shell). Use --dry-run to see the inputs without a key.';
  }
  if (!env.ANTHROPIC_API_KEY?.trim()) {
    return 'ANTHROPIC_API_KEY is not set. Put it in .env.local (git-ignored), or use --dry-run to see the inputs without a key.';
  }
  return undefined;
}

/** The file format src/ai/cache.ts preloads: { "<key>": <result> }, keys sorted so re-bakes diff cleanly. */
export function serializeCache(entries: Record<string, unknown>): string {
  const sorted = Object.fromEntries(Object.keys(entries).sort().map((k) => [k, entries[k]]));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

/** What each kind of key holds, by its `<job>:` prefix (src/ai/cache.ts). */
const CACHED_SHAPES = [
  { prefix: 'brief:', name: 'a day brief', schema: BriefLlmSchema },
  { prefix: 'summary:', name: 'a weekly summary', schema: SummaryLlmSchema },
  { prefix: '', name: 'a TriageResult', schema: TriageResultSchema },
] as const;

/**
 * Check what is about to be written parses back as the app will read it: every baked
 * key present and, after the JSON round trip, a valid TriageResult, day brief or weekly
 * summary (by the key's prefix).
 */
export function checkSerialized(text: string, keys: readonly string[]): string[] {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return keys.flatMap((k) => {
    if (!(k in parsed)) return [`${k} is missing from the file`];
    const shape = CACHED_SHAPES.find((c) => k.startsWith(c.prefix))!;
    const r = shape.schema.safeParse(parsed[k]);
    return r.success ? [] : [`${k} does not parse as ${shape.name}: ${r.error.issues[0]?.message}`];
  });
}

/** Write via a temp file and rename, so a reader never sees half a file. */
export function writeCacheFile(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

/** Console lines for a baked brief (its five lines and any vetoes) or summary (paragraphs and actions). */
export function describeText(r: TextResult): string[] {
  if (r.brief) {
    return [...r.brief.brief.lines, ...r.brief.vetoes.map((v) => `VETO (${v.mode}) ${v.napId}: ${v.reason}`)];
  }
  if (r.summary) {
    const s = r.summary;
    return [`Care. ${s.care}`, `Cost. ${s.cost}`, `Carbon. ${s.carbon}`, ...s.actions.map((a) => `Action: ${a}`),
      ...s.prepSuggestions.map((p) => `Prep tip (${p.category}): ${p.text}`)];
  }
  return [];
}

/** One line per result for the console: language, then category severity → owner. */
export function describeResult(r: TriageResult): string {
  const concerns = r.concerns.map((c) => `${c.category} ${c.severity} → ${c.ownerRole}`).join('; ');
  return `${r.language}${r.emergency ? ' · EMERGENCY' : ''} · ${concerns}`;
}
