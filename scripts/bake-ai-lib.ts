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
 */
import { renameSync, writeFileSync } from 'node:fs';
import { cacheGet, cacheKey } from '@/ai/cache';
import { aiTriage } from '@/ai/triage';
import { TriageResultSchema, type TriageInput, type TriageResult } from '@/lib/actions';
import { localHHmm } from '@/lib/format';
import type { ISO } from '@/lib/types';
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

export interface ReplayResult { scenario: string; submissions: ScriptedSubmission[]; errors: ScenarioError[] }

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
      if (getState().clock.now === before && nextScenarioEventTime() === next) break;   // no progress
    }
  } finally {
    unsubscribe();
  }
  return { scenario, submissions, errors: scenarioStatus().errors };
}

/** Every scenario's scripted submissions, replayed with AI_PROVIDER=mock so nothing calls out. */
export async function collectScriptedSubmissions(
  scenarios: readonly string[] = SCENARIO_NAMES,
): Promise<{ submissions: ScriptedSubmission[]; errors: (ScenarioError & { scenario: string })[] }> {
  return withProvider('mock', async () => {
    const submissions: ScriptedSubmission[] = [];
    const errors: (ScenarioError & { scenario: string })[] = [];
    for (const s of scenarios) {
      const r = await replayScenario(s);
      submissions.push(...r.submissions);
      errors.push(...r.errors.map((e) => ({ ...e, scenario: s })));
    }
    return { submissions, errors };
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

/**
 * Replay every scenario the way the demo runs it (AI_PROVIDER=mock, so only the cache
 * answers) and list what is wrong: a scripted step that fails, or a scripted submission
 * that does not end up with the baked AI result (`ai.source === 'cache'`).
 */
export async function verifyBakedDemo(scenarios: readonly string[] = SCENARIO_NAMES): Promise<string[]> {
  const { submissions, errors } = await collectScriptedSubmissions(scenarios);
  const problems = errors.map((e) => `${e.scenario} ${localHHmm(e.at)} "${e.label}": ${e.error}`);
  for (const s of submissions) {
    const notCached = s.after.sources.filter((src) => src !== 'cache');
    if (!s.after.sources.length || notCached.length) {
      problems.push(`${s.scenario} ${localHHmm(s.at)} "${s.label}": concerns show ${s.after.sources.join(', ') || 'nothing'} instead of the baked AI result`);
    }
  }
  return problems;
}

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

/**
 * Check what is about to be written parses back as the app will read it: every baked
 * key present and a valid TriageResult after the JSON round trip.
 */
export function checkSerialized(text: string, keys: readonly string[]): string[] {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return keys.flatMap((k) => {
    if (!(k in parsed)) return [`${k} is missing from the file`];
    const r = TriageResultSchema.safeParse(parsed[k]);
    return r.success ? [] : [`${k} does not parse as a TriageResult: ${r.error.issues[0]?.message}`];
  });
}

/** Write via a temp file and rename, so a reader never sees half a file. */
export function writeCacheFile(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

/** One line per result for the console: language, then category severity → owner. */
export function describeResult(r: TriageResult): string {
  const concerns = r.concerns.map((c) => `${c.category} ${c.severity} → ${c.ownerRole}`).join('; ');
  return `${r.language}${r.emergency ? ' · EMERGENCY' : ''} · ${concerns}`;
}
