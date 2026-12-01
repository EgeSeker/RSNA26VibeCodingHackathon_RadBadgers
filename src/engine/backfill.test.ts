import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { DEMO_DATE, resolveAssumptions } from '../lib/config.ts';
import { FIXTURE_GAP_DECISION_ELENA } from '../lib/fixtures.ts';
import { atLocal } from '../lib/format.ts';
import type { AppState, Concern } from '../lib/types.ts';
import { backfillCandidates, freedGapFor } from './backfill.ts';

const SEED = seedJson as unknown as AppState;
const A = resolveAssumptions();
const at = (hhmm: string) => atLocal(DEMO_DATE, hhmm);
const ELENA_GAP = { scannerId: 'MR-2', start: at('10:15'), end: at('11:30') };

function seedWith(mutate?: (s: AppState) => void): AppState {
  const s = structuredClone(SEED);
  mutate?.(s);
  return s;
}

describe('freedGapFor (L4)', () => {
  it('Elena’s 10:30–11:15 slot on MR-2 freed at 8:20 gives 10:15–11:30', () => {
    const s = seedWith();
    const elena = s.slots.find((x) => x.id === 'slot-elena')!;
    expect(freedGapFor(s, elena, at('08:20'))).toEqual({ start: at('10:15'), end: at('11:30') });
  });

  it('starts at now when the freed time has begun, and is undefined once it is over', () => {
    const s = seedWith();
    const elena = s.slots.find((x) => x.id === 'slot-elena')!;
    expect(freedGapFor(s, elena, at('10:40'))).toEqual({ start: at('10:40'), end: at('11:30') });
    expect(freedGapFor(s, elena, at('11:30'))).toBeUndefined();
  });

  it('first slot of the day starts at the freed slot itself; last slot ends at its own end', () => {
    const s = seedWith();
    const first = s.slots.find((x) => x.id === 'MR-2-1201-0700')!;
    expect(freedGapFor(s, first, at('06:00'))).toEqual({ start: at('07:00'), end: at('07:45') });
    const last = s.slots.find((x) => x.id === 'MR-2-1201-1815')!;
    expect(freedGapFor(s, last, at('06:00'))).toEqual({ start: at('18:15'), end: at('19:00') });
  });
});

describe('backfillCandidates (§9)', () => {
  it('at 8:26 Priya fits: arrival 10:36, start 10:50 (the shared fixture)', () => {
    const c = backfillCandidates(seedWith(), ELENA_GAP, at('08:26'), A);
    expect(c).toEqual(FIXTURE_GAP_DECISION_ELENA.candidates);
  });

  it('at 8:20 Priya’s start is 10:40', () => {
    const [priya] = backfillCandidates(seedWith(), ELENA_GAP, at('08:20'), A);
    expect(priya).toMatchObject({ patientId: 'pt-priya', earliestArrival: at('10:30'), proposedStart: at('10:40') });
  });

  it('filters: Tomás (wide-bore), Lena (1.5T), Grace (notice), CT entries (modality)', () => {
    const ids = backfillCandidates(seedWith(), ELENA_GAP, at('08:20'), A).map((c) => c.patientId);
    expect(ids).toEqual(['pt-priya']);
    // Tomás and Lena would fit MR-1 (1.5T wide-bore) by notice and length.
    const mr1Ids = backfillCandidates(seedWith(), { scannerId: 'MR-1', start: at('11:00'), end: at('12:30') }, at('08:20'), A)
      .map((c) => c.patientId);
    expect(mr1Ids).toEqual(expect.arrayContaining(['pt-sb-tomas', 'pt-sb-lena']));
    expect(mr1Ids).not.toContain('pt-sb-grace');
    expect(mr1Ids).not.toContain('pt-sb-ahmed');
  });

  it('a standby patient with an open concern is excluded; a resolved one is not', () => {
    const open: Concern = {
      id: 'c-priya', slotId: 'slot-elena', patientId: 'pt-priya', createdAt: at('07:00'), source: 'staff',
      rawText: 'x', language: 'en', englishText: 'x', category: 'other', severity: 'needs_action', ownerRole: 'nurse',
      resolveBy: at('09:00'), status: 'assigned',
      ai: { summary: 'x', suggestedActions: [], redFlags: [], replyDraft: 'x', source: 'fallback' },
    };
    expect(backfillCandidates(seedWith((s) => { s.concerns.push(open); }), ELENA_GAP, at('08:20'), A)).toEqual([]);
    const resolved = seedWith((s) => { s.concerns.push({ ...open, status: 'resolved' }); });
    expect(backfillCandidates(resolved, ELENA_GAP, at('08:20'), A).map((c) => c.patientId)).toEqual(['pt-priya']);
  });

  it('ranks urgent first, then longest waiting (CT)', () => {
    const c = backfillCandidates(seedWith(), { scannerId: 'CT-1', start: at('12:00'), end: at('13:30') }, at('10:00'), A);
    expect(c.map((x) => x.patientId)).toEqual(['pt-sb-rosa', 'pt-sb-ahmed']);
    expect(c[0].proposedStart).toBe(at('12:00'));
  });

  it('nobody fits a gap that is too short', () => {
    expect(backfillCandidates(seedWith(), { scannerId: 'MR-2', start: at('10:15'), end: at('10:50') }, at('08:26'), A)).toEqual([]);
  });

  it('unknown scanner → no candidates', () => {
    expect(backfillCandidates(seedWith(), { scannerId: 'nope', start: at('10:15'), end: at('11:30') }, at('08:26'), A)).toEqual([]);
  });
});
