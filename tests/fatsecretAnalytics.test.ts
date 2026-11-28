import { describe, it, expect, vi, beforeEach } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ANALYTICS_CACHE_TTL_MS,
  DEFAULT_DAILY_KCAL_TARGET,
  computeMicronutrientThresholds7d,
  computeMacroSplit7d,
  computeNutritionAnalytics,
  computeRollingKcalTrend,
  computeTopFoods,
  evaluateFibreStatus,
  evaluateSodiumStatus,
  fetchNutritionWindow,
  getLastNDates,
  readCachedNutritionWindow,
} from '../src/services/fatsecret/analytics';
import { mapDiaryResponse } from '../src/services/fatsecret/client';
import { dateToEpochDay } from '../src/services/fatsecret/date';
import type { DiaryDay, DiaryEntry } from '../src/services/fatsecret/types';

function makeEntry(overrides: Partial<DiaryEntry> = {}): DiaryEntry {
  return {
    entryId: overrides.entryId ?? 'e1',
    foodId: overrides.foodId ?? 'f1',
    name: overrides.name ?? 'Tavuk Göğsü',
    meal: overrides.meal ?? 'Lunch',
    servingDescription: overrides.servingDescription ?? '200 g',
    numberOfUnits: overrides.numberOfUnits ?? 200,
    calories: overrides.calories ?? 330,
    protein: overrides.protein ?? 62,
    carbs: overrides.carbs ?? 0,
    fat: overrides.fat ?? 7,
    ...(overrides.fiber !== undefined ? { fiber: overrides.fiber } : {}),
    ...(overrides.sodium !== undefined ? { sodium: overrides.sodium } : {}),
  };
}

function makeDay(
  date: string,
  entries: DiaryEntry[],
  totalsOverride?: Partial<DiaryDay['totals']>
): DiaryDay {
  const meals: DiaryDay['meals'] = {
    Breakfast: [],
    Lunch: [],
    Dinner: [],
    Other: [],
  };
  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  for (const entry of entries) {
    meals[entry.meal].push(entry);
    calories += entry.calories;
    protein += entry.protein;
    carbs += entry.carbs;
    fat += entry.fat;
  }

  return {
    date,
    epochDay: dateToEpochDay(date),
    entries,
    meals,
    totals: {
      calories: totalsOverride?.calories ?? Math.round(calories),
      protein: totalsOverride?.protein ?? Math.round(protein * 10) / 10,
      carbs: totalsOverride?.carbs ?? Math.round(carbs * 10) / 10,
      fat: totalsOverride?.fat ?? Math.round(fat * 10) / 10,
    },
  };
}

describe('getLastNDates', () => {
  it('returns 14 chronological local calendar dates crossing month and leap-day boundaries', () => {
    const dates = getLastNDates('2024-03-02', 14);
    expect(dates).toHaveLength(14);
    expect(dates[0]).toBe('2024-02-18');
    expect(dates[11]).toBe('2024-02-29');
    expect(dates[13]).toBe('2024-03-02');
  });
});

describe('computeRollingKcalTrend', () => {
  it('computes 7-day trailing rolling average kcal across 14 days', () => {
    const dates = getLastNDates('2026-11-28', 14);
    // Day 0..6: 1400 kcal, Day 7..13: 2100 kcal
    const daysByDate = new Map<string, DiaryDay>();
    dates.forEach((d, idx) => {
      const kcal = idx < 7 ? 1400 : 2100;
      daysByDate.set(d, makeDay(d, [makeEntry({ entryId: `e_${idx}`, calories: kcal })]));
    });

    const trend = computeRollingKcalTrend(dates, daysByDate, 7);
    expect(trend).toHaveLength(14);
    expect(trend[0]).toEqual({
      date: dates[0],
      dailyKcal: 1400,
      rollingAvgKcal: 1400,
      sampleDays: 1,
    });
    expect(trend[6]).toEqual({
      date: dates[6],
      dailyKcal: 1400,
      rollingAvgKcal: 1400,
      sampleDays: 7,
    });
    // Index 7 window = [1..7] => 6 days of 1400 + 1 day of 2100 = 10500 / 7 = 1500
    expect(trend[7].rollingAvgKcal).toBe(1500);
    // Index 13 window = [7..13] => 7 days of 2100
    expect(trend[13]).toEqual({
      date: dates[13],
      dailyKcal: 2100,
      rollingAvgKcal: 2100,
      sampleDays: 7,
    });
  });

  it('excludes missing/failed days and unlogged empty days from the rolling average denominator', () => {
    const dates = getLastNDates('2026-11-14', 7);
    const daysByDate = new Map<string, DiaryDay>();
    // Day 0: 1500, Day 1: missing (failed), Day 2: empty (0 entries), Day 3: 1700, Day 4..6: missing
    daysByDate.set(dates[0], makeDay(dates[0], [makeEntry({ calories: 1500 })]));
    daysByDate.set(dates[2], makeDay(dates[2], []));
    daysByDate.set(dates[3], makeDay(dates[3], [makeEntry({ calories: 1700 })]));

    const trend = computeRollingKcalTrend(dates, daysByDate, 7);
    expect(trend[0].rollingAvgKcal).toBe(1500);
    expect(trend[1].dailyKcal).toBeNull();
    expect(trend[1].rollingAvgKcal).toBe(1500);
    expect(trend[2].dailyKcal).toBeNull();
    expect(trend[2].rollingAvgKcal).toBe(1500);
    // Window [0..6] has two logged days: 1500 and 1700 -> avg 1600
    expect(trend[6].rollingAvgKcal).toBe(1600);
    expect(trend[6].sampleDays).toBe(2);
  });

  it('returns null rolling averages when no logged days exist', () => {
    const dates = getLastNDates('2026-11-14', 7);
    const trend = computeRollingKcalTrend(dates, new Map(), 7);
    expect(trend.every(pt => pt.rollingAvgKcal === null && pt.sampleDays === 0)).toBe(true);
  });
});

describe('computeMacroSplit7d', () => {
  it('calculates protein/carbs/fat as % of energy (4/4/9 kcal/g) and omits protein flag without bodyweight', () => {
    // 100g protein (400 kcal), 150g carbs (600 kcal), 111.11... -> use exact numbers:
    // 100g P (400), 100g C (400), 88.9g F (~800) => use 125g P (500), 125g C (500), 111.1 -> even cleaner:
    // 90g P (360 kcal = 20%), 180g C (720 kcal = 40%), 80g F (720 kcal = 40%) => total = 1800 kcal
    const days = [
      makeDay('2026-11-27', [
        makeEntry({ calories: 1800, protein: 90, carbs: 180, fat: 80 }),
      ]),
      makeDay('2026-11-28', [
        makeEntry({ calories: 1800, protein: 90, carbs: 180, fat: 80 }),
      ]),
    ];

    const macros = computeMacroSplit7d(days);
    expect(macros.hasData).toBe(true);
    expect(macros.avgProteinG).toBe(90);
    expect(macros.avgCarbsG).toBe(180);
    expect(macros.avgFatG).toBe(80);
    expect(macros.proteinPct).toBe(20);
    expect(macros.carbsPct).toBe(40);
    expect(macros.fatPct).toBe(40);
    // Bodyweight omitted -> never flag or invent a weight
    expect(macros.proteinPerKg).toBeNull();
    expect(macros.isProteinLow).toBe(false);
  });

  it('flags protein when bodyweight is supplied and 7-day average is below 1.2 g/kg', () => {
    const days = [
      makeDay('2026-11-28', [
        makeEntry({ calories: 1600, protein: 84, carbs: 180, fat: 60 }),
      ]),
    ];

    // 84 g / 80 kg = 1.05 g/kg -> below 1.2 -> flagged
    const low = computeMacroSplit7d(days, 80);
    expect(low.proteinPerKg).toBe(1.05);
    expect(low.isProteinLow).toBe(true);

    // 84 g / 70 kg = 1.20 g/kg -> meets threshold -> NOT flagged
    const exact = computeMacroSplit7d(days, 70);
    expect(exact.proteinPerKg).toBe(1.2);
    expect(exact.isProteinLow).toBe(false);

    // Invalid bodyweight (0 or negative) -> omit flag
    const invalid = computeMacroSplit7d(days, 0);
    expect(invalid.proteinPerKg).toBeNull();
    expect(invalid.isProteinLow).toBe(false);
  });

  it('returns empty macro summary when no logged days exist', () => {
    const empty = computeMacroSplit7d([makeDay('2026-11-28', [])], 75);
    expect(empty).toEqual({
      avgProteinG: 0,
      avgCarbsG: 0,
      avgFatG: 0,
      proteinPct: 0,
      carbsPct: 0,
      fatPct: 0,
      hasData: false,
      proteinPerKg: null,
      isProteinLow: false,
    });
  });
});

describe('threshold states (fibre 30 g & sodium 2300 mg)', () => {
  it('evaluates fibre status bands (green >= 30, amber >= 20, red < 20, none when null)', () => {
    expect(evaluateFibreStatus(null)).toBe('none');
    expect(evaluateFibreStatus(34)).toBe('green');
    expect(evaluateFibreStatus(30)).toBe('green');
    expect(evaluateFibreStatus(29.9)).toBe('amber');
    expect(evaluateFibreStatus(20)).toBe('amber');
    expect(evaluateFibreStatus(19.9)).toBe('red');
    expect(evaluateFibreStatus(0)).toBe('red');
  });

  it('evaluates sodium status bands (green <= 2300, amber <= 3000, red > 3000, none when null)', () => {
    expect(evaluateSodiumStatus(null)).toBe('none');
    expect(evaluateSodiumStatus(1800)).toBe('green');
    expect(evaluateSodiumStatus(2300)).toBe('green');
    expect(evaluateSodiumStatus(2301)).toBe('amber');
    expect(evaluateSodiumStatus(3000)).toBe('amber');
    expect(evaluateSodiumStatus(3001)).toBe('red');
  });

  it('computes 7-day averages only across days reporting fibre/sodium and returns none when omitted', () => {
    const daysWithMicros = [
      makeDay('2026-11-26', [
        makeEntry({ entryId: 'e1', fiber: 12, sodium: 900 }),
        makeEntry({ entryId: 'e2', fiber: 14, sodium: 1100 }),
      ]), // 26 g fibre, 2000 mg sodium
      makeDay('2026-11-27', [
        makeEntry({ entryId: 'e3', fiber: 34, sodium: 2600 }),
      ]), // 34 g fibre, 2600 mg sodium
      makeDay('2026-11-28', [
        makeEntry({ entryId: 'e4' }), // no fiber/sodium reported -> excluded from micro avg
      ]),
    ];

    const res = computeMicronutrientThresholds7d(daysWithMicros);
    expect(res.fibre7d).toEqual({
      avg: 30,
      target: 30,
      unit: 'g',
      status: 'green',
      sampleDays: 2,
    });
    expect(res.sodium7d).toEqual({
      avg: 2300,
      target: 2300,
      unit: 'mg',
      status: 'green',
      sampleDays: 2,
    });

    // When proxy omits micronutrients on all entries
    const noMicros = computeMicronutrientThresholds7d([
      makeDay('2026-11-28', [makeEntry({ entryId: 'e1' })]),
    ]);
    expect(noMicros.fibre7d.avg).toBeNull();
    expect(noMicros.fibre7d.status).toBe('none');
    expect(noMicros.sodium7d.avg).toBeNull();
    expect(noMicros.sodium7d.status).toBe('none');
  });
});

describe('computeTopFoods', () => {
  it('ranks top 5 foods by distinct calendar days eaten, not duplicate entries on the same day', () => {
    const days: DiaryDay[] = [
      makeDay('2026-11-24', [
        makeEntry({ entryId: '1', foodId: 'coffee', name: 'Filtre Kahve' }),
        makeEntry({ entryId: '2', foodId: 'coffee', name: 'Filtre Kahve' }),
        makeEntry({ entryId: '3', foodId: 'coffee', name: 'Filtre Kahve' }),
        makeEntry({ entryId: '4', foodId: 'oats', name: 'Yulaf Ezmesi' }),
        makeEntry({ entryId: '5', foodId: 'eggs', name: 'Yumurta' }),
      ]),
      makeDay('2026-11-25', [
        makeEntry({ entryId: '6', foodId: 'oats', name: 'Yulaf Ezmesi' }),
        makeEntry({ entryId: '7', foodId: 'eggs', name: 'Yumurta' }),
        makeEntry({ entryId: '8', foodId: 'chicken', name: 'Tavuk Göğsü' }),
        makeEntry({ entryId: '9', foodId: 'yogurt', name: 'Süzme Yoğurt' }),
      ]),
      makeDay('2026-11-26', [
        makeEntry({ entryId: '10', foodId: 'oats', name: 'Yulaf Ezmesi' }),
        makeEntry({ entryId: '11', foodId: 'chicken', name: 'Tavuk Göğsü' }),
        makeEntry({ entryId: '12', foodId: 'banana', name: 'Muz' }),
        makeEntry({ entryId: '13', foodId: 'rice', name: 'Pirinç' }),
      ]),
    ];

    const top = computeTopFoods(days, 5);
    expect(top).toHaveLength(5);
    // Oats: 3 days (3 entries)
    expect(top[0]).toMatchObject({ name: 'Yulaf Ezmesi', daysEaten: 3, totalEntries: 3 });
    // Tavuk Göğsü & Yumurta: both 2 days, 2 entries -> alphabetical ('Tavuk Göğsü' before 'Yumurta')
    expect(top[1]).toMatchObject({ name: 'Tavuk Göğsü', daysEaten: 2 });
    expect(top[2]).toMatchObject({ name: 'Yumurta', daysEaten: 2 });
    // Coffee: 1 day (3 entries) beats other 1-day (1 entry) items via totalEntries tie-breaker
    expect(top[3]).toMatchObject({ name: 'Filtre Kahve', daysEaten: 1, totalEntries: 3 });
    // Remaining 1-day, 1-entry items sorted alphabetically -> Muz before Pirinç & Süzme Yoğurt
    expect(top[4]).toMatchObject({ name: 'Muz', daysEaten: 1, totalEntries: 1 });
  });
});

describe('fetchNutritionWindow (concurrency, AsyncStorage 30-min TTL, partial failures)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('fetches 14 days with bounded concurrency <= 2 and caches in AsyncStorage for 30 minutes', async () => {
    let active = 0;
    let peakActive = 0;
    const requestedDates: string[] = [];

    const client = {
      getDiary: vi.fn(async (date?: Date | string) => {
        const dateStr = String(date);
        requestedDates.push(dateStr);
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active -= 1;
        return makeDay(dateStr, [makeEntry({ entryId: `e_${dateStr}`, calories: 1650 })]);
      }),
    };

    const t0 = 1_700_000_000_000;
    const first = await fetchNutritionWindow(client, {
      endDate: '2026-11-28',
      now: t0,
      staggerMs: 0,
    });

    expect(first.fromCache).toBe(false);
    expect(first.days).toHaveLength(14);
    expect(first.failedDates).toEqual([]);
    expect(requestedDates).toHaveLength(14);
    expect(peakActive).toBeLessThanOrEqual(2);
    expect(peakActive).toBeGreaterThanOrEqual(2);

    // 10 minutes later -> served from AsyncStorage cache (0 extra HTTP calls)
    const second = await fetchNutritionWindow(client, {
      endDate: '2026-11-28',
      now: t0 + 10 * 60 * 1000,
      staggerMs: 0,
    });
    expect(second.fromCache).toBe(true);
    expect(second.days).toHaveLength(14);
    expect(client.getDiary).toHaveBeenCalledTimes(14);

    // Direct non-network cache reader also works within TTL
    const warmCached = await readCachedNutritionWindow('2026-11-28', {
      now: t0 + 29 * 60 * 1000,
    });
    expect(warmCached?.fromCache).toBe(true);
    expect(warmCached?.days).toHaveLength(14);

    // After 30-minute TTL expiry -> refetches all 14 days
    const expired = await fetchNutritionWindow(client, {
      endDate: '2026-11-28',
      now: t0 + ANALYTICS_CACHE_TTL_MS,
      staggerMs: 0,
    });
    expect(expired.fromCache).toBe(false);
    expect(client.getDiary).toHaveBeenCalledTimes(28);
  });

  it('degrades gracefully on partial day failures and does not cache total outages', async () => {
    const failingSet = new Set(['2026-11-20', '2026-11-24', '2026-11-27']);
    const partialClient = {
      getDiary: vi.fn(async (date?: Date | string) => {
        const dateStr = String(date);
        if (failingSet.has(dateStr)) {
          throw new Error('502 Bad Gateway');
        }
        return makeDay(dateStr, [makeEntry({ entryId: `e_${dateStr}`, calories: 1550 })]);
      }),
    };

    const t0 = 1_700_000_000_000;
    const partial = await fetchNutritionWindow(partialClient, {
      endDate: '2026-11-28',
      now: t0,
      staggerMs: 0,
    });

    expect(partial.days).toHaveLength(11);
    expect(partial.failedDates).toEqual(['2026-11-20', '2026-11-24', '2026-11-27']);

    // Total outage for a different date should NOT be cached
    const deadClient = {
      getDiary: vi.fn(async () => {
        throw new Error('Network offline');
      }),
    };
    const outage = await fetchNutritionWindow(deadClient, {
      endDate: '2026-12-31',
      now: t0,
      staggerMs: 0,
    });
    expect(outage.days).toHaveLength(0);
    expect(outage.failedDates).toHaveLength(14);

    const cachedOutage = await readCachedNutritionWindow('2026-12-31', { now: t0 + 1000 });
    expect(cachedOutage).toBeNull();
  });

  it('reuses prefetchedDays to skip redundant proxy requests', async () => {
    const todayDay = makeDay('2026-11-28', [makeEntry({ calories: 1450 })]);
    const client = {
      getDiary: vi.fn(async (date?: Date | string) =>
        makeDay(String(date), [makeEntry({ calories: 1600 })])
      ),
    };

    const res = await fetchNutritionWindow(client, {
      endDate: '2026-11-28',
      prefetchedDays: { '2026-11-28': todayDay },
      now: 1_700_000_000_000,
      staggerMs: 0,
    });

    expect(res.days).toHaveLength(14);
    expect(client.getDiary).toHaveBeenCalledTimes(13);
    expect(res.days[13].totals.calories).toBe(1450);
  });
});

describe('computeNutritionAnalytics & optional fiber/sodium mapping', () => {
  it('maps optional fiber/fibre and sodium from diary payloads without altering macro totals', () => {
    const mapped = mapDiaryResponse(
      {
        date: '2026-11-28',
        entries: [
          {
            entryId: 'e1',
            foodId: 'f1',
            name: 'Yulaf Ezmesi',
            meal: 'Breakfast',
            calories: 300,
            protein: 11,
            carbs: 54,
            fat: 5,
            fibre: '8.5',
            sodium: '120',
          },
          {
            entryId: 'e2',
            foodId: 'f2',
            name: 'Tavuk Göğsü',
            meal: 'Lunch',
            calories: 330,
            protein: 62,
            carbs: 0,
            fat: 7,
            fiber: 0,
            sodium: 450,
          },
        ],
      },
      '2026-11-28'
    );

    expect(mapped.entries[0].fiber).toBe(8.5);
    expect(mapped.entries[0].sodium).toBe(120);
    expect(mapped.entries[1].fiber).toBe(0);
    expect(mapped.entries[1].sodium).toBe(450);
    expect(mapped.totals).toEqual({ calories: 630, protein: 73, carbs: 54, fat: 12 });
  });

  it('aggregates all four analytics elements with default and overridden calorie targets', () => {
    const dates = getLastNDates('2026-11-28', 14);
    const days = dates
      .filter(d => d !== '2026-11-20')
      .map(d =>
        makeDay(d, [
          makeEntry({
            entryId: `oats_${d}`,
            foodId: 'oats',
            name: 'Yulaf Ezmesi',
            calories: 600,
            protein: 30,
            carbs: 90,
            fat: 13.3,
            fiber: 15,
            sodium: 800,
          }),
          makeEntry({
            entryId: `chicken_${d}`,
            foodId: 'chicken',
            name: 'Tavuk Göğsü',
            calories: 900,
            protein: 70,
            carbs: 90,
            fat: 28.9,
            fiber: 10,
            sodium: 1700,
          }),
        ])
      );

    const summary = computeNutritionAnalytics({
      endDate: '2026-11-28',
      dates,
      days,
      failedDates: ['2026-11-20'],
    });

    expect(summary.dailyKcalTarget).toBe(DEFAULT_DAILY_KCAL_TARGET);
    expect(summary.loadedDays).toBe(13);
    expect(summary.missingDays).toBe(1);
    expect(summary.currentAvgKcal).toBe(1500);
    expect(summary.kcalDeltaFromTarget).toBe(-100);
    expect(summary.macros7d.hasData).toBe(true);
    expect(summary.macros7d.isProteinLow).toBe(false);
    expect(summary.fibre7d).toMatchObject({ avg: 25, target: 30, status: 'amber' });
    expect(summary.sodium7d).toMatchObject({ avg: 2500, target: 2300, status: 'amber' });
    expect(summary.topFoods[0]).toMatchObject({ name: 'Tavuk Göğsü', daysEaten: 13 });
    expect(summary.topFoods[1]).toMatchObject({ name: 'Yulaf Ezmesi', daysEaten: 13 });

    // Custom calorie target override + bodyweight check
    const custom = computeNutritionAnalytics(
      { endDate: '2026-11-28', dates, days, failedDates: ['2026-11-20'] },
      { dailyKcalTarget: 2000, bodyWeightKg: 90 }
    );
    expect(custom.dailyKcalTarget).toBe(2000);
    expect(custom.kcalDeltaFromTarget).toBe(-500);
    // 100 g / 90 kg = 1.11 g/kg < 1.2 -> flagged
    expect(custom.macros7d.proteinPerKg).toBe(1.11);
    expect(custom.macros7d.isProteinLow).toBe(true);
  });
});
