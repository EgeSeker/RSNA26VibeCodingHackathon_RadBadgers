import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { DEMO_DATE } from '../lib/config.ts';
import { FIXTURE_GAP_DECISION_ELENA } from '../lib/fixtures.ts';
import { addDays, atLocal } from '../lib/format.ts';
import type { AppState, Slot } from '../lib/types.ts';
import { busySlotsFor, findGaps, isBusySlot, scannerMeetsNeeds } from './gaps.ts';

const SEED = seedJson as unknown as AppState;
const at = (hhmm: string, date = DEMO_DATE) => atLocal(date, hhmm);

function seedWith(mutate?: (s: AppState) => void): AppState {
  const s = structuredClone(SEED);
  mutate?.(s);
  return s;
}

const base: Slot = {
  id: 'x', scannerId: 'MR-2', kind: 'exam', start: at('10:00'), end: at('10:30'), priority: 'routine', status: 'scheduled',
};

describe('isBusySlot (§7.2 step 1)', () => {
  it('scheduled, arrived and in-progress exams are busy; others are not', () => {
    for (const status of ['scheduled', 'arrived', 'in_progress'] as const) expect(isBusySlot({ ...base, status })).toBe(true);
    for (const status of ['completed', 'cancelled', 'moved', 'no_show'] as const) expect(isBusySlot({ ...base, status })).toBe(false);
  });

  it('QA and service hold the scanner unless cancelled or moved', () => {
    expect(isBusySlot({ ...base, kind: 'qa', status: 'completed' })).toBe(true);
    expect(isBusySlot({ ...base, kind: 'service', status: 'scheduled' })).toBe(true);
    expect(isBusySlot({ ...base, kind: 'qa', status: 'cancelled' })).toBe(false);
    expect(isBusySlot({ ...base, kind: 'service', status: 'moved' })).toBe(false);
  });

  it('busySlotsFor filters by scanner and sorts by start', () => {
    const slots = [{ ...base, id: 'b', start: at('11:00'), end: at('11:30') }, { ...base, id: 'a' }, { ...base, id: 'c', scannerId: 'MR-1' }];
    expect(busySlotsFor(slots, 'MR-2').map((s) => s.id)).toEqual(['a', 'b']);
  });
});

describe('findGaps (§7.2 step 2)', () => {
  it('MR-2 from 6:00 AM: every gap of the day, ending with the overnight gap', () => {
    const gaps = findGaps(SEED, 'MR-2', at('06:00'));
    expect(gaps.map((g) => [g.start, g.end, g.kind, g.nextSlotId])).toEqual([
      [at('06:00'), at('07:00'), 'gap', 'MR-2-1201-0700'],
      [at('10:15'), at('10:30'), 'gap', 'slot-elena'],
      [at('11:15'), at('11:30'), 'gap', 'MR-2-1201-1130'],
      [at('12:20'), at('14:10'), 'gap', 'slot-marcus'],
      [at('14:55'), at('15:00'), 'gap', 'MR-2-1201-1500'],
      [at('19:00'), at('07:00', addDays(DEMO_DATE, 1)), 'overnight', 'MR-2-1202-0700'],
    ]);
    expect(gaps[0].prevSlotId).toBeUndefined();
    expect(gaps[3].prevSlotId).toBe('MR-2-1201-1130');
  });

  it('a gap that has started begins at now; a slot covering now pushes the start to its end', () => {
    expect(findGaps(SEED, 'MR-2', at('12:40'))[0]).toMatchObject({ start: at('12:40'), end: at('14:10') });
    expect(findGaps(SEED, 'MR-2', at('11:40'))[0]).toMatchObject({ start: at('12:20'), end: at('14:10') });
  });

  it('a freed slot merges its neighbours’ gaps (T8: 10:15–11:30)', () => {
    const s = seedWith((x) => { x.slots.find((sl) => sl.id === 'slot-elena')!.status = 'moved'; });
    const gap = findGaps(s, 'MR-2', at('08:20')).find((g) => g.nextSlotId === 'MR-2-1201-1130');
    expect(gap).toMatchObject({ start: at('10:15'), end: at('11:30'), prevSlotId: 'MR-2-1201-0930' });
  });

  it('overlapping slots merge; zero-length gaps are dropped', () => {
    const s = seedWith((x) => {
      x.slots = [
        { ...base, id: 'a', start: at('08:00'), end: at('09:00') },
        { ...base, id: 'b', start: at('08:30'), end: at('09:30') },
        { ...base, id: 'c', start: at('09:30'), end: at('10:00') },
        { ...base, id: 'd', start: at('11:00'), end: at('11:30') },
        { ...base, id: 'e', start: at('08:00', addDays(DEMO_DATE, 1)), end: at('08:30', addDays(DEMO_DATE, 1)) },
      ];
    });
    expect(findGaps(s, 'MR-2', at('07:00')).map((g) => [g.start, g.end, g.prevSlotId, g.nextSlotId])).toEqual([
      [at('07:00'), at('08:00'), undefined, 'a'],
      [at('10:00'), at('11:00'), 'c', 'd'],
      [at('11:30'), at('08:00', addDays(DEMO_DATE, 1)), 'd', 'e'],
    ]);
  });

  it('stops after the first slot on a later date', () => {
    const gaps = findGaps(SEED, 'CT-ED', at('21:00'));
    expect(gaps.at(-1)?.nextSlotId).toBe('CT-ED-1202-0040');
    expect(gaps.at(-1)?.kind).toBe('overnight');
  });

  it('an in-progress slot past its end is still scanning: no gap from now', () => {
    const s = seedWith((x) => { x.slots.find((sl) => sl.id === 'MR-2-1201-1130')!.status = 'in_progress'; });
    expect(findGaps(s, 'MR-2', at('12:25')).map((g) => g.nextSlotId)).not.toContain('slot-marcus');
  });

  it('openedAt comes from an open or released gap decision overlapping the gap', () => {
    const s = seedWith((x) => {
      x.slots.find((sl) => sl.id === 'slot-elena')!.status = 'moved';
      x.gapDecisions.push({ ...FIXTURE_GAP_DECISION_ELENA, status: 'released_to_nap' });
    });
    const gap = findGaps(s, 'MR-2', at('08:30')).find((g) => g.nextSlotId === 'MR-2-1201-1130');
    expect(gap?.openedAt).toBe(at('08:20'));
    expect(findGaps(s, 'MR-2', at('08:30')).find((g) => g.nextSlotId === 'slot-marcus')?.openedAt).toBeUndefined();
  });
});

describe('scannerMeetsNeeds', () => {
  const mr1 = SEED.scanners.find((s) => s.id === 'MR-1')!;
  const mr2 = SEED.scanners.find((s) => s.id === 'MR-2')!;
  it('matches field strength and tags', () => {
    expect(scannerMeetsNeeds(mr1, ['1.5T', 'wide-bore'])).toBe(true);
    expect(scannerMeetsNeeds(mr2, ['wide-bore'])).toBe(false);
    expect(scannerMeetsNeeds(mr2, ['1.5T'])).toBe(false);
    expect(scannerMeetsNeeds(mr2, ['3T'])).toBe(true);
    expect(scannerMeetsNeeds(mr2)).toBe(true);
  });
});
