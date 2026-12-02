import { describe, expect, it } from 'vitest';
import {
  inputNumbers, inputTimes, isGrounded, isGroundedWithTimes, ungroundedNumbers, ungroundedTimesAndNumbers, writtenNumbers, writtenTimes,
} from './grounding';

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

describe('clock times (the day brief)', () => {
  const input = { now: '6:30 AM', naps: [{ napStart: '12:22 PM', readyAt: '1:55 PM', projectedKwh: 10.5, wakeMin: 20 }] };

  it('reads 12-hour times with or without AM/PM, and not ratios or decimals', () => {
    expect(writtenTimes('From 12:22 PM to 1:55pm, then 6:30 a.m. and 1:35')).toEqual([
      { raw: '12:22 PM', hm: '12:22', ampm: 'PM' },
      { raw: '1:55pm', hm: '1:55', ampm: 'PM' },
      { raw: '6:30 a.m.', hm: '6:30', ampm: 'AM' },
      { raw: '1:35', hm: '1:35' },
    ]);
    expect(writtenTimes('ratio 3:1, 10.5 kWh, 13:45, 1:555')).toEqual([]);
    expect([...inputTimes(input)].sort()).toEqual(['12:22 PM', '1:55 PM', '6:30 AM']);
  });

  it('grounds a time only when the input writes the same time', () => {
    expect(ungroundedTimesAndNumbers('Standby from 12:22 PM, ready 1:55 PM, about 10.5 kWh.', input)).toEqual([]);
    expect(ungroundedTimesAndNumbers('Ready 1:55 AM.', input)).toEqual(['1:55 AM']);
    expect(ungroundedTimesAndNumbers('Ready 2:05 PM.', input)).toEqual(['2:05 PM']);
    expect(ungroundedTimesAndNumbers('Ready by 1:55.', input)).toEqual([]);
    // Without the time check, "12:22" would be the numbers 12 and 22, which the input does not hold.
    expect(ungroundedNumbers('Standby from 12:22 PM.', input)).toEqual(['12', '22']);
  });

  it('never grounds a 24-hour time, and refuses every time when the input has none', () => {
    expect(ungroundedTimesAndNumbers('Ready at 13:55.', input)).toEqual(['13:55']);
    // The weekly summary's input holds numbers only: "4:00" is a made-up time, not the numbers 4 and 0.
    const numbersOnly = { slotsRescued: 4, usdPerKwh: 0.13 };
    expect(isGrounded(['Review the cards at 4:00 on Friday.'], numbersOnly)).toBe(true);
    expect(ungroundedTimesAndNumbers('Review the cards at 4:00 on Friday.', numbersOnly)).toEqual(['4:00']);
    expect(ungroundedTimesAndNumbers('Review the cards at 16:00.', numbersOnly)).toEqual(['16:00']);
    expect(ungroundedTimesAndNumbers('4 slots rescued, on MR-1: 0.13 per kWh.', numbersOnly)).toEqual([]);
  });

  it('still checks the other numbers in the text', () => {
    expect(ungroundedTimesAndNumbers('Standby from 12:22 PM saves 11.0 kWh, wake takes 20 min.', input)).toEqual(['11.0']);
    expect(isGroundedWithTimes(['At 6:30 AM: wake takes 20 min.', 'Ready 1:55 PM.'], input)).toBe(true);
    expect(isGroundedWithTimes(['At 6:30 AM: wake takes 25 min.'], input)).toBe(false);
  });
});
