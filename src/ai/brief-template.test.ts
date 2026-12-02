import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { DayBriefSchema } from '../lib/actions.ts';
import { DEMO_DATE } from '../lib/config.ts';
import { FIXTURE_NAP_T1 } from '../lib/fixtures.ts';
import { atLocal } from '../lib/format.ts';
import type { AppState } from '../lib/types.ts';
import { templateBrief } from './brief-template.ts';

const SEED = seedJson as unknown as AppState;
const at = (hhmm: string) => atLocal(DEMO_DATE, hhmm);

function seedWith(mutate?: (s: AppState) => void): AppState {
  const s = structuredClone(SEED);
  mutate?.(s);
  return s;
}

describe('templateBrief', () => {
  it('is a valid ai.brief payload of at most five lines, marked as the template', () => {
    const b = templateBrief(SEED);
    expect(DayBriefSchema.safeParse(b).success).toBe(true);
    expect(b.lines.length).toBeLessThanOrEqual(5);
    expect(b).toMatchObject({ source: 'fallback', at: SEED.clock.now });
  });

  it('at 6:00 AM names the scanners waking from last night with their ready times, and CT-ED', () => {
    const b = templateBrief(SEED);
    expect(b.lines.find((l) => l.startsWith('Waking from overnight rest:'))).toContain('MR-1 ready 6:45 AM');
    expect(b.lines).toContain('CT-ED stays always ready and never naps.');
  });

  it('counts planned daytime naps with their projected kWh (T1: 10.5 kWh)', () => {
    const s = seedWith((x) => { x.naps.push({ ...FIXTURE_NAP_T1, status: 'planned' }); });
    expect(templateBrief(s).lines[0]).toBe('PowerNap plans 1 nap today on MR-2, about 10.5 kWh if every card is taken.');
  });

  it('says when no daytime nap is planned yet', () => {
    expect(templateBrief(SEED).lines[0]).toMatch(/^No daytime naps are planned yet/);
  });

  it('flags lower confidence on a scanner whose planned nap is not high confidence', () => {
    const s = seedWith((x) => { x.naps.push({ ...FIXTURE_NAP_T1, status: 'planned', confidence: 'medium' }); });
    expect(templateBrief(s).lines.at(-1)).toMatch(/^Lower confidence on MR-2/);
  });

  it('reports open concerns on today’s exams with blockers and the first resolve-by', () => {
    // Seed: c-0001, c-0003 and c-0005 are open, none a blocker; c-0003 is due first, at 7:45 AM.
    expect(templateBrief(SEED).lines).toContain('3 open patient concerns on today’s exams; the first is due by 7:45 AM.');
    const blocker = seedWith((x) => { x.concerns.find((c) => c.id === 'c-0003')!.severity = 'blocker'; });
    expect(templateBrief(blocker).lines).toContain('3 open patient concerns on today’s exams, 1 blocker; the first is due by 7:45 AM.');
    const s = seedWith((x) => { x.concerns = []; });
    expect(templateBrief(s).lines).toContain('No open patient concerns on today’s exams.');
  });

  it('drops the waking line once every scanner is up', () => {
    const s = seedWith((x) => { x.clock.now = at('07:30'); });
    expect(templateBrief(s).lines.some((l) => l.startsWith('Waking'))).toBe(false);
  });
});
