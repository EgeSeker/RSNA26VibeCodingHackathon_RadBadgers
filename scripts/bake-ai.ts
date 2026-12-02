/**
 * npm run bake-ai → data/ai-cache.json   (CLAUDE.md §5, §10)
 *
 * Runs the scripted scenarios' AI inputs through the live model once: triage (Elena at
 * 7:40 AM, Marcus at 11:05 AM, and any other scripted concern.submit), the 6:30 AM day
 * brief and the 7:05 PM weekly summary. It writes the results to data/ai-cache.json. The app
 * preloads that file, so with AI_PROVIDER=mock and no network the scripted demo shows the
 * same AI results on every run.
 *
 *   npm run bake-ai               bake. Needs AI_PROVIDER=anthropic and ANTHROPIC_API_KEY,
 *                                 in .env.local or the shell (the shell wins)
 *   npm run bake-ai -- --dry-run  list the scripted inputs, their cache keys and whether
 *                                 they are already baked. No key, no network, writes nothing
 *
 * Steps (logic in scripts/bake-ai-lib.ts):
 * 1. Replay every scenario with AI_PROVIDER=mock and record each scripted input exactly as
 *    the app builds it (TriageInput, brief input, summary input), so the cache keys match.
 * 2. Call the model once per distinct input (src/ai/triage.ts, src/ai/brief.ts,
 *    src/ai/summary.ts: the same prompts, schemas and guards as the app), in rounds: triage
 *    and the brief first, then a fresh replay that uses them, then the weekly summary, whose
 *    input is the whole day's numbers. An input already in data/ai-cache.json is kept and not
 *    called again; delete the file to re-bake from scratch.
 * 3. Replay every scenario again with AI_PROVIDER=mock and only the cache: each scripted
 *    submission, brief and summary must show the baked result, and every scripted step must
 *    still work (staff steps find concerns by category; a brief's veto must not remove a nap
 *    that a scripted step accepts).
 * 4. Only then write the file. Any failure: exit 1 and write nothing.
 *
 * The API key is read by the SDK from the environment. This script never prints it.
 * Runs on Node's own TypeScript support; scripts/ts-paths.ts resolves the `@/` aliases.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerSrcPaths } from './ts-paths.ts';

const USAGE = `Usage:
  npm run bake-ai               bake data/ai-cache.json (needs AI_PROVIDER=anthropic and ANTHROPIC_API_KEY in .env.local)
  npm run bake-ai -- --dry-run  list the scripted inputs and cache keys; no key, no network, writes nothing`;

async function main(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  const unknown = argv.filter((a) => a !== '--dry-run');
  if (unknown.length) {
    console.error(`bake-ai: unknown option ${unknown.join(' ')}\n${USAGE}`);
    return 2;
  }
  const dryRun = argv.includes('--dry-run');

  // src/ai/cache.ts reads data/ai-cache.json relative to the working directory.
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');   // values already in the environment win

  registerSrcPaths();
  const lib = await import('./bake-ai-lib.ts');
  const FILE = join('data', 'ai-cache.json');

  if (!dryRun) {
    const why = lib.preflight();
    if (why) {
      console.error(`bake-ai: ${why}\nNothing was written.`);
      return 1;
    }
  }

  // 1. Collect.
  console.log(`bake-ai: replaying ${lib.SCENARIO_NAMES.join(', ')} to collect the scripted AI inputs`);
  const { submissions, texts, errors } = await lib.collectScriptedSubmissions();
  for (const e of errors) console.warn(`  note: ${e.scenario} ${lib.localHHmm(e.at)} "${e.label}" failed while collecting: ${e.error}`);
  const firstJobs = lib.jobsFrom(submissions);
  const firstTextJobs = lib.textJobsFrom(texts);
  if (!firstJobs.length && !firstTextJobs.length) {
    console.error('bake-ai: the scenarios have no scripted AI input, so there is nothing to bake. Nothing was written.');
    return 1;
  }
  for (const job of firstJobs) {
    const where = job.submissions.map((s) => `${s.scenario} ${lib.localHHmm(s.at)}`).join(', ');
    console.log(`\n  ${job.key}  ${lib.isBaked(job.key) ? 'already baked' : 'not baked yet'}`);
    console.log(`    "${job.submissions[0].label}" (${where})`);
    console.log(`    ${job.input.language} · ${job.input.modality} · ${job.input.exam.name}${job.input.exam.contrast ? ' with contrast' : ''} · chips [${job.input.chips.join(', ')}] · ${JSON.stringify(job.input.text)}`);
  }
  for (const job of firstTextJobs) {
    const where = job.texts.map((t) => `${t.scenario} ${lib.localHHmm(t.at)}`).join(', ');
    console.log(`\n  ${job.key}  ${lib.isTextBaked(job) ? 'already baked' : 'not baked yet'}`);
    console.log(`    ${lib.TEXT_NAME[job.job]} (${where})`);
    if (job.job === 'summary') console.log('    its input is the whole day\'s numbers: after triage and the brief are baked, it is collected again');
  }
  console.log('');
  if (dryRun) {
    const missing = firstJobs.filter((j) => !lib.isBaked(j.key)).length + firstTextJobs.filter((j) => !lib.isTextBaked(j)).length;
    console.log(`bake-ai --dry-run: ${firstJobs.length + firstTextJobs.length} distinct input(s), ${missing} not baked yet. Nothing was called or written.`);
    return 0;
  }

  // 2. Bake, in rounds (the summary last).
  const cfg = lib.aiConfig();
  console.log(`bake-ai: calling ${cfg.modelFast} (triage) and ${cfg.modelSmart} (day brief, weekly summary) for what is not baked yet`);
  const bake = await lib.bakeScripted({
    onRound: (r) => {
      console.log(`\n  round ${r.round}`);
      for (const o of r.triage) {
        const status = !o.outcome ? 'FAILED (the fallback would stand)' : o.outcome.source === 'llm' ? 'baked now' : 'kept from the file';
        console.log(`  ${o.key}  ${status}${o.outcome ? `\n    ${lib.describeResult(o.outcome.result)}\n    reply: ${JSON.stringify(o.outcome.result.patientReply)}` : ''}`);
      }
      for (const o of r.texts) {
        const status = !o.outcome ? 'FAILED (the template would stand)' : o.outcome.source === 'llm' ? 'baked now' : 'kept from the file';
        console.log(`  ${o.key}  ${lib.TEXT_NAME[o.job]} ${status}`);
        if (o.outcome) for (const line of lib.describeText(o.outcome)) console.log(`    ${line}`);
      }
    },
  });
  if (bake.failed.length) {
    console.error(`\nbake-ai: ${bake.failed.length} call(s) failed or are still missing (reason in the [ai:...] lines above). Nothing was written.`);
    return 1;
  }
  const jobs = bake.jobs;
  const textJobs = bake.textJobs;

  // 3. Verify the demo with the cache only.
  console.log('\nbake-ai: replaying the scenarios with AI_PROVIDER=mock and the baked cache');
  const problems = await lib.verifyBakedDemo(undefined, { texts: true });
  if (problems.length) {
    for (const p of problems) console.error(`  ${p}`);
    console.error('\nbake-ai: these results would break the scripted demo (its staff steps find concerns by category and accept '
      + 'scripted naps). Nothing was written. Run again to sample new results, or adjust the scenario.');
    return 1;
  }

  // 4. Write.
  const entries = lib.cacheEntries();
  const text = lib.serializeCache(entries);
  const keys = [...jobs.map((j) => j.key), ...textJobs.map((j) => j.key)];
  const bad = lib.checkSerialized(text, keys);
  if (bad.length) {
    for (const b of bad) console.error(`  ${b}`);
    console.error('\nbake-ai: the file would not read back correctly. Nothing was written.');
    return 1;
  }
  lib.writeCacheFile(FILE, text);
  const baked = new Set(keys);
  const others = Object.keys(entries).filter((k) => !baked.has(k)).length;
  const fresh = bake.rounds.flatMap((r) => [...r.triage, ...r.texts]).filter((o) => o.outcome?.source === 'llm').length;
  console.log(`bake-ai: wrote data/ai-cache.json: ${keys.length} scripted entr${keys.length === 1 ? 'y' : 'ies'} (${fresh} new, ${keys.length - fresh} kept)`
    + `${others ? `, plus ${others} other entr${others === 1 ? 'y' : 'ies'} that were already in the file` : ''}.`);
  console.log('Verified: every scenario plays with AI_PROVIDER=mock and shows the baked triage, day brief and weekly summary. Commit data/ai-cache.json.');
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
// The SDK's keep-alive sockets may hold the process open for a while after the last call.
setTimeout(() => process.exit(), 1000).unref();
