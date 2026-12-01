import { describe, expect, it } from 'vitest';
import { apply, MARCUS_TEXT, MARCUS_TOKEN, seedAt, ELENA_TOKEN, ELENA_TEXT, advanceTo } from '@/server/test-helpers';
import { T, patientForToken, statusLine, submissionsFor, trackerStep, visitSlot } from './patient-model';

describe('patient model', () => {
  it("Marcus sees Received → Nurse reviewing → Plan ready, with the approved reply", () => {
    let s = seedAt('11:05');
    const marcus = patientForToken(s, MARCUS_TOKEN)!;
    expect(visitSlot(s, marcus.id)?.id).toBe('slot-marcus');
    const r = apply(s, { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT, language: 'en' }, 'patient');
    s = r.state;
    const id = r.result!.concernIds![0];
    const c = () => s.concerns.find((x) => x.id === id)!;
    expect(trackerStep(c())).toBe('received');
    expect(T.en.stepReviewing(c().ownerRole)).toBe('Nurse reviewing');
    expect(statusLine(c(), 'en')).toBe('We got your message. A nurse will look at it.');

    s = apply(s, { type: 'concern.assign', concernId: id, assignee: 'Dana K.' }, 'Dana K.').state;
    expect(trackerStep(c())).toBe('reviewing');
    expect(statusLine(c(), 'en')).toBe('A nurse is reviewing your question.');
    expect(statusLine(c(), 'es')).toBe('Una enfermera está revisando su pregunta.');

    s = apply(s, { type: 'concern.reply', concernId: id, text: 'We will have music ready.', approvedBy: 'Dana K.' }, 'Dana K.').state;
    s = apply(s, { type: 'concern.resolve', concernId: id, outcome: 'plan_in_place', extraSetupMin: 10, by: 'Dana K.' }, 'Dana K.').state;
    expect(trackerStep(c())).toBe('plan_ready');
    expect(c().reply?.text).toBe('We will have music ready.');
    expect(submissionsFor(s, marcus.id).map((x) => x.rawText)).toEqual([MARCUS_TEXT]);
  });

  it("Elena's one message is one submission with two trackers; after rescheduling she sees her new slot", () => {
    let s = seedAt('07:40');
    s = apply(s, { type: 'concern.submit', token: ELENA_TOKEN, text: ELENA_TEXT, language: 'es' }, 'patient').state;
    const [sub] = submissionsFor(s, 'pt-elena');
    expect(sub.concerns.map((c) => c.category)).toEqual(['implant_device', 'language_interpreter']);
    expect(statusLine(sub.concerns[0], 'es')).toBe('Recibimos su mensaje. Un tecnólogo lo revisará.');
    s = advanceTo(s, '08:20');
    s = apply(s, { type: 'concern.resolve', concernId: sub.concerns[0].id, outcome: 'rescheduled', by: 'Ruth P.' }, 'Ruth P.').state;
    expect(visitSlot(s, 'pt-elena')).toBeUndefined();   // freed, not yet rebooked
    expect(statusLine(s.concerns.find((c) => c.id === sub.concerns[0].id)!, 'es')).toBe('Su cita va a cambiar. Nos comunicaremos con usted.');
    s = apply(s, { type: 'slot.move', slotId: 'slot-elena', toScannerId: 'MR-1', toStart: '2026-12-03T10:30:00-06:00' }, 'Kim L.').state;
    expect(visitSlot(s, 'pt-elena')?.start).toBe('2026-12-03T10:30:00-06:00');
  });
});
