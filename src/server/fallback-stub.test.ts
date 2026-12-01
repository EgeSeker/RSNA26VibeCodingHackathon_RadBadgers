import { describe, expect, it } from 'vitest';
import { TriageResultSchema, type TriageInput } from '@/lib/actions';
import { CONCERN_CATEGORIES } from '@/lib/types';
import { fallbackTriageStub } from './fallback-stub';
import { safeTriage } from './triage';
import { ELENA_TEXT, MARCUS_TEXT } from './test-helpers';

const MRI: Omit<TriageInput, 'text' | 'chips' | 'language'> = { modality: 'MR', exam: { name: 'MRI lumbar spine', contrast: false } };
const input = (text: string, extra: Partial<TriageInput> = {}): TriageInput => ({ text, chips: [], language: 'en', ...MRI, ...extra });

describe('fallbackTriageStub', () => {
  it("splits Elena's Spanish message into implant (blocker, technologist) and interpreter (scheduler)", () => {
    const r = fallbackTriageStub(input(ELENA_TEXT, { language: 'es' }));
    expect(r.language).toBe('es');
    expect(r.emergency).toBe(false);
    expect(r.concerns.map((c) => [c.category, c.severity, c.ownerRole])).toEqual([
      ['implant_device', 'blocker', 'technologist'],
      ['language_interpreter', 'needs_action', 'scheduler'],
    ]);
    expect(r.patientReply).toMatch(/tecnólogo/);
    expect(r.patientReply).toMatch(/equipo de citas/);
  });

  it("routes Marcus's message to the nurse as claustrophobia (needs_action, +10 min estimate)", () => {
    const r = fallbackTriageStub(input(MARCUS_TEXT, { exam: { name: 'MRI brain', contrast: false } }));
    expect(r.language).toBe('en');
    expect(r.concerns).toHaveLength(1);
    expect(r.concerns[0]).toMatchObject({
      category: 'claustrophobia_anxiety', severity: 'needs_action', ownerRole: 'nurse', extraSetupMinEstimate: 10,
    });
    expect(r.patientReply).toMatch(/nurse/);
  });

  it('applies §8.2 exam context: implant is not a blocker for CT; contrast allergy blocks only contrast exams', () => {
    expect(fallbackTriageStub(input('I have a pacemaker', { modality: 'CT' })).concerns[0].severity).toBe('needs_action');
    expect(fallbackTriageStub(input('I got hives from dye')).concerns[0]).toMatchObject({ category: 'contrast_allergy', severity: 'info' });
    expect(fallbackTriageStub(input('I got hives from dye', { exam: { name: 'CT chest', contrast: true } })).concerns[0])
      .toMatchObject({ category: 'contrast_allergy', severity: 'blocker', ownerRole: 'radiologist' });
  });

  it('maps chips 1:1 to categories and falls back to "other"', () => {
    const r = fallbackTriageStub(input('', { chips: ['logistics', 'mobility_transfer'] }));
    expect(r.concerns.map((c) => c.category)).toEqual(['mobility_transfer', 'logistics']);
    expect(r.englishText).toBe('Parking or directions, Need help moving');   // chip labels, in the order tapped
    expect(fallbackTriageStub(input('Hello there')).concerns.map((c) => c.category)).toEqual(['other']);
  });

  it('flags emergencies in English and Spanish', () => {
    expect(fallbackTriageStub(input("I have chest pain and can't breathe")).emergency).toBe(true);
    expect(fallbackTriageStub(input('Tengo dolor de pecho', { language: 'es' })).emergency).toBe(true);
    expect(fallbackTriageStub(input('My knee hurts')).emergency).toBe(false);
  });

  it('matches keywords at word starts only ("great" is not "eat")', () => {
    expect(fallbackTriageStub(input('Great, thanks')).concerns[0].category).toBe('other');
  });

  it('always returns a value valid under TriageResultSchema, with a reply of 60 words or fewer', () => {
    const texts = [ELENA_TEXT, MARCUS_TEXT, '', 'x'.repeat(600), 'pregnant, metal, kidney, wheelchair, interpreter, parking, fasting, pain, sedation, allergy, pacemaker, panic'];
    for (const text of texts) {
      const r = fallbackTriageStub(input(text, { chips: text ? [] : [...CONCERN_CATEGORIES] }));
      expect(TriageResultSchema.safeParse(r).success).toBe(true);
    }
    for (const language of ['en', 'es']) {
      const all = fallbackTriageStub(input('', { language, chips: [...CONCERN_CATEGORIES] }));
      expect(all.patientReply.trim().split(/\s+/).length).toBeLessThanOrEqual(60);
    }
  });
});

describe('safeTriage', () => {
  it('routes to the nurse when the triage function throws or returns junk', () => {
    const boom = () => { throw new Error('boom'); };
    const junk = () => ({ nope: true }) as never;
    for (const fn of [boom, junk]) {
      const r = safeTriage(input('anything'), fn);
      expect(r.concerns).toEqual([expect.objectContaining({ category: 'other', ownerRole: 'nurse' })]);
    }
  });
});
