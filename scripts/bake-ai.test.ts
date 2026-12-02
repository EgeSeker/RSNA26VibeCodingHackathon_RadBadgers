/**
 * npm run bake-ai (scripts/bake-ai.ts, logic in scripts/bake-ai-lib.ts), with no network
 * and no key:
 * (a) the inputs it collects hash to the cache keys the app itself looks up when the
 *     scripted events are dispatched;
 * (b) a file it writes, preloaded by a fresh app with AI_PROVIDER=mock, makes Elena's
 *     scripted submission show the baked AI result (ai.source 'cache');
 * plus the gate that refuses results that would break the scripted day, the preflight,
 * and the plain-Node entry (the @/ alias hook in scripts/ts-paths.ts).
 * The same for the 6:30 AM day brief and the 7:05 PM weekly summary: their inputs are the ones
 * the server's hooks build, a full bake (in rounds, the summary last) is preloaded by a fresh
 * app, and a brief whose veto removes a scripted nap is refused.
 * The model is replaced by a fake `call` behind the real aiTriage / aiBrief / aiSummary
 * (cache, guards, cacheSet).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TriageInput } from '@/lib/actions';
import { localHHmm } from '@/lib/format';
import { aiBrief, type BriefInput, type BriefLlm } from '@/ai/brief';
import { cacheEntries, cacheKey, resetCacheForTests } from '@/ai/cache';
import { aiSummary, type SummaryLlm } from '@/ai/summary';
import type { SummaryInput } from '@/ai/summary-template';
import { aiTriage, type TriageLlm } from '@/ai/triage';
import { stopClockLoop } from '@/server/clock';
import { resetScenarioRunnerForTests } from '@/server/scenario';
import { resetStoreForTests } from '@/server/store';
import { ELENA_TEXT, MARCUS_TEXT } from '@/server/test-helpers';
import * as lib from './bake-ai-lib';

// What the app does on its own, recorded: the inputs its post-submit hook builds, and the keys its cache is asked for.
const seen = vi.hoisted(() => ({ hookInputs: [] as unknown[], lookups: [] as string[] }));
vi.mock('@/server/triage', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/triage')>();
  return {
    ...real,
    afterSubmit: (...args: Parameters<typeof real.afterSubmit>) => {
      const input = real.afterSubmit(...args);
      if (input) seen.hookInputs.push(input);
      return input;
    },
  };
});
vi.mock('@/ai/cache', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/ai/cache')>();
  return { ...real, cacheGet: (key: string) => { seen.lookups.push(key); return real.cacheGet(key); } };
});

/** A stand-in for the model: the split the scenario expects, or one that drops Elena's interpreter. */
function fakeLlm(input: TriageInput, opts: { dropInterpreter?: boolean } = {}): TriageLlm {
  if (input.text === ELENA_TEXT) {
    return {
      language: 'es', englishText: 'I have had a pacemaker since 2019 and I need an interpreter.', emergency: false,
      concerns: [
        { category: 'implant_device', severity: 'blocker', ownerRole: 'technologist', summary: 'FAKE LLM: pacemaker since 2019',
          suggestedActions: ['Check the device card'], redFlags: ['Pacemaker'], extraSetupMinEstimate: 0 },
        opts.dropInterpreter
          ? { category: 'other', severity: 'needs_action', ownerRole: 'nurse', summary: 'FAKE LLM: asks for help',
            suggestedActions: [], redFlags: [], extraSetupMinEstimate: 0 }
          : { category: 'language_interpreter', severity: 'needs_action', ownerRole: 'scheduler', summary: 'FAKE LLM: needs a Spanish interpreter',
            suggestedActions: ['Book an interpreter'], redFlags: [], extraSetupMinEstimate: 5 },
      ],
      patientReply: 'Gracias por avisarnos. Un técnico revisará su marcapasos y le buscaremos un intérprete.',
    };
  }
  return {
    language: 'en', englishText: input.text, emergency: false,
    concerns: [{ category: 'claustrophobia_anxiety', severity: 'needs_action', ownerRole: 'nurse', summary: 'FAKE LLM: panicked in a previous MRI',
      suggestedActions: ['Nurse to call'], redFlags: [], extraSetupMinEstimate: 10 }],
    patientReply: 'Thank you for telling us. A nurse will call you before your scan.',
  };
}

/** The real aiTriage (cache, guards, cacheSet) with the network call replaced. */
const fakeRunner = (opts: { dropInterpreter?: boolean } = {}): lib.TriageRunner =>
  (input) => aiTriage(input, { live: () => true, call: async (i) => fakeLlm(i, opts) });

/** A stand-in brief: five grounded lines, and optionally a veto of Marcus's lunch nap (accepted by a scripted step at 12:20). */
function fakeBrief(i: BriefInput, opts: { vetoLunch?: boolean } = {}): BriefLlm {
  return {
    lines: [
      `FAKE LLM: PowerNap plans ${i.plannedNapCount} naps today, about ${i.plannedKwhTotal} kWh projected.`,
      `Scanners waking from last night are ready by ${i.wakingFromOvernight[0].readyAt}.`,
      `${i.alwaysReady[0]} stays always ready.`,
      `${i.openConcernCount} patient concerns are open; the first is due by ${i.firstResolveBy}.`,
      // A kept veto must be named in a line (src/ai/brief.ts guardBrief).
      opts.vetoLunch ? 'MR-2 stays ready over lunch today.' : 'Check the card before accepting a nap after a long exam.',
    ],
    vetoes: opts.vetoLunch ? [{ napId: 'nap-MR-2-slot-marcus', mode: 'veto', reason: 'Keep MR-2 ready over lunch.' }] : [],
  };
}

function fakeSummary(i: SummaryInput): SummaryLlm {
  return {
    care: `FAKE LLM: ${i.care.slotsRescued} freed slots were filled in ${i.days} days.`,
    cost: `Finished naps saved ${i.cost.savedKwh} kWh at $${i.cost.usdPerKwh} per kWh.`,
    carbon: `That avoided ${i.carbon.savedKgCo2} kg CO2 at ${i.carbon.kgCo2PerKwh} kg CO2 per kWh.`,
    actions: ['Review declined cards.', 'Adopt the top prep tip.', 'Remind patients to send concerns early.'],
    prepSuggestions: i.topCategories.slice(0, 3).map((t) => ({ category: t.category, text: `Tell us before your visit about ${t.label.toLowerCase()}.` })),
  };
}

/** The real aiBrief / aiSummary (cache, guards, cacheSet) with the network call replaced. */
const fakeTextRunner = (opts: { vetoLunch?: boolean } = {}): lib.TextRunner => async (job) => {
  if (job.job === 'brief') {
    const r = await aiBrief(job.input as BriefInput, job.at, { live: () => true, call: async (i) => fakeBrief(i, opts) });
    return r && { source: r.brief.source === 'llm' ? 'llm' : 'cache', brief: r };
  }
  const s = await aiSummary(job.input as SummaryInput, job.at, { live: () => true, call: async (i) => fakeSummary(i) });
  return s && { source: s.source === 'llm' ? 'llm' : 'cache', summary: s };
};

beforeEach(() => {
  resetStoreForTests();
  resetScenarioRunnerForTests();
  resetCacheForTests();
  seen.hookInputs.length = 0;
  seen.lookups.length = 0;
  vi.stubEnv('AI_PROVIDER', 'mock');
});
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); resetCacheForTests(); });

describe('collecting the scripted inputs', () => {
  it('builds the same inputs as the app, which hash to the keys the app looks up', async () => {
    const { submissions, errors } = await lib.collectScriptedSubmissions();
    expect(errors).toEqual([]);
    expect(submissions.map((s) => `${s.scenario} ${localHHmm(s.at)}`)).toEqual([
      'a-day-at-lakeside 07:40', 'a-day-at-lakeside 11:05', 'no-standby 07:40',
    ]);
    // The runner's post-submit hook built the same inputs, in the same order...
    expect(submissions.map((s) => s.input)).toEqual(seen.hookInputs);
    // ...and the app's background triage asked the cache for exactly these keys.
    expect(seen.lookups.filter((k) => k.startsWith('triage:'))).toEqual(submissions.map((s) => s.key));
    expect(submissions.map((s) => s.key)).toEqual(submissions.map((s) => cacheKey('triage', s.input)));

    expect(submissions[0].input).toEqual({
      text: ELENA_TEXT, chips: [], language: 'es', modality: 'MR', exam: { name: 'MRI lumbar spine', contrast: false },
    });
    expect(submissions[0].label).toMatch(/^Elena M\./);
    // One call per distinct input: Elena's message is the same in both scenarios.
    expect(lib.jobsFrom(submissions).map((j) => j.input.text)).toEqual([ELENA_TEXT, MARCUS_TEXT]);
  }, 60_000);

  it('records the day brief and weekly summary inputs the server builds, with the keys the app looks up', async () => {
    const { texts, errors } = await lib.collectScriptedSubmissions();
    expect(errors).toEqual([]);
    expect(texts.map((t) => `${t.scenario} ${t.job} ${localHHmm(t.at)}`)).toEqual([
      'a-day-at-lakeside brief 06:30', 'a-day-at-lakeside summary 19:05', 'no-standby brief 06:30',
    ]);
    expect(texts.map((t) => t.key)).toEqual(texts.map((t) => cacheKey(t.job, t.input)));
    expect(seen.lookups.filter((k) => !k.startsWith('triage:'))).toEqual(texts.map((t) => t.key));
    // Nothing is baked yet, so the template stands everywhere.
    expect(texts.map((t) => t.after.source)).toEqual(['fallback', undefined, 'fallback']);
    // Both scenarios have the same morning: one brief call for two replays.
    expect(lib.textJobsFrom(texts).map((j) => `${j.job} ${j.texts.length}`)).toEqual(['brief 2', 'summary 1']);
  }, 60_000);
});

describe('the baked file', () => {
  it('is preloaded by a fresh app: with AI_PROVIDER=mock, Elena\'s scripted submission shows the baked result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bake-ai-'));
    try {
      const { submissions } = await lib.collectScriptedSubmissions();
      const jobs = lib.jobsFrom(submissions);
      const outcomes = await lib.bakeJobs(jobs, fakeRunner());
      expect(outcomes.map((o) => o.outcome?.source)).toEqual(['llm', 'llm']);
      expect(await lib.verifyBakedDemo()).toEqual([]);

      const text = lib.serializeCache(cacheEntries());
      expect(lib.checkSerialized(text, jobs.map((j) => j.key))).toEqual([]);
      mkdirSync(join(dir, 'data'));
      lib.writeCacheFile(join(dir, 'data', 'ai-cache.json'), text);
      expect(existsSync(join(dir, 'data', 'ai-cache.json.tmp'))).toBe(false);
      expect(Object.keys(JSON.parse(readFileSync(join(dir, 'data', 'ai-cache.json'), 'utf8')))).toEqual(jobs.map((j) => j.key).sort());

      // A fresh app: new modules and an empty store; src/ai/cache.ts reads <cwd>/data/ai-cache.json.
      // Emptying this process's cache first means a 'cache' result can only come from the file.
      resetCacheForTests();
      resetStoreForTests();
      resetScenarioRunnerForTests();
      vi.doUnmock('@/ai/cache');        // resetModules keeps mocked modules; the real, fresh ones are wanted here
      vi.doUnmock('@/server/triage');
      vi.resetModules();
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
      let app: typeof lib;
      let store: typeof import('@/server/store');
      try {
        app = await import('./bake-ai-lib');
        store = await import('@/server/store');
      } finally {
        cwd.mockRestore();
      }
      const replay = await app.collectScriptedSubmissions(['a-day-at-lakeside']);
      expect(replay.errors).toEqual([]);
      const elena = replay.submissions.find((s) => s.input.text === ELENA_TEXT)!;
      expect(elena.after).toEqual({ sources: ['cache', 'cache'], categories: ['implant_device', 'language_interpreter'] });
      const concerns = store.getState().concerns.filter((c) => c.submissionId === elena.submissionId);
      expect(concerns.map((c) => c.ai.summary)).toEqual(['FAKE LLM: pacemaker since 2019', 'FAKE LLM: needs a Spanish interpreter']);
      expect(replay.submissions.find((s) => s.input.text === MARCUS_TEXT)!.after.sources).toEqual(['cache']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('is refused when a result would break a scripted step (staff steps find concerns by category)', async () => {
    const { submissions } = await lib.collectScriptedSubmissions(['a-day-at-lakeside']);
    await lib.bakeJobs(lib.jobsFrom(submissions), fakeRunner({ dropInterpreter: true }));
    const problems = await lib.verifyBakedDemo(['a-day-at-lakeside']);
    expect(problems.some((p) => p.includes('07:48') && p.includes('no language_interpreter concern for pt-elena'))).toBe(true);
  }, 60_000);

  it('is refused when a scripted submission has no baked result (a failed call)', async () => {
    const { submissions } = await lib.collectScriptedSubmissions(['a-day-at-lakeside']);
    const outcomes = await lib.bakeJobs(lib.jobsFrom(submissions), async () => null);
    expect(outcomes.map((o) => o.outcome)).toEqual([null, null]);
    const problems = await lib.verifyBakedDemo(['a-day-at-lakeside']);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/07:40 "Elena M\..*": concerns show fallback, fallback instead of the baked AI result/);
  }, 60_000);

  it('bakes the day brief and weekly summary too, the summary last, and a fresh app shows them from the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bake-ai-'));
    try {
      const bake = await lib.bakeScripted({ triage: fakeRunner(), text: fakeTextRunner() });
      expect(bake.failed).toEqual([]);
      // Round 1: triage and the brief; round 2: the summary, collected from a replay that already uses them.
      expect(bake.rounds.map((r) => [r.round, r.triage.length, r.texts.map((t) => t.job).join(',')])).toEqual([[1, 2, 'brief'], [2, 0, 'summary']]);
      expect(await lib.verifyBakedDemo(undefined, { texts: true })).toEqual([]);

      const keys = [...bake.jobs.map((j) => j.key), ...bake.textJobs.map((j) => j.key)];
      const text = lib.serializeCache(cacheEntries());
      expect(lib.checkSerialized(text, keys)).toEqual([]);
      expect(Object.keys(JSON.parse(text))).toEqual([...keys].sort());   // no stale entries from earlier rounds
      mkdirSync(join(dir, 'data'));
      lib.writeCacheFile(join(dir, 'data', 'ai-cache.json'), text);

      resetCacheForTests();
      resetStoreForTests();
      resetScenarioRunnerForTests();
      vi.doUnmock('@/ai/cache');
      vi.doUnmock('@/server/triage');
      vi.resetModules();
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
      let app: typeof lib;
      let store: typeof import('@/server/store');
      try {
        app = await import('./bake-ai-lib');
        store = await import('@/server/store');
      } finally {
        cwd.mockRestore();
      }
      const replay = await app.collectScriptedSubmissions(['a-day-at-lakeside']);
      expect(replay.errors).toEqual([]);
      expect(replay.texts.map((t) => `${t.job} ${t.after.source}`)).toEqual(['brief cache', 'summary cache']);
      const s = store.getState();
      expect(s.brief?.lines[0]).toMatch(/^FAKE LLM: /);
      expect(s.weeklySummary).toMatchObject({ source: 'cache', care: expect.stringMatching(/^FAKE LLM: /) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('is refused when a baked brief vetoes a nap that a scripted step accepts', async () => {
    const bake = await lib.bakeScripted({ scenarios: ['a-day-at-lakeside'], triage: fakeRunner(), text: fakeTextRunner({ vetoLunch: true }) });
    expect(bake.failed).toEqual([]);
    const problems = await lib.verifyBakedDemo(['a-day-at-lakeside'], { texts: true });
    expect(problems.some((p) => p.startsWith('a-day-at-lakeside 12:20 "MR-2 lunch nap'))).toBe(true);
  }, 120_000);

  it('checks each kind of entry by its key when writing', () => {
    const text = lib.serializeCache({ 'brief:a': { lines: ['x'], vetoes: [] }, 'summary:b': { care: 'x' } });
    expect(lib.checkSerialized(text, ['brief:a', 'summary:b'])).toEqual([
      expect.stringMatching(/^summary:b does not parse as a weekly summary/),
    ]);
  });

  it('is written with sorted keys, in the { key: result } shape the cache preloads', () => {
    const text = lib.serializeCache({ 'triage:b': { x: 1 }, 'triage:a': { y: 2 } });
    expect(text).toBe('{\n  "triage:a": {\n    "y": 2\n  },\n  "triage:b": {\n    "x": 1\n  }\n}\n');
    expect(lib.checkSerialized(text, ['triage:a', 'triage:c'])).toEqual([
      expect.stringMatching(/^triage:a does not parse as a TriageResult/), 'triage:c is missing from the file',
    ]);
  });
});

describe('preflight', () => {
  it('needs AI_PROVIDER=anthropic and a key, and never echoes the key', () => {
    expect(lib.preflight({})).toMatch(/^AI_PROVIDER is not set/);
    expect(lib.preflight({ AI_PROVIDER: 'mock', ANTHROPIC_API_KEY: 'sk-test-not-a-key' })).toMatch(/^AI_PROVIDER is "mock"/);
    expect(lib.preflight({ AI_PROVIDER: 'mock', ANTHROPIC_API_KEY: 'sk-test-not-a-key' })).not.toContain('sk-test');
    expect(lib.preflight({ AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: '  ' })).toMatch(/^ANTHROPIC_API_KEY is not set/);
    expect(lib.preflight({ AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-test-not-a-key' })).toBeUndefined();
  });
});

describe('the plain-Node entry (node scripts/bake-ai.ts)', () => {
  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  const FILE = join(ROOT, 'data', 'ai-cache.json');
  const run = (args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, AI_PROVIDER: 'mock' };   // the shell wins over .env.local
    delete env.NODE_OPTIONS;
    return spawnSync(process.execPath, ['scripts/bake-ai.ts', ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  };
  const fileNow = () => (existsSync(FILE) ? readFileSync(FILE, 'utf8') : undefined);

  it('--dry-run resolves the @/ aliases under Node and lists the same keys, with no key and no network', async () => {
    const { submissions } = await lib.collectScriptedSubmissions();
    const before = fileNow();
    const r = run(['--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    expect([...new Set(r.stdout.match(/triage:[0-9a-f]{32}/g))].sort()).toEqual([...new Set(submissions.map((s) => s.key))].sort());
    expect(r.stdout).toContain('Nothing was called or written.');
    expect(fileNow()).toBe(before);
  }, 60_000);

  it('exits 1 with a clear message and writes nothing when AI_PROVIDER is not anthropic', () => {
    const before = fileNow();
    const r = run([]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/AI_PROVIDER is "mock"[\s\S]*Nothing was written\./);
    expect(fileNow()).toBe(before);
  }, 60_000);
});
