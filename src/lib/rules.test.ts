import { describe, expect, it } from 'vitest';
import seedJson from '../../data/seed.json';
import { compareConcernsForBoard } from './rules';
import type { AppState, Concern } from './types';

const base = (seedJson as unknown as AppState).concerns[0];
const c = (id: string, patch: Partial<Concern>): Concern => ({ ...base, id, ...patch });

describe('compareConcernsForBoard', () => {
  it('puts emergencies first, then escalated, then earliest resolve-by', () => {
    const list = [
      c('a', { status: 'new', resolveBy: '2026-12-01T08:00:00-06:00' }),
      c('b', { status: 'escalated', resolveBy: '2026-12-01T09:00:00-06:00' }),
      c('c', { status: 'escalated', emergency: true, resolveBy: '2026-12-01T13:00:00-06:00' }),
      c('d', { status: 'assigned', resolveBy: '2026-12-01T07:45:00-06:00' }),
    ];
    expect([...list].sort(compareConcernsForBoard).map((x) => x.id)).toEqual(['c', 'b', 'd', 'a']);
  });
});
