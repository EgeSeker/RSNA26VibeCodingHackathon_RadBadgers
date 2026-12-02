import { describe, expect, it } from 'vitest';
import { inputNumbers, isGrounded, ungroundedNumbers, writtenNumbers } from './grounding';

describe('writtenNumbers', () => {
  it('reads plain, decimal, comma-grouped, dollar and percent numbers', () => {
    expect(writtenNumbers('Saved 9.0 kWh ($1.17), 1,498.7 kWh this week, 83% capture, 7 days')).toEqual([
      { raw: '9.0', value: 9, decimals: 1 },
      { raw: '1.17', value: 1.17, decimals: 2 },
      { raw: '1,498.7', value: 1498.7, decimals: 1 },
      { raw: '83', value: 83, decimals: 0 },
      { raw: '7', value: 7, decimals: 0 },
    ]);
  });

  it('does not read digits inside names like CO2, MR-2 or T6', () => {
    expect(writtenNumbers('kg CO2 on MR-2 and CT-ED, golden test T6')).toEqual([]);
  });

  it('reads a range as two numbers', () => {
    expect(writtenNumbers('cut 25–33%').map((w) => w.value)).toEqual([25, 33]);
  });
});

describe('grounding', () => {
  const input = { today: { kwh: 9.03, usd: 1.1739 }, week: { kwh: 1498.712, ratePct: 83, days: 7 }, scanners: [{ id: 'MR-2', kwh: 537.68 }] };

  it('collects every number in nested input, ignoring strings', () => {
    expect(inputNumbers(input).sort((a, b) => a - b)).toEqual([1.1739, 7, 9.03, 83, 537.68, 1498.712]);
  });

  it('accepts numbers that match an input value at the precision written', () => {
    expect(ungroundedNumbers('Saved 9.0 kWh, about $1.17. This week 1,498.7 kWh over 7 days; MR-2 saved 537.68 kWh.', input)).toEqual([]);
    expect(ungroundedNumbers('About 9 kWh today and 1,499 kWh this week.', input)).toEqual([]);
  });

  it('flags a number the input does not contain, or one rounded the wrong way', () => {
    expect(ungroundedNumbers('Saved 12 kWh and 9.1 kWh.', input)).toEqual(['12', '9.1']);
    expect(isGrounded(['Saved 9.0 kWh.', 'Capture 90%.'], input)).toBe(false);
    expect(isGrounded(['Saved 9.0 kWh.', 'Capture 83%.'], input)).toBe(true);
  });
});
