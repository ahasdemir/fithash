import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TIMEZONE,
  dateToFatSecretDay,
  fatSecretDayToDate,
  formatLocalDate,
  parseCalendarDate,
} from '../src/date.js';

describe('date conversion (Europe/Istanbul local day <-> FatSecret epoch day)', () => {
  it('defaults timezone to Europe/Istanbul', () => {
    assert.equal(DEFAULT_TIMEZONE, 'Europe/Istanbul');
  });

  it('converts canonical YYYY-MM-DD dates to days since 1970-01-01', () => {
    assert.equal(dateToFatSecretDay('1970-01-01'), 0);
    assert.equal(dateToFatSecretDay('1970-01-02'), 1);
    assert.equal(dateToFatSecretDay('2024-02-29'), 19782);
    assert.equal(dateToFatSecretDay('2026-04-17'), 20560);
    assert.equal(dateToFatSecretDay('2026-11-28'), 20785);
  });

  it('uses Europe/Istanbul (UTC+3) local calendar day for Date instants near midnight', () => {
    // 2026-04-16T20:59:59Z is 2026-04-16 23:59:59 in Istanbul
    const justBeforeIstanbulMidnight = new Date('2026-04-16T20:59:59Z');
    assert.equal(formatLocalDate(justBeforeIstanbulMidnight), '2026-04-16');
    assert.equal(dateToFatSecretDay(justBeforeIstanbulMidnight), 20559);

    // 2026-04-16T21:00:00Z is 2026-04-17 00:00:00 in Istanbul
    const atIstanbulMidnight = new Date('2026-04-16T21:00:00Z');
    assert.equal(formatLocalDate(atIstanbulMidnight), '2026-04-17');
    assert.equal(dateToFatSecretDay(atIstanbulMidnight), 20560);

    // 2026-04-16T22:30:00Z is 2026-04-17 01:30:00 in Istanbul (not 2026-04-16 UTC!)
    const afterMidnightUtc = new Date('2026-04-16T22:30:00Z');
    assert.equal(formatLocalDate(afterMidnightUtc), '2026-04-17');
    assert.equal(dateToFatSecretDay(afterMidnightUtc), dateToFatSecretDay('2026-04-17'));
  });

  it('round-trips epoch days back to YYYY-MM-DD', () => {
    for (const dateStr of ['1970-01-01', '2000-02-29', '2024-02-29', '2026-04-17', '2026-11-28']) {
      const epochDay = dateToFatSecretDay(dateStr);
      assert.equal(fatSecretDayToDate(epochDay), dateStr);
    }
  });

  it('rejects invalid or non-existent calendar dates', () => {
    assert.throws(() => parseCalendarDate('2026-02-29'), RangeError);
    assert.throws(() => parseCalendarDate('2026-13-01'), RangeError);
    assert.throws(() => parseCalendarDate('2026-4-5'), RangeError);
    assert.throws(() => parseCalendarDate('not-a-date'), RangeError);
    assert.throws(() => dateToFatSecretDay(new Date('invalid')), RangeError);
    assert.throws(() => fatSecretDayToDate(20.5), RangeError);
  });
});
