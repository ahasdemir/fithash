import { describe, it, expect } from 'vitest';
import {
  dateToEpochDay,
  epochDayToDate,
  formatLocalDate,
  getDefaultMealForLocalTime,
  getTodayDateString,
  getYesterdayDateString,
} from '../src/services/fatsecret/date';

describe('FatSecret local-day date conversion (Europe/Istanbul)', () => {
  it('maps Unix epoch origin 1970-01-01 to 0 and adjacent days accurately', () => {
    expect(dateToEpochDay('1970-01-01')).toBe(0);
    expect(dateToEpochDay('1970-01-02')).toBe(1);
    expect(dateToEpochDay('1969-12-31')).toBe(-1);

    expect(epochDayToDate(0)).toBe('1970-01-01');
    expect(epochDayToDate(1)).toBe('1970-01-02');
    expect(epochDayToDate(-1)).toBe('1969-12-31');
  });

  it('uses Europe/Istanbul local day (UTC+3), NEVER UTC, around midnight boundaries', () => {
    // 2026-04-16T20:59:59Z is 2026-04-16 23:59:59 in Europe/Istanbul
    const justBeforeIstanbulMidnight = new Date('2026-04-16T20:59:59.000Z');
    // 2026-04-16T21:00:00Z is 2026-04-17 00:00:00 in Europe/Istanbul (still April 16 in UTC!)
    const atIstanbulMidnight = new Date('2026-04-16T21:00:00.000Z');
    // 2026-04-16T22:30:00Z is 2026-04-17 01:30:00 in Europe/Istanbul
    const earlyMorningIstanbul = new Date('2026-04-16T22:30:00.000Z');

    expect(formatLocalDate(justBeforeIstanbulMidnight)).toBe('2026-04-16');
    expect(formatLocalDate(atIstanbulMidnight)).toBe('2026-04-17');
    expect(formatLocalDate(earlyMorningIstanbul)).toBe('2026-04-17');

    const day16 = dateToEpochDay('2026-04-16');
    const day17 = dateToEpochDay('2026-04-17');
    expect(day17 - day16).toBe(1);

    expect(dateToEpochDay(justBeforeIstanbulMidnight)).toBe(day16);
    expect(dateToEpochDay(atIstanbulMidnight)).toBe(day17);
    expect(dateToEpochDay(earlyMorningIstanbul)).toBe(day17);

    // Confirm this genuinely differs from naive UTC floor math
    const naiveUtcEpochDay = Math.floor(earlyMorningIstanbul.getTime() / 86_400_000);
    expect(naiveUtcEpochDay).toBe(day16);
    expect(dateToEpochDay(earlyMorningIstanbul)).toBe(naiveUtcEpochDay + 1);
  });

  it('handles leap years and century boundaries accurately', () => {
    const feb28 = dateToEpochDay('2024-02-28');
    const feb29 = dateToEpochDay('2024-02-29');
    const mar01 = dateToEpochDay('2024-03-01');

    expect(feb29 - feb28).toBe(1);
    expect(mar01 - feb29).toBe(1);
    expect(epochDayToDate(feb29)).toBe('2024-02-29');
    expect(epochDayToDate(mar01)).toBe('2024-03-01');

    // 2025 is not a leap year
    expect(dateToEpochDay('2025-03-01') - dateToEpochDay('2025-02-28')).toBe(1);
  });

  it('round-trips cleanly between date strings and epoch days', () => {
    const sampleDates = [
      '1970-01-01',
      '2000-02-29',
      '2024-12-31',
      '2025-01-01',
      '2026-11-28',
    ];

    for (const dateStr of sampleDates) {
      const epochDay = dateToEpochDay(dateStr);
      expect(epochDayToDate(epochDay)).toBe(dateStr);
    }

    // 2026-11-28 is 20785 days after 1970-01-01
    expect(dateToEpochDay('2026-11-28')).toBe(20785);
    expect(epochDayToDate(20785)).toBe('2026-11-28');
  });

  it('returns today string in Europe/Istanbul from getTodayDateString', () => {
    // 2026-11-27T21:30:00Z is 2026-11-28 00:30 in Istanbul
    const instant = new Date('2026-11-27T21:30:00.000Z');
    expect(getTodayDateString(instant)).toBe('2026-11-28');
  });

  it('computes yesterday date and default meal (before 15:00 Istanbul -> Lunch, >= 15:00 -> Dinner)', () => {
    expect(getYesterdayDateString('2026-03-01')).toBe('2026-02-28');
    expect(getYesterdayDateString('2024-03-01')).toBe('2024-02-29');

    // 11:59 UTC = 14:59 Europe/Istanbul -> Lunch
    expect(getDefaultMealForLocalTime(new Date('2026-11-28T11:59:00.000Z'))).toBe('Lunch');
    // 06:00 UTC = 09:00 Europe/Istanbul -> Lunch
    expect(getDefaultMealForLocalTime(new Date('2026-11-28T06:00:00.000Z'))).toBe('Lunch');
    // 12:00 UTC = 15:00 Europe/Istanbul -> Dinner
    expect(getDefaultMealForLocalTime(new Date('2026-11-28T12:00:00.000Z'))).toBe('Dinner');
    // 17:30 UTC = 20:30 Europe/Istanbul -> Dinner
    expect(getDefaultMealForLocalTime(new Date('2026-11-28T17:30:00.000Z'))).toBe('Dinner');
  });

  it('rejects malformed or non-existent calendar dates and non-integer epoch days', () => {
    expect(() => dateToEpochDay('2026-02-30')).toThrow(RangeError);
    expect(() => dateToEpochDay('2025-02-29')).toThrow(RangeError);
    expect(() => dateToEpochDay('2026/04/17')).toThrow(RangeError);
    expect(() => dateToEpochDay(new Date('invalid'))).toThrow(RangeError);

    expect(() => epochDayToDate(Number.NaN)).toThrow(RangeError);
    expect(() => epochDayToDate(20785.5)).toThrow(RangeError);
    expect(() => epochDayToDate(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
