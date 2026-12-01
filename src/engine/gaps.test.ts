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

  it('#5: an overnight gap stays overnight after local midnight (kind from the natural start, not from now)', () => {
    const next = addDays(DEMO_DATE, 1);
    const gap = findGaps(SEED, 'MR-1', at('00:30', next)).find((g) => g.nextSlotId === 'MR-1-1202-0700');
    expect(gap).toMatchObject({ start: at('00:30', next), naturalStart: at('19:00'), kind: 'overnight' });
  });

  it('#23: naturalStart is the end of the latest slot that ended, completed exams included, not a QA/service slot', () => {
    const s = seedWith((x) => {
      for (const sl of x.slots) if (sl.end <= at('12:10') && sl.start.startsWith(DEMO_DATE)) sl.status = 'completed';
    });
    const ct2 = findGaps(s, 'CT-2', at('12:10')).find((g) => g.nextSlotId === 'CT-2-1201-1340');
    expect(ct2).toMatchObject({ start: at('12:10'), naturalStart: at('12:10'), prevSlotId: 'CT-2-1201-0800' });
    const ct1 = findGaps(s, 'CT-1', at('12:10')).find((g) => g.nextSlotId === 'CT-1-1201-1330');
    expect(ct1).toMatchObject({ start: at('12:10'), naturalStart: at('12:00') });
    // With no earlier slot the natural start is the gap start.
    expect(findGaps(SEED, 'MR-2', at('06:00'))[0].naturalStart).toBe(at('06:00'));
    // A freed (moved) slot does not count: Elena's 10:30 slot is skipped.
    const freed = seedWith((x) => { x.slots.find((sl) => sl.id === 'slot-elena')!.status = 'moved'; });
    const t8 = findGaps(freed, 'MR-2', at('11:20')).find((g) => g.nextSlotId === 'MR-2-1201-1130');
    expect(t8).toMatchObject({ start: at('11:20'), naturalStart: at('10:15') });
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
