import { describe, expect, it } from 'vitest';
import { clearanceProblem, hypeProblem, mriOffProblem, wordingProblem } from './text-guards';

describe('MRI wording (rule 4: the magnet is always on)', () => {
  it.each([
    'Turn MR-2 off over lunch.', 'The MRI is off until 1:55 PM.', 'Switch the MRI off at night.',
    'MR-1 shuts down overnight.', 'Power down MR-3 after the last exam.', 'MR-2 goes off at 7:00 PM.',
  ])('rejects "%s"', (text) => {
    expect(mriOffProblem(text)).toMatch(/says an MRI is off/);
  });

  it.each([
    'MR-2 rests in standby from 12:22 PM; the magnet stays on.', 'MR-1 goes into eco at 12:01 PM.',
    'CT-1 goes to shutdown over lunch.', 'CT-2 is off the list today.', 'MR-2 nap is offered at 12:20 PM.',
  ])('accepts "%s"', (text) => {
    expect(mriOffProblem(text)).toBeUndefined();
  });

  it('checks each sentence on its own: a CT shutdown next to an MRI sentence is fine', () => {
    expect(mriOffProblem('MR-2 rests in standby. CT-1 goes to shutdown.')).toBeUndefined();
  });

  it('refuses "off" wording that does not name a CT: a pronoun can mean the MRI', () => {
    expect(mriOffProblem('MR-2 rests over lunch. It is off until the afternoon scan.')).toMatch(/is off without naming a CT/);
    expect(mriOffProblem('It is off until 1:55 PM.')).toBeDefined();          // a brief line after a line about MR-2
    expect(mriOffProblem('They shut down overnight.')).toBeDefined();
    expect(mriOffProblem('MR-1 and CT-1 are off until noon.')).toMatch(/says an MRI is off/);   // names an MRI too
    expect(mriOffProblem('MR-1 rests in eco; CT-1 is off until noon.')).toBeUndefined();       // that sentence is about the CT
    expect(mriOffProblem('CT-1 goes to shutdown over lunch. It is off until 1 PM.')).toBeDefined();
    expect(mriOffProblem('MR-2 rests in standby; the magnet stays on. It wakes at 1:35 PM.')).toBeUndefined();
    expect(mriOffProblem('Another 12.3 kWh was offered but not taken.')).toBeUndefined();
  });
});

describe('clearance (rule 5) and tone (§13)', () => {
  it('flags clearance wording', () => {
    expect(clearanceProblem('Her pacemaker is safe for MRI.')).toBeDefined();
    expect(clearanceProblem('He is cleared for the scan.')).toBeDefined();
    expect(clearanceProblem('Approved for contrast.')).toBeDefined();
    expect(clearanceProblem('A radiologist reviews the device before the scan.')).toBeUndefined();
  });

  it('flags hype and exclamation marks', () => {
    expect(hypeProblem('A huge win!')).toBeDefined();
    expect(hypeProblem('Savings were dramatically higher.')).toBeDefined();
    expect(hypeProblem('Savings were modest.')).toBeUndefined();
  });

  it('wordingProblem returns the first problem across texts', () => {
    expect(wordingProblem(['Plain line.', 'Turn MR-2 off.'])).toMatch(/MRI is off/);
    expect(wordingProblem(['Plain line.', 'Another plain line.'])).toBeUndefined();
  });
});
