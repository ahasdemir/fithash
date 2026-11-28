/**
 * Local-day epoch conversion utilities for FatSecret's diary API.
 *
 * FatSecret's `date` (`date_int`) parameter is an integer count of calendar days
 * since 1970-01-01 in the user's LOCAL calendar day (`Europe/Istanbul`), never UTC.
 *
 * Example: `2026-04-16T22:30:00Z` is `2026-04-17 01:30` in `Europe/Istanbul` (UTC+3),
 * so its FatSecret epoch day must correspond to `2026-04-17`, not `2026-04-16`.
 */

export const DEFAULT_TIMEZONE = 'Europe/Istanbul';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Strictly parses and validates a `YYYY-MM-DD` calendar date string.
 * Rejects non-existent dates like `2026-02-29` or `2026-13-01`.
 */
export function parseCalendarDate(dateStr: string): CalendarDateParts {
  const trimmed = dateStr.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid date "${dateStr}". Expected YYYY-MM-DD.`);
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
 * (defaults to `Europe/Istanbul`).
 */
export function getLocalDateParts(
  date: Date,
  timeZone: string = DEFAULT_TIMEZONE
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
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);

  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error(`Failed to resolve calendar parts for timezone "${timeZone}".`);
  }

  return { year, month, day };
}

/**
 * Formats a `Date` instant or `YYYY-MM-DD` string into canonical local `YYYY-MM-DD`.
 */
export function formatLocalDate(
  input: Date | string = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): string {
  const { year, month, day } =
    typeof input === 'string' ? parseCalendarDate(input) : getLocalDateParts(input, timeZone);

  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Converts a local calendar date (`YYYY-MM-DD`) or `Date` instant into FatSecret's
 * integer `date` parameter (days since 1970-01-01 in `timeZone`, default `Europe/Istanbul`).
 *
 * Once local `(year, month, day)` is resolved in `timeZone`, `Date.UTC` is used strictly
 * as a DST-free Gregorian calendar day counter from `1970-01-01`.
 */
export function dateToFatSecretDay(
  input: Date | string,
  timeZone: string = DEFAULT_TIMEZONE
): number {
  const { year, month, day } =
    typeof input === 'string' ? parseCalendarDate(input) : getLocalDateParts(input, timeZone);

  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

/**
 * Converts a FatSecret epoch day integer back to a `YYYY-MM-DD` calendar date string.
 */
export function fatSecretDayToDate(epochDay: number): string {
  if (!Number.isInteger(epochDay)) {
    throw new RangeError(`Expected integer epochDay, received ${String(epochDay)}.`);
  }

  const utcDate = new Date(epochDay * MS_PER_DAY);
  const year = utcDate.getUTCFullYear();
  const month = utcDate.getUTCMonth() + 1;
  const day = utcDate.getUTCDate();

  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}
