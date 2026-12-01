/** Concern lifecycle with the fallback stub (scenario §11: Elena 7:40–8:20 AM, Marcus 11:05–11:20 AM). */
import { describe, expect, it } from 'vitest';
import type { TriageResult } from '@/lib/actions';
import { DispatchError } from './errors';
import { setNextEventProvider } from './sim-hooks';
import { dispatch, getState, resetStoreForTests } from './store';
import {
  ELENA_TEXT, ELENA_TOKEN, MARCUS_TEXT, MARCUS_TOKEN, advanceTo, apply, at, seedAt,
} from './test-helpers';

function elenaSubmitted() {
  const s0 = seedAt('07:40');
  return apply(s0, { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient');
}

describe('concern.submit', () => {
  it("splits Elena's message, with resolve-by 8:30 AM for the blocker (slot 10:30 − 120 min)", () => {
    const { state, result } = elenaSubmitted();
    expect(result).toEqual({ submissionId: 'sub-0006', concernIds: ['c-0006', 'c-0007'] });
    const [implant, interp] = result!.concernIds!.map((id) => state.concerns.find((c) => c.id === id)!);
    expect(implant).toMatchObject({
      slotId: 'slot-elena', patientId: 'pt-elena', submissionId: 'sub-0006', source: 'patient',
      category: 'implant_device', severity: 'blocker', ownerRole: 'technologist', status: 'new',
      resolveBy: at('08:30'), createdAt: at('07:40'), rawText: ELENA_TEXT, language: 'es',
    });
    expect(implant.late).toBeUndefined();
    expect(implant.ai.source).toBe('fallback');
    expect(implant.ai.replyDraft).toMatch(/Gracias/);
    expect(interp).toMatchObject({ category: 'language_interpreter', ownerRole: 'scheduler', resolveBy: at('09:30') });
  });

  it('records the first time the patient opened the link', () => {
    const { state } = elenaSubmitted();
    expect(state.patients.find((p) => p.id === 'pt-elena')!.linkOpenedAt).toBe(at('07:40'));
  });

  it('is idempotent for a repeated submissionId', () => {
    const s0 = seedAt('07:40');
    const a = { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es', submissionId: 'sub-x1' } as const;
    const first = apply(s0, a);
    const again = apply(first.state, a);
    expect(again.result).toEqual(first.result);
    expect(again.state.concerns).toHaveLength(first.state.concerns.length);
  });

  it('marks a concern late when resolve-by has passed (now + 15 min)', () => {
    const s = seedAt('13:30');
    const { state, result } = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT });
    const c = state.concerns.find((x) => x.id === result!.concernIds![0])!;
    expect(c).toMatchObject({ late: true, resolveBy: at('13:45') });
  });

  it('creates emergencies escalated, owned by the nurse, with emergency: true', () => {
    const s = seedAt('11:00');
    const { state, result } = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: 'I have chest pain right now' });
    for (const id of result!.concernIds!) {
      expect(state.concerns.find((c) => c.id === id)).toMatchObject({ status: 'escalated', ownerRole: 'nurse', emergency: true });
    }
  });

  it('rejects an unknown token with a 404 DispatchError', () => {
    expect(() => apply(seedAt('07:40'), { type: 'concern.submit', token: 'nope1234', text: 'hi' }))
      .toThrow(DispatchError);
    expect(() => apply(seedAt('07:40'), { type: 'concern.submit', token: 'nope1234', text: 'hi' }))
      .toThrow(expect.objectContaining({ status: 404 }));
  });
});

describe('concern.triaged', () => {
  const aiResult: TriageResult = {
    language: 'es', englishText: 'I have had a pacemaker since 2019 and I need an interpreter.', emergency: false,
    concerns: [
      { category: 'implant_device', severity: 'blocker', ownerRole: 'technologist', summary: 'Pacemaker since 2019.',
        suggestedActions: ['Identify the device'], redFlags: ['cardiac implant'], extraSetupMinEstimate: 0 },
      { category: 'language_interpreter', severity: 'needs_action', ownerRole: 'scheduler', summary: 'Needs a Spanish interpreter.',
        suggestedActions: ['Book an interpreter'], redFlags: [], extraSetupMinEstimate: 5 },
      { category: 'claustrophobia_anxiety', severity: 'needs_action', ownerRole: 'nurse', summary: 'Possibly anxious.',
        suggestedActions: [], redFlags: [], extraSetupMinEstimate: 10 },
    ],
    patientReply: 'Gracias. Un tecnólogo revisará su marcapasos.',
  };

  it('replaces untouched concerns in place, keeps touched ones, and gives new categories fresh IDs', () => {
    let { state } = elenaSubmitted();
    state = apply(state, { type: 'concern.assign', concernId: 'c-0007', assignee: 'Kim L.' }, 'Kim L.').state;
    const r = apply(state, { type: 'concern.triaged', submissionId: 'sub-0006', result: aiResult, source: 'llm' }, 'ai');
    const group = r.state.concerns.filter((c) => c.submissionId === 'sub-0006');
    expect(group.map((c) => c.id).sort()).toEqual(['c-0006', 'c-0007', 'c-0008']);
    const implant = group.find((c) => c.id === 'c-0006')!;
    expect(implant.ai).toMatchObject({ source: 'llm', summary: 'Pacemaker since 2019.' });
    expect(implant.englishText).toBe(aiResult.englishText);
    const interp = group.find((c) => c.id === 'c-0007')!;
    expect(interp).toMatchObject({ assignee: 'Kim L.', status: 'assigned' });
    expect(interp.ai.source).toBe('fallback');
    expect(group.find((c) => c.id === 'c-0008')).toMatchObject({ category: 'claustrophobia_anxiety', createdAt: at('07:40') });
  });

  it('keeps a concern with an approved reply or patient feedback, even while still new and unassigned (#16)', () => {
    let { state } = elenaSubmitted();
    state = apply(state, { type: 'concern.reply', concernId: 'c-0007', text: 'Tendremos un intérprete.', approvedBy: 'Kim L.' }, 'Kim L.').state;
    state = apply(state, { type: 'concern.feedback', concernId: 'c-0006', helpful: true }, 'patient').state;
    const r = apply(state, { type: 'concern.triaged', submissionId: 'sub-0006', result: aiResult, source: 'llm' }, 'ai');
    const interp = r.state.concerns.find((c) => c.id === 'c-0007')!;
    expect(interp.reply).toMatchObject({ text: 'Tendremos un intérprete.', approvedBy: 'Kim L.' });
    expect(interp.ai.source).toBe('fallback');
    const implant = r.state.concerns.find((c) => c.id === 'c-0006')!;
    expect(implant.feedback).toEqual({ helpful: true });
    expect(implant.ai.source).toBe('fallback');
  });

  it('keeps a concern staff re-routed to another role without an assignee (#16, via the action log)', () => {
    resetStoreForTests();
    setNextEventProvider(undefined);
    dispatch({ type: 'sim.jump', to: at('07:40') }, 'presenter');
    dispatch({ type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, chips: [], language: 'es' }, 'patient');
    dispatch({ type: 'concern.assign', concernId: 'c-0006', ownerRole: 'radiologist' }, 'Omar F.');
    expect(getState().concerns.find((c) => c.id === 'c-0006')).toMatchObject({ status: 'new', ownerRole: 'radiologist' });
    dispatch({ type: 'concern.triaged', submissionId: 'sub-0006', result: aiResult, source: 'llm' }, 'ai');
    const implant = getState().concerns.find((c) => c.id === 'c-0006')!;
    expect(implant).toMatchObject({ ownerRole: 'radiologist', status: 'new' });
    expect(implant.ai.source).toBe('fallback');
    // The untouched interpreter concern is still replaced by the AI result.
    expect(getState().concerns.find((c) => c.id === 'c-0007')!.ai.source).toBe('llm');
    resetStoreForTests();
  });
});

describe('staff lifecycle', () => {
  it('assign sets assignedAt once; start, reply and resolve record who and when', () => {
    let { state } = elenaSubmitted();
    state = advanceTo(state, '07:45');
    state = apply(state, { type: 'concern.assign', concernId: 'c-0007', assignee: 'Kim L.' }, 'Kim L.').state;
    expect(state.concerns.find((c) => c.id === 'c-0007')).toMatchObject({ status: 'assigned', assignedAt: at('07:45') });

    state = advanceTo(state, '07:46');
    state = apply(state, { type: 'concern.assign', concernId: 'c-0007', assignee: 'Dana K.' }, 'Dana K.').state;
    expect(state.concerns.find((c) => c.id === 'c-0007')!.assignedAt).toBe(at('07:45'));

    state = apply(state, { type: 'concern.start', concernId: 'c-0006' }, 'Omar F.').state;
    expect(state.concerns.find((c) => c.id === 'c-0006')).toMatchObject({ status: 'in_progress', assignee: 'Omar F.', assignedAt: at('07:46') });

    state = advanceTo(state, '07:48');
    state = apply(state, { type: 'concern.reply', concernId: 'c-0007', text: 'Reservamos un intérprete.', approvedBy: 'Kim L.' }).state;
    state = apply(state, { type: 'concern.resolve', concernId: 'c-0007', outcome: 'plan_in_place', note: 'Interpreter booked', by: 'Kim L.' }).state;
    expect(state.concerns.find((c) => c.id === 'c-0007')).toMatchObject({
      status: 'resolved',
      reply: { text: 'Reservamos un intérprete.', approvedBy: 'Kim L.', at: at('07:48') },
      resolution: { outcome: 'plan_in_place', extraSetupMin: 0, by: 'Kim L.', at: at('07:48') },
    });
    expect(() => apply(state, { type: 'concern.start', concernId: 'c-0007' })).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('stores extraSetupMin on resolve (L2 hand-off for Marcus)', () => {
    let s = seedAt('11:05');
    s = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT }).state;
    const c = s.concerns[s.concerns.length - 1];
    expect(c).toMatchObject({ category: 'claustrophobia_anxiety', ownerRole: 'nurse', slotId: 'slot-marcus' });
    s = advanceTo(s, '11:20');
    s = apply(s, { type: 'concern.resolve', concernId: c.id, outcome: 'plan_in_place', note: 'Comfort plan', extraSetupMin: 10, by: 'Dana K.' }).state;
    expect(s.concerns.find((x) => x.id === c.id)!.resolution!.extraSetupMin).toBe(10);
    expect(s.gapDecisions).toHaveLength(0);
  });

  it('assigning an escalated concern keeps it escalated', () => {
    const s = seedAt('08:00');   // c-0003 was due 7:45 → escalated
    expect(s.concerns.find((c) => c.id === 'c-0003')!.status).toBe('escalated');
    const r = apply(s, { type: 'concern.assign', concernId: 'c-0003', assignee: 'Dana K.' }, 'Dana K.');
    expect(r.state.concerns.find((c) => c.id === 'c-0003')).toMatchObject({ status: 'escalated', assignee: 'Dana K.' });
  });

  it('feedback, escalate and patient.open', () => {
    let s = seedAt('09:00');
    s = apply(s, { type: 'concern.feedback', concernId: 'c-0004', helpful: true }).state;
    expect(s.concerns.find((c) => c.id === 'c-0004')!.feedback).toEqual({ helpful: true });
    s = apply(s, { type: 'concern.escalate', concernId: 'c-0001' }).state;
    expect(s.concerns.find((c) => c.id === 'c-0001')!.status).toBe('escalated');
    s = apply(s, { type: 'patient.open', token: ELENA_TOKEN }).state;
    expect(s.patients.find((p) => p.id === 'pt-elena')!.linkOpenedAt).toBe(at('09:00'));
  });
});

describe('concern.resolve frees the slot (L4)', () => {
  it("Elena rescheduled at 8:20 → slot moved and gap decision gd-slot-elena 10:15–11:30", () => {
    let { state } = elenaSubmitted();
    state = advanceTo(state, '08:20');
    const r = apply(state, { type: 'concern.resolve', concernId: 'c-0006', outcome: 'rescheduled', note: 'MR-conditional at 1.5T only', by: 'Ruth P.' });
    expect(r.result).toEqual({ slotId: 'slot-elena', gapDecisionId: 'gd-slot-elena' });
    expect(r.state.slots.find((s) => s.id === 'slot-elena')!.status).toBe('moved');
    // Candidates come from the engine's backfill (§9): at 8:20 Priya could start at 10:40 AM.
    expect(r.state.gapDecisions).toEqual([{
      id: 'gd-slot-elena', freedSlotId: 'slot-elena', scannerId: 'MR-2',
      start: at('10:15'), end: at('11:30'), status: 'open', openedAt: at('08:20'),
      candidates: [{
        patientId: 'pt-priya', examName: 'MRI brain', durationMin: 25,
        earliestArrival: at('10:30'), proposedStart: at('10:40'),
      }],
    }]);
    // Open concerns on a freed slot stop escalating.
    const later = advanceTo(r.state, '09:45');
    expect(later.concerns.find((c) => c.id === 'c-0007')!.status).toBe('new');
  });
});
