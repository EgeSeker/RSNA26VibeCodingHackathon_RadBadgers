/**
 * The AI day brief and weekly summary, wired into the server (src/server/day-brief.ts,
 * src/server/weekly-summary.ts), played through the real store, clock and scenario runner
 * with AI_PROVIDER=mock and no network:
 * - with no cache entries nothing changes from the template-only behaviour;
 * - a cached brief replaces the template at 6:30 and its veto applies; a cached summary is
 *   stored at 7:05 PM and /impact shows it until its numbers go stale;
 * - results that arrive after a sim.reset, or vetoes for naps no longer planned, are dropped.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WeeklySummarySchema } from '@/lib/actions';
import type { AppState, LoggedAction, WeeklySummary } from '@/lib/types';
import { briefCacheKey, type AiBriefResult, type BriefInput, type BriefLlm } from '@/ai/brief';
import { resetCacheForTests } from '@/ai/cache';
import type { SummaryLlm } from '@/ai/summary';
import type { SummaryInput } from '@/ai/summary-template';
import { impactViews } from '@/app/impact/impact-model';
import { observeAiRequests, type AiTextRequest } from './ai-requests';
import { advance, stopClockLoop } from './clock';
import { setBriefAiForTests } from './day-brief';
import { ensureScenarioRunner, nextScenarioEventTime, resetScenarioRunnerForTests, scenarioStatus } from './scenario';
import { dispatch, getState, resetStoreForTests } from './store';
import { at } from './test-helpers';
import { setSummaryAiForTests } from './weekly-summary';

const actionsOf = (s: AppState, type: string): LoggedAction[] => s.log.filter((l) => (l.action as { type: string }).type === type);

/** Let background work land (the AI hooks resolve their cache lookup a few promise turns later). */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

function start(opts: { cache?: Record<string, unknown>; disableAi?: boolean } = {}): AiTextRequest[] {
  resetStoreForTests();
  resetScenarioRunnerForTests();
  resetCacheForTests(opts.cache ?? {});
  ensureScenarioRunner();
  if (opts.disableAi) {
    setBriefAiForTests(async () => null);
    setSummaryAiForTests(async () => null);
  }
  const seen: AiTextRequest[] = [];
  stop = observeAiRequests((r) => seen.push(r));
  dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
  return seen;
}

/** Event to event, letting background work land after each, up to `until` (default: the end of the scenario). */
async function play(until?: string): Promise<AppState> {
  for (let i = 0; i < 200; i++) {
    const next = nextScenarioEventTime();
    const target = until && (!next || next > at(until)) ? at(until) : next;
    if (!target || target <= getState().clock.now) break;
    advance(target);
    await settle();
  }
  return getState();
}

let stop: (() => void) | undefined;
beforeEach(() => { vi.stubEnv('AI_PROVIDER', 'mock'); });
afterEach(() => { stop?.(); stop = undefined; vi.unstubAllEnvs(); vi.restoreAllMocks(); });
afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); resetCacheForTests(); });

/**
 * Lines and a summary built only from numbers and times in the inputs (what a careful model
 * writes). A brief with vetoes names their scanners in its last line, as the guard requires.
 */
function briefFor(i: BriefInput, vetoes: BriefLlm['vetoes'] = []): BriefLlm {
  const vetoed = [...new Set(vetoes.map((v) => i.plannedNaps.find((n) => n.napId === v.napId)?.scannerId ?? v.napId))];
  return {
    lines: [
      `AI: PowerNap plans ${i.plannedNapCount} naps today, about ${i.plannedKwhTotal} kWh projected.`,
      `Scanners waking from last night are ready by ${i.wakingFromOvernight[0].readyAt}.`,
      `${i.alwaysReady[0]} stays always ready.`,
      `${i.openConcernCount} patient concerns are open; the first is due by ${i.firstResolveBy}.`,
      vetoed.length ? `${vetoed.join(' and ')} stays ready over lunch: the exam before may run long.` : 'Check the card before accepting a nap after a long exam.',
    ],
    vetoes,
  };
}
function summaryFor(i: SummaryInput): SummaryLlm {
  return {
    care: `AI: ${i.care.slotsRescued} freed slots were filled in ${i.days} days. PowerNap caused ${i.care.patientDelaysToday} patient delays today.`,
    cost: `Finished naps saved ${i.cost.savedKwh} kWh, about $${i.cost.savedUsd} at $${i.cost.usdPerKwh} per kWh.`,
    carbon: `That avoided ${i.carbon.savedKgCo2} kg CO2 at ${i.carbon.kgCo2PerKwh} kg CO2 per kWh, EPA's factor for electricity used.`,
    actions: ['Review declined cards at the weekly huddle.', 'Adopt the top prep tip.', 'Remind patients to send concerns early.'],
    prepSuggestions: i.topCategories.slice(0, 3).map((t) => ({ category: t.category, text: `Tell us before your visit about ${t.label.toLowerCase()}.` })),
  };
}

describe('with AI_PROVIDER=mock and no cache entries', () => {
  it('changes nothing: the scripted day ends exactly as with the AI calls switched off', async () => {
    start({ disableAi: true });
    const without = await play();
    const seen = start();
    const withAi = await play();

    expect(withAi).toEqual(without);
    expect(scenarioStatus().errors).toEqual([]);
    // The AI path did run: it asked for the 6:30 brief and the 7:05 PM summary...
    expect(seen.map((r) => `${r.job} ${r.at}`)).toEqual([`brief ${at('06:30')}`, `summary ${at('19:05')}`]);
    // ...and with nothing cached it stored nothing: one template brief, no summary, no veto.
    expect(actionsOf(withAi, 'ai.brief').map((l) => (l.action as { brief: { source: string } }).brief.source)).toEqual(['fallback']);
    expect(actionsOf(withAi, 'ai.summary')).toEqual([]);
    expect(actionsOf(withAi, 'nap.veto')).toEqual([]);
    expect(withAi.weeklySummary).toBeUndefined();
    expect(withAi.brief).toMatchObject({ source: 'fallback', at: at('06:30') });
    expect(impactViews(withAi).trends.sourceLabel).toBe('Template');
  }, 60_000);
});

describe('the day brief from the cache', () => {
  it('replaces the template at 6:30, applies its veto, and the scripted day still plays', async () => {
    const first = start();
    await play('06:30');
    const req = first.find((r) => r.job === 'brief')!;
    const input = req.input as BriefInput;
    expect(req.key).toBe(briefCacheKey(input));

    const veto = { napId: 'nap-MR-1-MR-1-1201-1300', mode: 'veto' as const, reason: 'The exam before has an open pain concern and may run long.' };
    start({ cache: { [req.key]: briefFor(input, [veto]) } });
    const s630 = await play('06:30');
    expect(s630.brief).toEqual({ lines: briefFor(input, [veto]).lines, source: 'cache', at: at('06:30') });
    expect(s630.brief!.lines[4]).toMatch(/^MR-1 /);
    const nap = s630.naps.find((n) => n.id === veto.napId)!;
    expect(nap.status).toBe('vetoed');
    expect(nap.reasons).toContain('brief_veto');
    const briefs = actionsOf(s630, 'ai.brief');
    expect(briefs.map((l) => [l.actor, (l.action as { brief: { source: string } }).brief.source])).toEqual([['ai', 'fallback'], ['ai', 'cache']]);
    expect(actionsOf(s630, 'nap.veto')).toEqual([{ at: at('06:30'), actor: 'ai', action: { type: 'nap.veto', ...veto } }]);

    const end = await play();
    expect(scenarioStatus().errors).toEqual([]);
    expect(end.naps.find((n) => n.id === veto.napId)!.status).toBe('vetoed');   // the engine never re-plans it
    expect(actionsOf(end, 'ai.brief')).toHaveLength(2);
  }, 60_000);

  it('drops a result that arrives after a sim.reset, even once a new template with the same time is stored', async () => {
    const pending: ((r: AiBriefResult | null) => void)[] = [];
    start();
    setBriefAiForTests(() => new Promise((r) => { pending.push(r); }));
    await play('06:30');
    const oldTemplate = getState().brief!;
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
    // The new run reaches 6:30 again: its own template is stored, at the very same sim time.
    const s630 = await play('06:30');
    expect(s630.brief).toMatchObject({ source: 'fallback', at: oldTemplate.at });
    expect(pending).toHaveLength(2);
    const nap = 'nap-MR-1-MR-1-1201-1300';
    expect(s630.naps.find((n) => n.id === nap)!.status).toBe('planned');

    // The result started before the reset (with a veto built from the old run's state) arrives now.
    pending[0]({
      brief: { lines: ['late', 'from', 'before', 'the', 'reset'], source: 'llm', at: oldTemplate.at },
      vetoes: [{ napId: nap, mode: 'veto', reason: 'The exam before may run long.' }],
    });
    await settle();
    const s = getState();
    expect(s.brief).toEqual(s630.brief);
    expect(actionsOf(s, 'ai.brief').map((l) => (l.action as { brief: { source: string } }).brief.source)).toEqual(['fallback']);
    expect(actionsOf(s, 'nap.veto')).toEqual([]);
    expect(s.naps.find((n) => n.id === nap)!.status).toBe('planned');
    pending[1](null);
    await settle();
  }, 60_000);

  it('applies a veto only to a nap still planned or offered when the result arrives', async () => {
    start();
    setBriefAiForTests(async (_input, t) => ({
      brief: { lines: ['One plain line.'], source: 'llm', at: t },
      vetoes: [
        { napId: 'nap-MR-1-MR-1-1201-0700', mode: 'veto', reason: 'waking from last night' },   // not planned: skipped
        { napId: 'nap-CT-1-CT-1-1201-1330', mode: 'shallower', reason: 'keep CT-1 quick to wake' },
      ],
    }));
    const s = await play('06:30');
    expect(s.brief).toMatchObject({ lines: ['One plain line.'], source: 'llm' });
    expect(actionsOf(s, 'nap.veto').map((l) => (l.action as { napId: string }).napId)).toEqual(['nap-CT-1-CT-1-1201-1330']);
    expect(s.naps.find((n) => n.id === 'nap-CT-1-CT-1-1201-1330')).toMatchObject({ lowPowerId: 'powersave', status: 'planned' });
    expect(s.naps.find((n) => n.id === 'nap-MR-1-MR-1-1201-0700')!.status).toBe('waking');
  }, 60_000);
});

describe('the weekly summary from the cache', () => {
  it('is stored at 7:05 PM, shown on /impact, and replaced by the template once its numbers change', async () => {
    const first = start();
    await play();
    const req = first.find((r) => r.job === 'summary')!;
    expect(req.at).toBe(at('19:05'));

    start({ cache: { [req.key]: summaryFor(req.input as SummaryInput) } });
    const s1904 = await play('19:04');
    expect(s1904.weeklySummary).toBeUndefined();
    const end = await play();
    expect(end.weeklySummary).toMatchObject({ source: 'cache', at: at('19:05'), care: summaryFor(req.input as SummaryInput).care });
    expect(actionsOf(end, 'ai.summary')).toHaveLength(1);
    expect(impactViews(end).trends).toMatchObject({ sourceLabel: 'AI', summary: { source: 'cache' } });

    // A price edited on /about changes the dollars: the stored AI text no longer matches the screen.
    dispatch({ type: 'config.set', key: 'ELECTRICITY_USD_PER_KWH', value: 0.2 }, 'presenter');
    expect(impactViews(getState()).trends.sourceLabel).toBe('Template');
  }, 60_000);

  it('drops a real AI summary that arrives after a sim.reset, and asks again once per sim day', async () => {
    let resolve!: (r: WeeklySummary | null) => void;
    let calls = 0;
    const seen = start();
    setSummaryAiForTests(() => { calls += 1; return new Promise((r) => { resolve = r; }); });
    await play();
    expect(calls).toBe(1);
    advance(at('19:30'));
    await settle();
    expect(calls).toBe(1);
    const req = seen.find((r) => r.job === 'summary')!;
    const late: WeeklySummary = { ...summaryFor(req.input as SummaryInput), source: 'llm', at: req.at };
    expect(WeeklySummarySchema.safeParse(late).success).toBe(true);   // a result that would be stored
    dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
    resolve(late);
    await settle();
    expect(getState().weeklySummary).toBeUndefined();
    expect(actionsOf(getState(), 'ai.summary')).toEqual([]);
  }, 60_000);
});
