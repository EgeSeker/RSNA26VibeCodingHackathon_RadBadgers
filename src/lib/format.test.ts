import { describe, expect, it } from 'vitest';
import {
  addDays, addMinutes, atLocal, fmtDuration, fmtKgCo2, fmtKwh, fmtTime, fmtUsd, localDate, localHHmm,
  minutesBetween, toZonedISO,
} from './format';

const TZ = 'America/Chicago';

describe('time zone helpers', () => {
  it('builds local ISO times with the Chicago winter offset', () => {
    expect(atLocal('2026-12-01', '10:30', TZ)).toBe('2026-12-01T10:30:00-06:00');
    expect(atLocal('2026-12-01', '00:00', TZ)).toBe('2026-12-01T00:00:00-06:00');
    expect(atLocal('2026-12-01', '24:00', TZ)).toBe('2026-12-02T00:00:00-06:00');
  });

  it('handles daylight saving time', () => {
    expect(atLocal('2026-07-01', '10:30', TZ)).toBe('2026-07-01T10:30:00-05:00');
    expect(addMinutes('2026-03-08T01:30:00-06:00', 60, TZ)).toBe('2026-03-08T03:30:00-05:00');
  });

  it('adds minutes across midnight and keeps the offset', () => {
    expect(addMinutes('2026-12-01T19:02:00-06:00', 688, TZ)).toBe('2026-12-02T06:30:00-06:00');
    expect(addMinutes('2026-12-01T14:10:00-06:00', -25, TZ)).toBe('2026-12-01T13:45:00-06:00');
  });

  it('converts UTC input to local', () => {
    expect(toZonedISO(Date.parse('2026-12-01T20:10:00Z'), TZ)).toBe('2026-12-01T14:10:00-06:00');
  });

  it('measures minutes between times with different offsets', () => {
    expect(minutesBetween('2026-12-01T12:22:00-06:00', '2026-12-01T13:35:00-06:00')).toBe(73);
    expect(minutesBetween('2026-12-01T18:22:00Z', '2026-12-01T13:35:00-06:00')).toBe(73);
  });

  it('reads local date and wall time', () => {
    expect(localDate('2026-12-02T05:30:00Z', TZ)).toBe('2026-12-01');
    expect(localHHmm('2026-12-01T20:10:00Z', TZ)).toBe('14:10');
    expect(addDays('2026-12-01', -7)).toBe('2026-11-24');
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
  });
});

describe('display formats (§13)', () => {
  it('formats times as h:mm a with a plain space', () => {
    expect(fmtTime('2026-12-01T14:10:00-06:00', TZ)).toBe('2:10 PM');
    expect(fmtTime('2026-12-01T06:30:00-06:00', TZ)).toBe('6:30 AM');
    expect(fmtTime('2026-12-01T12:00:00-06:00', TZ)).toBe('12:00 PM');
  });

  it('formats durations', () => {
    expect(fmtDuration(45)).toBe('45 min');
    expect(fmtDuration(130)).toBe('2 h 10 min');
    expect(fmtDuration(120)).toBe('2 h');
  });

  it('formats the T2 card line', () => {
    // Saves about 9.0 kWh · $1.17 · 3.6 kg CO2 (CLAUDE.md §7.6)
    const kwh = 9.03;
    expect(fmtKwh(kwh)).toBe('9.0 kWh');
    expect(fmtUsd(kwh * 0.13)).toBe('$1.17');
    expect(fmtKgCo2(kwh * 0.394)).toBe('3.6 kg CO2');
    expect(fmtKwh(kwh, 2)).toBe('9.03 kWh');
  });
});
