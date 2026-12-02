import { describe, expect, it } from 'vitest';
import { apply, at, ELENA_TEXT, ELENA_TOKEN, MARCUS_TEXT, MARCUS_TOKEN, seedAt } from '@/server/test-helpers';
import { boardColumns, boardCounts, columnOf, countdownText, matchesFilter, slotTimeText, stampText, timeToScanText } from './board-model';

describe('board model', () => {
  it('maps statuses to the four columns (escalated: by assignee)', () => {
    expect(columnOf({ status: 'new' })).toBe('new');
    expect(columnOf({ status: 'triaged' })).toBe('new');
    expect(columnOf({ status: 'escalated' })).toBe('new');
    expect(columnOf({ status: 'escalated', assignee: 'Dana K.' })).toBe('assigned');
    expect(columnOf({ status: 'in_progress', assignee: 'Dana K.' })).toBe('in_progress');
    expect(columnOf({ status: 'resolved' })).toBe('resolved');
  });

  it('shows the day for a slot that is not today (Elena rebooked to Thursday)', () => {
    expect(slotTimeText(at('14:10'), at('11:05'))).toBe('2:10 PM');
    expect(slotTimeText('2026-12-03T10:30:00-06:00', at('08:21'))).toBe('Thu, Dec 3 · 10:30 AM');
  });

  it('countdown and time-to-scan words', () => {
    expect(countdownText(at('13:10'), at('11:05'))).toBe('2 h 5 min left');
    expect(countdownText(at('08:30'), at('08:30'))).toBe('due now');
    expect(countdownText(at('08:30'), at('08:42'))).toBe('overdue 12 min');
    expect(timeToScanText(at('14:10'), at('11:05'))).toBe('in 3 h 5 min');
  });

  it('stamps an earlier day so a seeded resolution never reads as later today', () => {
    expect(stampText(at('07:48'), at('07:41'))).toBe('7:48 AM');
    expect(stampText(at('15:05', '2026-11-30'), at('07:41'))).toBe('yesterday 3:05 PM');
    expect(stampText(at('23:59', '2026-11-30'), at('00:00'))).toBe('yesterday 11:59 PM');
    expect(stampText(at('09:15', '2026-11-28'), at('07:41'))).toBe('Sat, Nov 28, 9:15 AM');
  });

  it("Marcus's flow by hand: New → Assigned (Mine for the nurse) → Resolved with +10 min", () => {
    let s = seedAt('11:05');
    const r = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT, language: 'en' }, 'patient');
    s = r.state;
    const id = r.result!.concernIds![0];
    const find = () => s.concerns.find((c) => c.id === id)!;
    expect(find()).toMatchObject({ ownerRole: 'nurse', status: 'new', resolveBy: at('13:10') });
    expect(boardColumns(s.concerns, () => true).new.map((c) => c.id)).toContain(id);
    expect(matchesFilter(find(), 'unassigned', 'nurse', 'nurse', s.clock.now)).toBe(true);
    expect(matchesFilter(find(), 'all', 'nurse', 'scheduler', s.clock.now)).toBe(false);

    s = apply(s, { type: 'concern.assign', concernId: id, assignee: 'Dana K.' }, 'Dana K.').state;
    expect(columnOf(find())).toBe('assigned');
    expect(matchesFilter(find(), 'mine', 'nurse', 'all', s.clock.now)).toBe(true);
    expect(matchesFilter(find(), 'mine', 'technologist', 'all', s.clock.now)).toBe(false);

    s = apply(s, { type: 'concern.resolve', concernId: id, outcome: 'plan_in_place', extraSetupMin: 10, by: 'Dana K.' }, 'Dana K.').state;
    expect(columnOf(find())).toBe('resolved');
    expect(find().resolution).toMatchObject({ extraSetupMin: 10, by: 'Dana K.' });
  });

  it('header counts: Elena opens a blocker and a needs_action; overdue after 8:30 shows to every role', () => {
    let s = seedAt('07:40');
    const before = boardCounts(s.concerns, s.clock.now);
    s = apply(s, { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    const after = boardCounts(s.concerns, s.clock.now);
    expect(after.open - before.open).toBe(2);
    expect(after.blockers - before.blockers).toBe(1);
    const blocker = s.concerns.find((c) => c.patientId === 'pt-elena' && c.severity === 'blocker')!;
    expect(matchesFilter(blocker, 'all', 'nurse', 'nurse', at('08:00'))).toBe(false);
    expect(matchesFilter(blocker, 'all', 'nurse', 'nurse', at('08:31'))).toBe(true);
    expect(matchesFilter(blocker, 'overdue', 'nurse', 'all', at('08:31'))).toBe(true);
  });
});
