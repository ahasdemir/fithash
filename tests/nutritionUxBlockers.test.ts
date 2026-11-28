/**
 * Regression tests for the nutrition UX/data-integrity blockers:
 * 1. unit-aware "Dünün aynısı" / recent-food replay (5 g & 250 g servings round-trip),
 * 2. offline queue duplicate protection compares number_of_units (not raw grams),
 * 3. targets come from settings — never a guessed 1600/2200 kcal default,
 * 4. date navigation helpers + per-date diary cache,
 * 5. stale refresh errors are preserved (offline state is explicit, retry reachable).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  buildConfirmItemsFromDiaryEntries,
  computeItemExpectedUnits,
  buildLogFoodRequest,
} from '../src/services/fatsecret';
import { buildQueuedPayloadsFromConfirmItems } from '../src/services/fatsecret/confirmFlow';
import {
  enqueueResolvedBatch,
  flushOfflineResolvedQueue,
  readOfflineQueue,
} from '../src/services/fatsecret/logQueue';
import { createNutritionStore } from '../src/services/fatsecret/store';
import type { FatSecretClient } from '../src/services/fatsecret/client';
import { FatSecretClientError } from '../src/services/fatsecret/client';
import {
  DiaryDay,
  DiaryEntry,
  FoodDetail,
  MealType,
  ServingOption,
} from '../src/services/fatsecret/types';
import {
  resolveDiaryEntryAmountModel,
  formatAmountModelLabel,
} from '../src/services/fatsecret/entryAmount';
import { formatEntryAmountLabel } from '../src/services/fatsecret/recentFoods';
import {
  createDiaryDayCache,
  computeTargetProgress,
  deriveDiaryViewState,
  resolveNutritionTargets,
} from '../src/services/fatsecret/nutritionViewState';
import {
  buildMonthCalendarGrid,
  describeDayStepperLabel,
  shiftLocalDate,
} from '../src/services/fatsecret/date';
import { DEFAULT_SETTINGS } from '../src/services/settings';
import { DEFAULT_DAILY_KCAL_TARGET } from '../src/services/fatsecret/analytics';

// --- Fixtures -------------------------------------------------------------

function makePortionServing(servingId: string, gramsPerPortion: number): ServingOption {
  return {
    servingId,
    description: `1 porsiyon (${gramsPerPortion} g)`,
    measurementDescription: 'porsiyon',
    metricAmount: gramsPerPortion,
    metricUnit: 'g',
    numberOfUnits: 1,
    calories: 20,
    protein: 2,
    carbs: 1,
    fat: 1,
  };
}

function makeEntry(overrides: Partial<DiaryEntry>): DiaryEntry {
  return {
    entryId: 'e1',
    foodId: 'f1',
    servingId: 'sv1',
    name: 'Test Besini',
    meal: 'Lunch' as MealType,
    servingDescription: '1 porsiyon (5 g)',
    numberOfUnits: 30,
    calories: 300,
    protein: 30,
    carbs: 15,
    fat: 15,
    ...overrides,
  };
}

function makeDetail(foodId: string, serving: ServingOption): FoodDetail {
  return {
    foodId,
    name: 'Test Besini',
    foodType: 'Generic',
    servings: [serving],
  };
}

function makeDiaryDay(date: string, entries: DiaryEntry[]): DiaryDay {
  const meals: Record<MealType, DiaryEntry[]> = {
    Breakfast: [],
    Lunch: [],
    Dinner: [],
    Other: [],
  };
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  for (const entry of entries) {
    meals[entry.meal].push(entry);
    totals.calories += entry.calories;
    totals.protein += entry.protein;
    totals.carbs += entry.carbs;
    totals.fat += entry.fat;
  }
  return {
    date,
    epochDay: 0,
    entries,
    meals,
    totals,
    verificationStatus: 'verified',
  };
}

function createMockClient(overrides: Partial<FatSecretClient>): FatSecretClient {
  return {
    baseUrl: 'https://proxy.fithash.example',
    getDiary: vi.fn(),
    searchFoods: vi.fn(),
    getFood: vi.fn(),
    logFood: vi.fn(),
    deleteFoodEntry: vi.fn(),
    resolveQuery: (q: string) => q,
    ...overrides,
  };
}

// --- 1. Unit-aware replay -------------------------------------------------

describe('Blocker 1 — serving-relative replay round-trips exactly', () => {
  it('5 g serving: 30 units replays as 150 g and back to 30 units', () => {
    const serving = makePortionServing('sv_5g', 5);
    const entry = makeEntry({ foodId: 'f5g', servingId: 'sv_5g' });
    const details = new Map([['f5g', makeDetail('f5g', serving)]]);

    const [item] = buildConfirmItemsFromDiaryEntries([entry], 'Lunch', { foodDetails: details });

    expect(item.inputMode).toBe('grams');
    expect(item.grams).toBe(150);
    expect(item.candidates[0].serving.servingId).toBe('sv_5g');
    expect(item.status).toBe('auto_accepted');

    // Exact round-trip: request re-derives the original 30 number_of_units.
    expect(computeItemExpectedUnits(item)).toBe(30);
    const request = buildLogFoodRequest(item, '2026-11-29', 'Lunch');
    expect(request.grams).toBe(150);
    expect(request.servingId).toBe('sv_5g');
  });

  it('250 g serving: 2 units replays as 500 g and back to 2 units', () => {
    const serving = makePortionServing('sv_250g', 250);
    const entry = makeEntry({
      foodId: 'f250g',
      servingId: 'sv_250g',
      servingDescription: '1 porsiyon (250 g)',
      numberOfUnits: 2,
      calories: 500,
      protein: 50,
      carbs: 25,
      fat: 25,
    });
    const details = new Map([['f250g', makeDetail('f250g', serving)]]);

    const [item] = buildConfirmItemsFromDiaryEntries([entry], 'Lunch', { foodDetails: details });

    expect(item.grams).toBe(500);
    expect(computeItemExpectedUnits(item)).toBe(2);
    expect(buildLogFoodRequest(item, '2026-11-29', 'Lunch').grams).toBe(500);

    // The raw stored unit count (2) is never mistaken for grams.
    expect(item.grams).not.toBe(entry.numberOfUnits);
  });

  it('recent-food labels and replay use the resolved unit, not raw units', () => {
    const serving = makePortionServing('sv_5g', 5);
    const entry = makeEntry({ foodId: 'f5g', servingId: 'sv_5g' });
    const detail = makeDetail('f5g', serving);

    expect(formatEntryAmountLabel(entry, detail)).toBe('150 g');
    const model = resolveDiaryEntryAmountModel(entry, detail);
    expect(model.amount).toBe(150);
    expect(model.unit).toBe('g');
    expect(formatAmountModelLabel(entry, model)).toBe('150 g');
  });

  it('offline fallback parses the serving size from the description (5 g x 30 = 150 g)', () => {
    const entry = makeEntry({ servingId: undefined, servingDescription: '5 g', numberOfUnits: 30 });
    const model = resolveDiaryEntryAmountModel(entry, null);
    expect(model.amount).toBe(150);
    expect(model.totalGrams).toBe(150);
    expect(formatEntryAmountLabel(entry)).toBe('150 g');
  });

  it('never fabricates servingId "default" — unresolved entries ask for review', () => {
    const entry = makeEntry({ servingId: undefined, servingDescription: '1 porsiyon', numberOfUnits: 1 });
    const [item] = buildConfirmItemsFromDiaryEntries([entry], 'Lunch');
    expect(item.status).toBe('needs_review');
    expect(item.reviewReasonCode).toBe('VERIFY_QUANTITY');
    expect(item.candidates[0].serving.servingId).toBe('');
    expect(item.candidates[0].serving.servingId).not.toBe('default');
  });
});

// --- 2. Offline queue duplicate protection --------------------------------

describe('Blocker 2 — offline queue replay compares number_of_units, not grams', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('skips a queued 90 g bar as duplicate when 2 units were already logged online', async () => {
    const serving = makePortionServing('sv_bar', 45);
    const detail = makeDetail('fbar', serving);
    const entry = makeEntry({
      foodId: 'fbar',
      servingId: 'sv_bar',
      servingDescription: '1 bar (45 g)',
      numberOfUnits: 2,
      calories: 90,
      protein: 5,
      carbs: 5,
      fat: 5,
    });

    const [item] = buildConfirmItemsFromDiaryEntries([entry], 'Lunch', {
      foodDetails: new Map([['fbar', detail]]),
    });
    expect(item.grams).toBe(90);

    const payloads = buildQueuedPayloadsFromConfirmItems([item], '2026-11-29', 'Lunch');
    expect(payloads).toHaveLength(1);
    expect(payloads[0].request.grams).toBe(90);
    expect(payloads[0].expectedUnits).toBe(2);

    await enqueueResolvedBatch('2026-11-29', 'Lunch', payloads);

    // The same food was already written online in the meantime: 2 units of the same bar.
    const onlineEntry = { ...entry, entryId: 'online-1' };
    const logFood = vi.fn();
    const client = createMockClient({
      getDiary: vi.fn(async () => makeDiaryDay('2026-11-29', [onlineEntry])),
      logFood,
    });

    const result = await flushOfflineResolvedQueue(client);

    expect(result.flushedEntries).toBe(0);
    expect(result.skippedDuplicates).toBe(1);
    expect(logFood).not.toHaveBeenCalled();
    expect(result.remainingRecords).toHaveLength(0);
    expect(await readOfflineQueue()).toHaveLength(0);
  });

  it('still writes a genuinely new offline item once', async () => {
    const serving = makePortionServing('sv_bar', 45);
    const entry = makeEntry({
      foodId: 'fbar',
      servingId: 'sv_bar',
      servingDescription: '1 bar (45 g)',
      numberOfUnits: 1,
      calories: 45,
    });
    const [item] = buildConfirmItemsFromDiaryEntries([entry], 'Lunch', {
      foodDetails: new Map([['fbar', makeDetail('fbar', serving)]]),
    });
    const payloads = buildQueuedPayloadsFromConfirmItems([item], '2026-11-29', 'Lunch');
    await enqueueResolvedBatch('2026-11-29', 'Lunch', payloads);

    const logFood = vi.fn(async () => ({
      entryId: 'created-1',
      foodId: 'fbar',
      servingId: 'sv_bar',
      numberOfUnits: 1,
      meal: 'Lunch' as MealType,
      date: '2026-11-29',
      epochDay: 0,
    }));
    const client = createMockClient({
      getDiary: vi.fn(async () => makeDiaryDay('2026-11-29', [])),
      logFood,
    });

    const result = await flushOfflineResolvedQueue(client);
    expect(result.flushedEntries).toBe(1);
    expect(result.skippedDuplicates).toBe(0);
    expect(logFood).toHaveBeenCalledTimes(1);
  });
});

// --- 3. Targets from settings --------------------------------------------

describe('Blocker 3 — targets are read from settings, never guessed', () => {
  it('does not ship a hardcoded calorie target in default settings', () => {
    expect(DEFAULT_SETTINGS.dailyKcalTarget).toBeUndefined();
    expect(DEFAULT_SETTINGS.dailyProteinTargetG).toBeUndefined();
    expect(DEFAULT_SETTINGS.bodyWeightKg).toBeUndefined();
  });

  it('returns null targets when the user has not configured any', () => {
    const targets = resolveNutritionTargets(DEFAULT_SETTINGS);
    expect(targets.kcalTarget).toBeNull();
    expect(targets.proteinTargetG).toBeNull();
    expect(targets.bodyWeightKg).toBeNull();
    // Nothing silently substitutes the analytics default.
    expect(targets.kcalTarget).not.toBe(DEFAULT_DAILY_KCAL_TARGET);
  });

  it('uses the exact configured target and reports remaining kcal', () => {
    const targets = resolveNutritionTargets({
      dailyKcalTarget: 2200,
      dailyProteinTargetG: 160,
      bodyWeightKg: 80,
    });
    expect(targets).toEqual({ kcalTarget: 2200, proteinTargetG: 160, bodyWeightKg: 80 });

    const progress = computeTargetProgress(1420, targets.kcalTarget);
    expect(progress).not.toBeNull();
    expect(progress!.remaining).toBe(780);
    expect(progress!.over).toBe(0);
    expect(progress!.ratio).toBeCloseTo(1420 / 2200, 5);

    const over = computeTargetProgress(2500, 2200);
    expect(over!.remaining).toBe(0);
    expect(over!.over).toBe(300);
    expect(over!.ratio).toBe(1);
  });

  it('accepts numeric strings-free positive values only', () => {
    expect(resolveNutritionTargets({ dailyKcalTarget: 0 }).kcalTarget).toBeNull();
    expect(resolveNutritionTargets({ dailyKcalTarget: -5 }).kcalTarget).toBeNull();
    expect(resolveNutritionTargets({ dailyKcalTarget: Number.NaN }).kcalTarget).toBeNull();
  });
});

// --- 4. Date navigation ---------------------------------------------------

describe('Blocker 4 — date navigation helpers and per-date cache', () => {
  it('steps across month and year boundaries', () => {
    expect(shiftLocalDate('2026-11-29', -1)).toBe('2026-11-28');
    expect(shiftLocalDate('2026-11-01', -1)).toBe('2026-10-31');
    expect(shiftLocalDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftLocalDate('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('labels today / yesterday / explicit dates for the stepper', () => {
    expect(describeDayStepperLabel('2026-11-29', '2026-11-29').label).toBe('Bugün');
    expect(describeDayStepperLabel('2026-11-28', '2026-11-29').label).toBe('Dün');
    expect(describeDayStepperLabel('2026-11-29', '2026-11-29').isToday).toBe(true);
    const older = describeDayStepperLabel('2026-11-10', '2026-11-29');
    expect(older.label).toBe('10 Kas');
    expect(older.isPast).toBe(true);
    expect(older.isFuture).toBe(false);
  });

  it('builds a Monday-first month grid that starts November 2026 on Sunday', () => {
    const grid = buildMonthCalendarGrid(2026, 11);
    // 2026-11-01 is a Sunday -> 6 leading blanks (Mon=0 ... Sun=6).
    expect(grid.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(grid[6]).toBe('2026-11-01');
    expect(grid.filter(Boolean)).toHaveLength(30);
    expect(grid.length % 7).toBe(0);
  });

  it('serves a previously viewed date from memory without touching the store', () => {
    const cache = createDiaryDayCache(2);
    const day = makeDiaryDay('2026-11-28', []);

    expect(cache.get('2026-11-28')).toBeUndefined();
    cache.set('2026-11-28', { day, lastSyncedAt: 1000, stale: false, error: null });
    expect(cache.get('2026-11-28')?.day).toBe(day);
    expect(cache.get('2026-11-28')?.lastSyncedAt).toBe(1000);

    // Bounded: oldest entry is evicted, so memory cannot grow with date browsing.
    cache.set('2026-11-27', { day, lastSyncedAt: 1, stale: false, error: null });
    cache.set('2026-11-26', { day, lastSyncedAt: 2, stale: false, error: null });
    expect(cache.size()).toBe(2);
    expect(cache.get('2026-11-28')).toBeUndefined();
  });
});

// --- 5. Offline / stale refresh state -------------------------------------

describe('Blocker 5 — stale refresh errors stay visible with a retry affordance', () => {
  const cachedDay = makeDiaryDay('2026-11-29', [makeEntry({})]);

  it('reports an explicit offline state with the last-sync time and a retry label', () => {
    const state = deriveDiaryViewState({
      day: cachedDay,
      stale: true,
      error: { code: 'NETWORK_ERROR' },
      lastSyncedAt: new Date('2026-11-29T14:32:00+03:00').getTime(),
    });

    expect(state.isOffline).toBe(true);
    expect(state.errorCopy).not.toBeNull();
    expect(state.offlineLabel).toContain('Çevrimdışı');
    expect(state.offlineLabel).toContain('son güncelleme');
    expect(state.retryLabel).toBe('Yenile');
    expect(state.retryOpensSettings).toBe(false);
    expect(state.isUnverified).toBe(false);
  });

  it('routes auth failures to "Yeniden bağlan" instead of pretending to be offline', () => {
    const authError = new FatSecretClientError('HTTP_ERROR', 'Unauthorized', 401);
    const state = deriveDiaryViewState({
      day: cachedDay,
      stale: true,
      error: authError,
      lastSyncedAt: Date.now(),
    });

    expect(state.isAuthError).toBe(true);
    expect(state.retryLabel).toBe('Yeniden bağlan');
    expect(state.retryOpensSettings).toBe(true);
    expect(state.isOffline).toBe(true);
    expect(state.offlineLabel).toContain('Oturum süresi doldu');
  });

  it('shows the full unverified card (not a silent blank day) when nothing is cached', () => {
    const state = deriveDiaryViewState({
      day: null,
      stale: false,
      error: { code: 'TIMEOUT' },
      lastSyncedAt: null,
    });

    expect(state.isUnverified).toBe(true);
    expect(state.isOffline).toBe(false);
    expect(state.errorCopy?.title).toBeTruthy();
  });

  it('never derives an offline banner without an error', () => {
    const state = deriveDiaryViewState({
      day: cachedDay,
      stale: true,
      error: null,
      lastSyncedAt: Date.now(),
    });
    expect(state.isOffline).toBe(false);
    expect(state.offlineLabel).toBeNull();
  });

  it('end-to-end: a blocked network surfaces stale cache WITH its error (offline state)', async () => {
    // Stand-in for blocking platform.fatsecret.com: the client throws NETWORK_ERROR.
    const cached = makeDiaryDay('2026-11-29', [makeEntry({})]);
    const syncedAt = new Date('2026-11-29T14:32:00+03:00').getTime();
    const store = createNutritionStore(
      createMockClient({
        getDiary: vi.fn(async () => {
          throw new FatSecretClientError('NETWORK_ERROR', 'Network request failed');
        }),
      }),
      { timeZone: 'Europe/Istanbul', now: () => syncedAt + 60_000 }
    );
    await store.storeDiaryTruth(cached, syncedAt, '2026-11-29');

    const result = await store.getDay('2026-11-29', {
      forceRefresh: true,
      now: syncedAt + 60_000,
      todayDate: '2026-11-29',
    });

    expect(result.stale).toBe(true);
    expect(result.error).toBeInstanceOf(FatSecretClientError);

    const state = deriveDiaryViewState({
      day: result.day,
      stale: result.stale,
      error: result.error,
      lastSyncedAt: result.lastSyncedAt,
    });

    // Stale data is rendered, but explicitly labelled with the last sync time and a
    // retry action — it is never presented as fresh truth.
    expect(state.isOffline).toBe(true);
    expect(state.offlineLabel).toContain('Çevrimdışı');
    expect(state.offlineLabel).toContain('14:32');
    expect(state.retryLabel).toBe('Yenile');
    expect(state.isUnverified).toBe(false);
  });
});
