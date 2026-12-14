/**
 * Local-day epoch conversion utilities for FatSecret's diary API.
 *
 * FatSecret identifies each diary day as an integer count of calendar days
 * since 1970-01-01 in the user's LOCAL calendar day (default: Europe/Istanbul),
 * NEVER UTC.
 *
 * Example: 2026-04-16T22:30:00Z is 2026-04-17 01:30 in Europe/Istanbul (UTC+3),
 * so its FatSecret epoch day must be the day for 2026-04-17, not 2026-04-16.
 */

import { FATSECRET_TIMEZONE } from '../../constants/fatsecret';
import { pick } from '../../i18n/core';
import { getMonthsShort } from '../../i18n/domain';
import { MealType } from './types';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

export interface LocalTimeParts {
  hour: number; // 0-23
  minute: number; // 0-59
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Parses and validates a local calendar date string (`YYYY-MM-DD`).
 */
export function parseCalendarDateString(dateStr: string): CalendarDateParts {
  const match = ISO_DATE_RE.exec(dateStr.trim());
  if (!match) {
    throw new RangeError(`Invalid date string "${dateStr}". Expected YYYY-MM-DD.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`Non-existent calendar date "${dateStr}".`);
  }

  return { year, month, day };
}

/**
 * Extracts `{ year, month, day }` for a `Date` instant in the given IANA timezone
 * (defaulting to `Europe/Istanbul`).
 */
export function getLocalDateParts(
  date: Date,
  timeZone: string = FATSECRET_TIMEZONE
): CalendarDateParts {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid Date instance.');
  }

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const parts = formatter.formatToParts(date);
  const year = Number(parts.find(p => p.type === 'year')?.value);
  const month = Number(parts.find(p => p.type === 'month')?.value);
  const day = Number(parts.find(p => p.type === 'day')?.value);

  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error(`Failed to resolve calendar parts for timezone "${timeZone}".`);
  }

  return { year, month, day };
}

/**
 * Extracts `{ hour, minute }` (24h clock) for a `Date` instant in the given IANA timezone
 * (defaulting to `Europe/Istanbul`).
 */
export function getLocalTimeParts(
  date: Date = new Date(),
  timeZone: string = FATSECRET_TIMEZONE
): LocalTimeParts {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid Date instance.');
  }

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  const rawHour = Number(parts.find(p => p.type === 'hour')?.value);
  const minute = Number(parts.find(p => p.type === 'minute')?.value);
  const hour = rawHour === 24 ? 0 : rawHour;

  if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new Error(`Failed to resolve time parts for timezone "${timeZone}".`);
  }

  return { hour, minute };
}

/**
 * Formats a `Date` or `YYYY-MM-DD` string into a canonical local `YYYY-MM-DD` string.
 */
export function formatLocalDate(
  input: Date | string = new Date(),
  timeZone: string = FATSECRET_TIMEZONE
): string {
  const { year, month, day } =
    typeof input === 'string'
      ? parseCalendarDateString(input)
      : getLocalDateParts(input, timeZone);

  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Convenience helper returning today's `YYYY-MM-DD` string in `Europe/Istanbul`.
 */
export function getTodayDateString(
  now: Date = new Date(),
  timeZone: string = FATSECRET_TIMEZONE
): string {
  return formatLocalDate(now, timeZone);
}

/**
 * Returns the previous calendar day (`YYYY-MM-DD`) relative to a `Date` or `YYYY-MM-DD` string
 * in `Europe/Istanbul`.
 */
export function getYesterdayDateString(
  todayOrNow: Date | string = new Date(),
  timeZone: string = FATSECRET_TIMEZONE
): string {
  const epochDay = dateToEpochDay(todayOrNow, timeZone);
  return epochDayToDate(epochDay - 1);
}

/**
 * Shifts a local calendar date (`YYYY-MM-DD`) by a number of days.
 * Negative values move into the past. DST-safe because it operates on epoch days.
 */
export function shiftLocalDate(
  date: string,
  days: number,
  timeZone: string = FATSECRET_TIMEZONE
): string {
  const step = Number.isFinite(days) ? Math.trunc(days) : 0;
  return epochDayToDate(dateToEpochDay(date, timeZone) + step);
}

export const TURKISH_SHORT_MONTHS = [
  'Oca',
  'Şub',
  'Mar',
  'Nis',
  'May',
  'Haz',
  'Tem',
  'Ağu',
  'Eyl',
  'Eki',
  'Kas',
  'Ara',
] as const;

/**
 * Formats a `YYYY-MM-DD` date as a compact localized day label, e.g. `"29 Kas"` / `"29 Nov"`.
 */
export function formatDayMonthLabel(date: string): string {
  const { month, day } = parseCalendarDateString(date);
  const months = getMonthsShort();
  const monthLabel = months[month - 1] ?? '';
  return `${day} ${monthLabel}`.trim();
}

export interface DayStepperLabel {
  /** `Bugün`/`Today`, `Dün`/`Yesterday`, `Yarın`/`Tomorrow`, or the short date (`29 Kas` / `29 Nov`). */
  label: string;
  /** Full date for the accessibility label. */
  dateLabel: string;
  isToday: boolean;
  isPast: boolean;
  isFuture: boolean;
}

/**
 * Derives the header label for the nutrition date stepper.
 */
export function describeDayStepperLabel(date: string, todayDate: string): DayStepperLabel {
  const delta = dateToEpochDay(date) - dateToEpochDay(todayDate);
  const short = formatDayMonthLabel(date);
  const label =
    delta === 0
      ? pick('Bugün', 'Today')
      : delta === -1
      ? pick('Dün', 'Yesterday')
      : delta === 1
      ? pick('Yarın', 'Tomorrow')
      : short;
  return {
    label,
    dateLabel: short,
    isToday: delta === 0,
    isPast: delta < 0,
    isFuture: delta > 0,
  };
}

/**
 * Builds the 6x7 calendar grid (Monday-first) used by the lightweight date picker.
 * Each cell is a `YYYY-MM-DD` string; `null` pads the first week.
 */
export function buildMonthCalendarGrid(
  year: number,
  month: number
): Array<string | null> {
  const firstEpoch = dateToEpochDay(`${year}-${String(month).padStart(2, '0')}-01`);
  // 1970-01-01 was a Thursday; with Monday=0 the epoch day 0 lands on index 3.
  const firstWeekday = (((firstEpoch % 7) + 3) % 7 + 7) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const cells: Array<string | null> = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/**
 * Default meal target based on `Europe/Istanbul` local time:
 * - Before 15:00 -> `Lunch` (Öğle)
 * - 15:00 and after -> `Dinner` (Akşam)
 *
 * Manual override pills are always visible in both the composer and confirm sheet.
 */
export function getDefaultMealForLocalTime(
  now: Date = new Date(),
  timeZone: string = FATSECRET_TIMEZONE
): MealType {
  const { hour } = getLocalTimeParts(now, timeZone);
  return hour < 15 ? 'Lunch' : 'Dinner';
}

/**
 * Formats `HH:MM` in `Europe/Istanbul` for subtle sync timestamps.
 */
export function formatLocalTimeHM(
  date: Date = new Date(),
  timeZone: string = FATSECRET_TIMEZONE
): string {
  const { hour, minute } = getLocalTimeParts(date, timeZone);
  return `${pad2(hour)}:${pad2(minute)}`;
}

/**
 * Converts a local calendar date (`YYYY-MM-DD`) or `Date` instant into FatSecret's
 * epoch day (days since 1970-01-01 in the user's local timezone, default `Europe/Istanbul`).
 *
 * Once the local `(year, month, day)` triplet is resolved in `timeZone`, `Date.UTC`
 * is used strictly as a DST-free Gregorian day counter from 1970-01-01.
 */
export function dateToEpochDay(
  input: Date | string,
  timeZone: string = FATSECRET_TIMEZONE
): number {
  const { year, month, day } =
    typeof input === 'string'
      ? parseCalendarDateString(input)
      : getLocalDateParts(input, timeZone);

  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

/**
 * Converts a FatSecret epoch day integer back to a local calendar `YYYY-MM-DD` string.
 *
 * Pure Gregorian calendar arithmetic from 1970-01-01, independent of the host
 * machine's UTC offset.
 */
export function epochDayToDate(epochDay: number): string {
  if (!Number.isInteger(epochDay)) {
    throw new RangeError(`Expected integer epochDay, received ${String(epochDay)}.`);
  }

  const utcCalendar = new Date(epochDay * MS_PER_DAY);
  const year = utcCalendar.getUTCFullYear();
  const month = utcCalendar.getUTCMonth() + 1;
  const day = utcCalendar.getUTCDate();

  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

function getLocalWallClockAsUtcMs(instantMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(instantMs));
  const year = Number(parts.find(p => p.type === 'year')?.value);
  const month = Number(parts.find(p => p.type === 'month')?.value);
  const day = Number(parts.find(p => p.type === 'day')?.value);
  const rawHour = Number(parts.find(p => p.type === 'hour')?.value);
  const minute = Number(parts.find(p => p.type === 'minute')?.value);
  const second = Number(parts.find(p => p.type === 'second')?.value);
  const hour = rawHour === 24 ? 0 : rawHour;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/**
 * Returns the exact UTC epoch millisecond timestamp representing the end of the given
 * local calendar day in `timeZone` (i.e. `00:00:00.000` of the following local calendar day).
 *
 * Used by `nutritionStore` so a past day cached mid-day (before midnight in `timeZone`)
 * is never treated as final after the calendar rolls over.
 */
export function getEndOfLocalDayMs(
  input: Date | string,
  timeZone: string = FATSECRET_TIMEZONE
): number {
  const nextDayStr = epochDayToDate(dateToEpochDay(input, timeZone) + 1);
  const { year, month, day } = parseCalendarDateString(nextDayStr);
  const targetWallUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0);

  let utcMs = targetWallUtcMs;
  for (let i = 0; i < 2; i++) {
    const localAtGuess = getLocalWallClockAsUtcMs(utcMs, timeZone);
    const offsetMs = localAtGuess - utcMs;
    utcMs = targetWallUtcMs - offsetMs;
  }
  return utcMs;
}
