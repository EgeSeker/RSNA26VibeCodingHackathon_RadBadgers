/**
 * The LLM day brief (src/ai/brief.ts): its input, its fences and the cache-first call, with a
 * fake model (no network). The scripted 6:30 AM state comes from the real store and runner.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DayBriefSchema } from '@/lib/actions';
import type { AppState } from '@/lib/types';
import { advance, stopClockLoop } from '@/server/clock';
import { ensureScenarioRunner, resetScenarioRunnerForTests } from '@/server/scenario';
import { dispatch, getState, resetStoreForTests } from '@/server/store';
import { at } from '@/server/test-helpers';
import {
  aiBrief, BRIEF_LINE_MAX, BRIEF_TEXT_MAX, briefCacheKey, briefInput, guardBrief, type BriefInput, type BriefLlm,
} from './brief';
import { templateBrief } from './brief-template';
import { cacheEntries, cacheGet, resetCacheForTests } from './cache';
import { ungroundedTimesAndNumbers } from './grounding';

/** The scripted day at 6:30 AM, through the real store and runner (the template brief is stored). */
function scripted630(): AppState {
  resetStoreForTests();
  resetScenarioRunnerForTests();
  ensureScenarioRunner();
  dispatch({ type: 'sim.reset', scenario: 'a-day-at-lakeside', mode: 'autoplay' }, 'presenter');
  advance(at('06:30'));
  return getState();
}

let S630: AppState;
let INPUT: BriefInput;
beforeAll(() => {
  vi.stubEnv('AI_PROVIDER', 'mock');
  S630 = scripted630();
  INPUT = briefInput(S630);
});
afterAll(() => { stopClockLoop(); resetScenarioRunnerForTests(); resetCacheForTests(); vi.unstubAllEnvs(); });
beforeEach(() => { resetCacheForTests(); });
afterEach(() => { vi.restoreAllMocks(); });

/** Five lines a careful model could write from the input: every number and time copied. */
function goodLines(i: BriefInput): string[] {
  const marcus = i.plannedNaps.find((n) => n.napId === 'nap-MR-2-slot-marcus')!;
  return [
    `PowerNap plans ${i.plannedNapCount} naps today, about ${i.plannedKwhTotal} kWh projected if every card is taken.`,
    `MR-2 rests in standby from ${marcus.napStart}; wake-up starts ${marcus.wakeStart} and it is ready ${marcus.readyAt}.`,
    `All scanners waking from last night are ready by ${i.wakingFromOvernight[0].readyAt}.`,
    `${i.alwaysReady[0]} stays always ready, and MR-3 is on call, so it only uses eco.`,
    `${i.openConcernCount} patient concerns are open; the first is due by ${i.firstResolveBy}.`,
  ];
}
const good = (i: BriefInput, vetoes: BriefLlm['vetoes'] = []): BriefLlm => ({ lines: goodLines(i), vetoes });
/** goodLines with a line that names MR-1, the scanner whose 12:01 PM nap the veto tests remove. */
function vetoLines(i: BriefInput): string[] {
  const l = goodLines(i);
  l[2] = 'MR-1 stays ready over lunch: the exam before may run long.';
  return l;
}
const MR1_VETO = { napId: 'nap-MR-1-MR-1-1201-1300', mode: 'veto' as const, reason: 'The exam before may run long.' };

describe('briefInput (pure)', () => {
  it('holds the engine plan at 6:30 AM: planned daytime naps, scanners waking, CT-ED, MR-3 on call, open concerns', () => {
    expect(INPUT.now).toBe('6:30 AM');
    expect(INPUT.plannedNaps.map((n) => n.napId)).toEqual(['nap-MR-1-MR-1-1201-1300', 'nap-CT-1-CT-1-1201-1330', 'nap-MR-2-slot-marcus']);
    // T1 as the 6:30 plan: standby 12:22 PM, wake 1:35 PM, ready 1:55 PM, 73 min, 10.5 kWh (1 decimal, like the card).
    expect(INPUT.plannedNaps[2]).toMatchObject({
      scannerId: 'MR-2', status: 'planned', state: 'Standby', wakeMin: 20, canGoShallower: true,
      napStart: '12:22 PM', wakeStart: '1:35 PM', readyAt: '1:55 PM', nextExamAt: '2:10 PM', restMin: 73, projectedKwh: 10.5, confidence: 'high',
    });
    // L3: the MR-1 nap has an open pain concern on the exam before it, and is already in its quickest state.
    expect(INPUT.plannedNaps[0]).toMatchObject({
      confidence: 'medium', canGoShallower: false, openConcernsBefore: ['Pain or positioning'],
      risks: ['the exam before has an open concern that can make it run long'],
    });
    expect(INPUT.plannedKwhTotal).toBe(14.5);
    expect(INPUT.wakingFromOvernight.map((w) => `${w.scannerId} ${w.readyAt}`)).toContain('MR-1 6:45 AM');
    expect(INPUT.alwaysReady).toEqual(['CT-ED']);
    expect(INPUT.onCallQuickWakeOnly).toEqual(['MR-3']);
    expect(INPUT).toMatchObject({ openConcernCount: 3, blockerCount: 0, firstResolveBy: '7:45 AM' });
  });

  it('carries no patient names and no patient free text', () => {
    const json = JSON.stringify(INPUT);
    for (const p of S630.patients) expect(json).not.toContain(p.displayName);
    for (const c of S630.concerns) if (c.rawText) expect(json).not.toContain(c.rawText);
  });

  it('is deterministic, so the scripted 6:30 brief always has the same cache key', () => {
    expect(briefCacheKey(briefInput(scripted630()))).toBe(briefCacheKey(INPUT));
  });

  it('grounds the template brief: every time and number the template writes is in the input', () => {
    for (const line of templateBrief(S630).lines) expect(ungroundedTimesAndNumbers(line, INPUT), line).toEqual([]);
  });
});

describe('guardBrief (the fences)', () => {
  it('keeps five grounded plain lines', () => {
    expect(guardBrief(good(INPUT), INPUT)).toEqual({ lines: goodLines(INPUT), vetoes: [] });
  });

  it('needs exactly five short lines that fit the hub (per line and together)', () => {
    expect(guardBrief({ lines: goodLines(INPUT).slice(0, 4), vetoes: [] }, INPUT)).toBeNull();
    expect(guardBrief({ lines: [...goodLines(INPUT), 'One more line.'], vetoes: [] }, INPUT)).toBeNull();
    expect(guardBrief({ lines: [...goodLines(INPUT).slice(0, 4), 'x'.repeat(BRIEF_LINE_MAX + 1)], vetoes: [] }, INPUT)).toBeNull();
    expect(guardBrief({ lines: [...goodLines(INPUT).slice(0, 4), '   '], vetoes: [] }, INPUT)).toBeNull();
    const long = (n: number) => `${'Plain words here. '.repeat(10)}`.slice(0, n);
    const per = Math.ceil(BRIEF_TEXT_MAX / 5) + 1;   // each line under the per-line cap, all five over the total
    expect(per).toBeLessThanOrEqual(BRIEF_LINE_MAX);
    expect(guardBrief({ lines: [1, 2, 3, 4, 5].map(() => long(per)), vetoes: [] }, INPUT)).toBeNull();
    expect(guardBrief({ lines: [1, 2, 3, 4, 5].map(() => long(per - 2)), vetoes: [] }, INPUT)).not.toBeNull();
    // The scripted template itself fits the same caps.
    const t = templateBrief(S630).lines;
    expect(Math.max(...t.map((l) => l.length))).toBeLessThanOrEqual(BRIEF_LINE_MAX);
    expect(t.join('').length).toBeLessThanOrEqual(BRIEF_TEXT_MAX);
  });

  it('discards the whole brief for a number or a time that is not in the input', () => {
    const swap = (i: number, line: string) => { const l = goodLines(INPUT); l[i] = line; return { lines: l, vetoes: [] }; };
    expect(guardBrief(swap(0, 'PowerNap plans 3 naps today, about 25 kWh projected.'), INPUT)).toBeNull();      // 25 is made up
    expect(guardBrief(swap(1, 'MR-2 rests in standby from 12:25 PM.'), INPUT)).toBeNull();                       // not a time in the input
    expect(guardBrief(swap(1, 'MR-2 rests in standby from 12:22 AM.'), INPUT)).toBeNull();                       // AM is not PM
    expect(guardBrief(swap(1, 'MR-2 rests in standby from 12:22 until 1:55.'), INPUT)).not.toBeNull();           // h:mm copied
  });

  it('discards a brief that says an MRI is off, sounds like a clearance, or hypes', () => {
    const swap = (line: string) => { const l = goodLines(INPUT); l[3] = line; return { lines: l, vetoes: [] }; };
    expect(guardBrief(swap('Turn MR-2 off over lunch.'), INPUT)).toBeNull();
    expect(guardBrief(swap('The MRI is off until the afternoon.'), INPUT)).toBeNull();
    expect(guardBrief(swap('The patient with the pacemaker is safe for the scan.'), INPUT)).toBeNull();
    expect(guardBrief(swap('A huge day for savings!'), INPUT)).toBeNull();
    expect(guardBrief(swap('CT-1 goes to shutdown over lunch.'), INPUT)).not.toBeNull();   // a CT state name
  });

  it('discards "saved" or "savings": every kWh in the input is projected (rule 7)', () => {
    const swap = (line: string) => { const l = goodLines(INPUT); l[0] = line; return { lines: l, vetoes: [] }; };
    expect(guardBrief(swap(`PowerNap saved ${INPUT.plannedKwhTotal} kWh today.`), INPUT)).toBeNull();
    expect(guardBrief(swap(`Planned savings today: ${INPUT.plannedKwhTotal} kWh.`), INPUT)).toBeNull();
    expect(guardBrief({ lines: vetoLines(INPUT), vetoes: [MR1_VETO] }, INPUT)).not.toBeNull();
    expect(guardBrief({ lines: vetoLines(INPUT), vetoes: [{ ...MR1_VETO, reason: 'Little would be saved.' }] }, INPUT)).toBeNull();
    expect(guardBrief(swap(`PowerNap plans naps that save about ${INPUT.plannedKwhTotal} kWh, projected.`), INPUT)).not.toBeNull();
    expect(guardBrief(swap('MR-2 power-saving over lunch is planned.'), INPUT)).not.toBeNull();
  });

  it('discards a 24-hour time and an MRI "off" said through a pronoun', () => {
    const swap = (i: number, line: string) => { const l = goodLines(INPUT); l[i] = line; return { lines: l, vetoes: [] }; };
    expect(guardBrief(swap(1, 'MR-2 is ready at 13:55.'), INPUT)).toBeNull();
    expect(guardBrief(swap(4, 'MR-2 rests over lunch. It is off until the afternoon scan.'), INPUT)).toBeNull();
    const l = goodLines(INPUT); l[3] = 'MR-2 rests over lunch.'; l[4] = 'It is off until the afternoon scan.';
    expect(guardBrief({ lines: l, vetoes: [] }, INPUT)).toBeNull();
  });

  it('keeps a veto or a shallower nap for a listed nap, with its reason grounded too', () => {
    const r = guardBrief({ lines: vetoLines(INPUT), vetoes: [
      { napId: 'nap-MR-1-MR-1-1201-1300', mode: 'veto', reason: 'The exam before has an open pain concern and may run long.' },
      { napId: 'nap-MR-2-slot-marcus', mode: 'shallower', reason: 'Keep MR-2 quick to wake for the 2:10 PM patient.' },
    ] }, INPUT);
    expect(r?.vetoes.map((v) => `${v.napId} ${v.mode}`)).toEqual(['nap-MR-1-MR-1-1201-1300 veto', 'nap-MR-2-slot-marcus shallower']);
    expect(guardBrief(good(INPUT, [{ napId: 'nap-MR-2-slot-marcus', mode: 'veto', reason: 'Ready 20 min early.' }]), INPUT)).not.toBeNull();
    expect(guardBrief(good(INPUT, [{ napId: 'nap-MR-2-slot-marcus', mode: 'veto', reason: 'Ready 25 min early.' }]), INPUT)).toBeNull();
  });

  it('discards the whole brief when a veto names an unknown nap, a nap that is not planned or offered, or a nap twice', () => {
    expect(guardBrief(good(INPUT, [{ napId: 'nap-XX-9', mode: 'veto', reason: 'x' }]), INPUT)).toBeNull();
    // Last night's MR-1 standby is waking, not planned: the brief cannot touch it.
    expect(guardBrief(good(INPUT, [{ napId: 'nap-MR-1-MR-1-1201-0700', mode: 'veto', reason: 'x' }]), INPUT)).toBeNull();
    expect(guardBrief(good(INPUT, [
      { napId: 'nap-MR-2-slot-marcus', mode: 'shallower', reason: 'x' }, { napId: 'nap-MR-2-slot-marcus', mode: 'veto', reason: 'y' },
    ]), INPUT)).toBeNull();
    expect(guardBrief(good(INPUT, [{ napId: 'nap-MR-2-slot-marcus', mode: 'veto', reason: ' ' }]), INPUT)).toBeNull();
  });

  it('discards the whole brief when no line names the scanner of a kept veto (staff must see why a window is gone)', () => {
    expect(goodLines(INPUT).some((l) => l.includes('MR-1'))).toBe(false);
    expect(guardBrief(good(INPUT, [MR1_VETO]), INPUT)).toBeNull();
    expect(guardBrief({ lines: vetoLines(INPUT), vetoes: [MR1_VETO] }, INPUT)?.vetoes).toEqual([MR1_VETO]);
    // "MR-10" is not "MR-1".
    const l = goodLines(INPUT); l[2] = 'MR-10 is not a scanner here.';
    expect(guardBrief({ lines: l, vetoes: [MR1_VETO] }, INPUT)).toBeNull();
  });

  it('drops a "shallower" for a nap already in its quickest state (it would change nothing)', () => {
    const r = guardBrief(good(INPUT, [{ napId: 'nap-MR-1-MR-1-1201-1300', mode: 'shallower', reason: 'Exam before may run long.' }]), INPUT);
    expect(r).toEqual({ lines: goodLines(INPUT), vetoes: [] });
  });
});

describe('aiBrief (cache first, then the model)', () => {
  const live = (out: BriefLlm | null | Error) => ({
    live: () => true,
    call: vi.fn(async () => { if (out instanceof Error) throw out; return out; }),
  });

  it('with AI_PROVIDER=mock and no cache entry: null, and the model is never called', async () => {
    const deps = { live: () => false, call: vi.fn() };
    expect(await aiBrief(INPUT, S630.clock.now, deps)).toBeNull();
    expect(deps.call).not.toHaveBeenCalled();
  });

  it('answers from the cache (source cache) without calling the model', async () => {
    resetCacheForTests({ [briefCacheKey(INPUT)]: good(INPUT) });
    const deps = { live: () => false, call: vi.fn() };
    const r = await aiBrief(INPUT, S630.clock.now, deps);
    expect(r?.brief).toEqual({ lines: goodLines(INPUT), source: 'cache', at: S630.clock.now });
    expect(DayBriefSchema.safeParse(r?.brief).success).toBe(true);
    expect(deps.call).not.toHaveBeenCalled();
  });

  it('re-checks a cached entry: one that fails the guards is ignored', async () => {
    resetCacheForTests({ [briefCacheKey(INPUT)]: { lines: ['MR-2 saves 99 kWh.', 'a', 'b', 'c', 'd'], vetoes: [] } });
    expect(await aiBrief(INPUT, S630.clock.now, { live: () => false, call: vi.fn() })).toBeNull();
  });

  it('calls the model when live, guards and caches the result (source llm)', async () => {
    const deps = live({ lines: vetoLines(INPUT), vetoes: [MR1_VETO] });
    const r = await aiBrief(INPUT, S630.clock.now, deps);
    expect(r?.brief.source).toBe('llm');
    expect(r?.vetoes).toEqual([MR1_VETO]);
    expect(cacheGet(briefCacheKey(INPUT))).toEqual({ lines: vetoLines(INPUT), vetoes: r?.vetoes });
  });

  it('returns null and caches nothing when the model fails, throws or writes an ungrounded number', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await aiBrief(INPUT, S630.clock.now, live(null))).toBeNull();
    expect(await aiBrief(INPUT, S630.clock.now, live(new Error('boom')))).toBeNull();
    const bad = good(INPUT); bad.lines[0] = 'PowerNap saves 40 kWh today.';
    expect(await aiBrief(INPUT, S630.clock.now, live(bad))).toBeNull();
    expect(cacheEntries()).toEqual({});
  });
});
