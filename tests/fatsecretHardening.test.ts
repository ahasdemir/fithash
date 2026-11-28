import { describe, it, expect, vi, beforeEach } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_RETRY_BACKOFF_MS,
  SILENT_EMPTY_THROTTLE_CODE,
  FatSecretClientError,
  createFatSecretClient,
  isSilentEmptyDiaryPayload,
  mapDiaryResponse,
} from '../src/services/fatsecret/client';
import type { FatSecretClient } from '../src/services/fatsecret/client';
import {
  MAX_WINDOW_CONCURRENCY,
  STORE_WINDOW_CONCURRENCY,
  STORE_WINDOW_STAGGER_MS,
  createNutritionStore,
  writePersistedDiaryEnvelope,
} from '../src/services/fatsecret/store';
import {
  ANALYTICS_FETCH_CONCURRENCY,
  computeNutritionAnalytics,
  formatUnverifiedDaysSummary,
  getLastNDates,
} from '../src/services/fatsecret/analytics';
import { buildDetailedNutritionReport } from '../src/services/fatsecret/detailedAnalytics';
import { dateToEpochDay, getEndOfLocalDayMs } from '../src/services/fatsecret/date';
import { normalizeSearchQuery } from '../src/services/fatsecret/searchNormalization';
import { searchFoodsAugmented } from '../src/services/fatsecret/searchEngine';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  bindCustomFoodToCandidate,
  customFoodToSearchResult,
} from '../src/services/fatsecret/searchCustomFoods';
import { clearNegativeSearchCache } from '../src/services/fatsecret/searchCache';
import { resolveFoodClause, hydrateSearchResultCandidate } from '../src/services/fatsecret/resolver';
import { replaceConfirmItemCandidate } from '../src/services/fatsecret/confirmFlow';
import type { DiaryDay, DiaryEntry, FoodDetail, FoodSearchResult } from '../src/services/fatsecret/types';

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

function makeDay(date: string, entries: DiaryEntry[]): DiaryDay {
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

  for (const e of entries) {
    meals[e.meal].push(e);
    calories += e.calories;
    protein += e.protein;
    carbs += e.carbs;
    fat += e.fat;
  }

  return {
    date,
    epochDay: dateToEpochDay(date),
    entries,
    meals,
    totals: {
      calories: Math.round(calories),
      protein: Math.round(protein * 10) / 10,
      carbs: Math.round(carbs * 10) / 10,
      fat: Math.round(fat * 10) / 10,
    },
    verificationStatus: 'verified',
  };
}

function makeDirectCreds() {
  return {
    consumerKey: 'ck_test',
    consumerSecret: 'cs_test',
    oauthToken: 'tok_test',
    oauthTokenSecret: 'toks_test',
  };
}

describe('Priority 1.1 & 1.2: transport pacing, exponential backoff, and silent-empty rejection', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('uses bounded exponential backoff defaults [800, 1600, 3200] and concurrency cap <= 2 with 250-400ms stagger', () => {
    expect([...DEFAULT_RETRY_BACKOFF_MS]).toEqual([800, 1600, 3200]);
    expect(STORE_WINDOW_CONCURRENCY).toBe(2);
    expect(MAX_WINDOW_CONCURRENCY).toBe(2);
    expect(ANALYTICS_FETCH_CONCURRENCY).toBe(2);
    expect(STORE_WINDOW_STAGGER_MS).toBeGreaterThanOrEqual(250);
    expect(STORE_WINDOW_STAGGER_MS).toBeLessThanOrEqual(400);
  });

  it('rejects HTTP 200 silent-empty {} payload, retries with backoff, and ends unverified (never 0-kcal valid)', async () => {
    expect(isSilentEmptyDiaryPayload({})).toBe(true);
    expect(isSilentEmptyDiaryPayload({ food_entries: null })).toBe(false);
    expect(isSilentEmptyDiaryPayload({ entries: [] })).toBe(false);

    expect(() => mapDiaryResponse({}, '2026-11-20')).toThrowError(FatSecretClientError);

    const observedDelays: number[] = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const client = createFatSecretClient({
      credentials: makeDirectCreds(),
      fetchFn: mockFetch,
      retryDelaysMs: [800, 1600, 3200],
      sleepFn: async ms => {
        observedDelays.push(ms);
      },
    });

    await expect(client.getDiary('2026-11-20')).rejects.toMatchObject({
      name: 'FatSecretClientError',
      serverCode: SILENT_EMPTY_THROTTLE_CODE,
      status: 429,
      isRetryable: true,
    });

    // 1 initial attempt + 3 retries with [800, 1600, 3200]
    expect(mockFetch).toHaveBeenCalledTimes(4);
    expect(observedDelays).toEqual([800, 1600, 3200]);

    // When pulled through the store window, the failed date is unverified and NEVER accepted as a 0-kcal day
    const store = createNutritionStore(client, {
      now: () => Date.parse('2026-11-28T10:00:00Z'),
      windowStaggerMs: 0,
    });
    const win = await store.getDaysWindow('2026-11-20', { days: 1 });
    expect(win.days).toEqual([]);
    expect(win.failedDates).toEqual(['2026-11-20']);
    expect(win.dayStatusByDate['2026-11-20']).toBe('unverified');
  });

  it('recovers when a silent-empty {} succeeds on retry, and distinguishes genuine empty vs unverified in dayStatusByDate', async () => {
    const epoch20 = String(dateToEpochDay('2026-11-20'));
    const epoch21 = String(dateToEpochDay('2026-11-21'));
    let attemptsFor20 = 0;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const payload = `${String(input)} ${typeof init?.body === 'string' ? init.body : ''}`;
      // 2026-11-20: 2 silent empties then real entry
      if (payload.includes(`date=${epoch20}`)) {
        attemptsFor20 += 1;
        if (attemptsFor20 <= 2) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            food_entries: {
              food_entry: {
                food_entry_id: 'e1',
                food_id: 'f1',
                food_entry_name: 'Oats',
                meal: 'Breakfast',
                calories: '350',
                protein: '12',
                carbohydrate: '60',
                fat: '6',
                date_int: epoch20,
              },
            },
          }),
          { status: 200 }
        );
      }
      // 2026-11-21: genuine empty ({ food_entries: null })
      if (payload.includes(`date=${epoch21}`)) {
        return new Response(JSON.stringify({ food_entries: null }), { status: 200 });
      }
      // 2026-11-22: persistent silent empty {}
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const client = createFatSecretClient({
      credentials: makeDirectCreds(),
      fetchFn: mockFetch,
      retryDelaysMs: [1, 2, 4],
      sleepFn: async () => {},
    });

    const store = createNutritionStore(client, {
      now: () => Date.parse('2026-11-28T10:00:00Z'),
      windowStaggerMs: 0,
    });

    const win = await store.getDaysWindow('2026-11-22', { days: 3 });
    expect(attemptsFor20).toBe(3);
    expect(win.dayStatusByDate['2026-11-20']).toBe('verified_logged');
    expect(win.dayStatusByDate['2026-11-21']).toBe('verified_empty');
    expect(win.dayStatusByDate['2026-11-22']).toBe('unverified');
    expect(win.failedDates).toEqual(['2026-11-22']);
    expect(win.days.map(d => d.date)).toEqual(['2026-11-20', '2026-11-21']);
  });

  it('caps window concurrency at 2 even when caller requests higher concurrency', async () => {
    let active = 0;
    let peak = 0;

    const mockClient: FatSecretClient = {
      baseUrl: 'https://proxy.example.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async (date?: Date | string) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 10));
        active -= 1;
        return makeDay(String(date), [makeEntry({ calories: 1600 })]);
      }),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => ({ foodId: '1', name: 'x', foodType: 'Generic', servings: [] })),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(),
    };

    const store = createNutritionStore(mockClient, {
      now: () => Date.parse('2026-11-28T10:00:00Z'),
      windowStaggerMs: 0,
    });

    await store.getDaysWindow('2026-11-28', { days: 10, concurrency: 8 });
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBe(2);
  });
});

describe('Priority 1.4: cache non-poisoning, end-of-day guard, includePastDays, and invalidation', () => {
  const TODAY = '2026-11-28';
  const YESTERDAY = '2026-11-27';
  const T_TODAY_NOON = Date.parse('2026-11-28T09:00:00Z'); // 12:00 Europe/Istanbul

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('requires lastSyncedAt >= end of local day for past days and rejects pre-midnight or invalidated cache entries', async () => {
    const endOfYesterdayMs = getEndOfLocalDayMs(YESTERDAY);
    const staleMiddayDay = makeDay(YESTERDAY, [makeEntry({ calories: 500 })]);
    const completeDay = makeDay(YESTERDAY, [makeEntry({ calories: 1800 })]);

    // Seed yesterday synced BEFORE local midnight (e.g. 1 minute before midnight)
    await writePersistedDiaryEnvelope(staleMiddayDay, endOfYesterdayMs - 60_000, false);

    const mockClient: FatSecretClient = {
      baseUrl: 'https://proxy.example.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => completeDay),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => ({ foodId: '1', name: 'x', foodType: 'Generic', servings: [] })),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(),
    };

    const store = createNutritionStore(mockClient, {
      now: () => T_TODAY_NOON,
      windowStaggerMs: 0,
    });

    // Must NOT treat pre-midnight cached past day as fresh -> refetches from network!
    const refreshed = await store.getDay(YESTERDAY);
    expect(refreshed.fromCache).toBe(false);
    expect(refreshed.day.totals.calories).toBe(1800);
    expect(mockClient.getDiary).toHaveBeenCalledTimes(1);

    // Now that it was synced at T_TODAY_NOON (>= endOfYesterdayMs) with >0 entries -> fresh cache hit!
    const warmHit = await store.getDay(YESTERDAY);
    expect(warmHit.fromCache).toBe(true);
    expect(mockClient.getDiary).toHaveBeenCalledTimes(1);

    // After invalidateDay -> must NOT be served as fresh!
    await store.invalidateDay(YESTERDAY);
    const afterInvalidate = await store.getDay(YESTERDAY);
    expect(afterInvalidate.fromCache).toBe(false);
    expect(mockClient.getDiary).toHaveBeenCalledTimes(2);
  });

  it('never freezes a 0-entry past day in store, and pull-to-refresh with includePastDays refetches past days', async () => {
    let yesterdayCalls = 0;
    const mockClient: FatSecretClient = {
      baseUrl: 'https://proxy.example.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async (date?: Date | string) => {
        const d = String(date);
        if (d === YESTERDAY) {
          yesterdayCalls += 1;
          return yesterdayCalls === 1
            ? makeDay(d, [])
            : makeDay(d, [makeEntry({ calories: 1720 })]);
        }
        return makeDay(d, [makeEntry({ calories: 1600 })]);
      }),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => ({ foodId: '1', name: 'x', foodType: 'Generic', servings: [] })),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(),
    };

    const store = createNutritionStore(mockClient, {
      now: () => T_TODAY_NOON,
      windowStaggerMs: 0,
    });

    // 1. 0-entry past day is NOT frozen -> second getDay refetches and gets real entries
    const firstEmpty = await store.getDay(YESTERDAY);
    expect(firstEmpty.day.entries).toHaveLength(0);
    const secondFetch = await store.getDay(YESTERDAY);
    expect(secondFetch.fromCache).toBe(false);
    expect(secondFetch.day.totals.calories).toBe(1720);
    expect(yesterdayCalls).toBe(2);

    // 2. Now that yesterday has real entries synced after midnight, warm window hits cache
    const warmWin = await store.getDaysWindow(TODAY, { days: 3 });
    expect(warmWin.days).toHaveLength(3);
    const callsBeforeRefresh = vi.mocked(mockClient.getDiary).mock.calls.length;

    // 3. forceRefresh WITHOUT includePastDays only refetches today (1 call)
    await store.getDaysWindow(TODAY, { days: 3, forceRefresh: true });
    expect(vi.mocked(mockClient.getDiary).mock.calls.length).toBe(callsBeforeRefresh + 1);

    // 4. Explicit pull-to-refresh WITH includePastDays: true refetches ALL 3 days
    await store.getDaysWindow(TODAY, {
      days: 3,
      forceRefresh: true,
      includePastDays: true,
    });
    expect(vi.mocked(mockClient.getDiary).mock.calls.length).toBe(callsBeforeRefresh + 1 + 3);
  });
});

describe('Priority 1.6: rolling averages exclude incomplete today and format unverified days in Turkish', () => {
  it('formats Turkish possessive counts accurately for unverified days banner', () => {
    expect(formatUnverifiedDaysSummary(14, 0)).toBe('');
    expect(formatUnverifiedDaysSummary(14, 1)).toBe("14 günün 1'i doğrulanamadı");
    expect(formatUnverifiedDaysSummary(14, 2)).toBe("14 günün 2'si doğrulanamadı");
    expect(formatUnverifiedDaysSummary(35, 3)).toBe("35 günün 3'ü doğrulanamadı");
    expect(formatUnverifiedDaysSummary(14, 6)).toBe("14 günün 6'sı doğrulanamadı");
    expect(formatUnverifiedDaysSummary(35, 10)).toBe("35 günün 10'u doğrulanamadı");
  });

  it('excludes incomplete today from 7-day rolling averages in both summary and detailed report', () => {
    const dates = getLastNDates('2026-11-28', 14);
    const days = dates.map(d => {
      if (d === '2026-11-28') {
        // Incomplete today: only breakfast (300 kcal, 15g protein) logged so far
        return makeDay(d, [
          makeEntry({ calories: 300, protein: 15, carbs: 40, fat: 8, fiber: 4, sodium: 400 }),
        ]);
      }
      return makeDay(d, [
        makeEntry({ calories: 1800, protein: 120, carbs: 180, fat: 60, fiber: 30, sodium: 2000 }),
      ]);
    });

    const summary = computeNutritionAnalytics(
      { endDate: '2026-11-28', dates, days, failedDates: ['2026-11-16', '2026-11-17'] },
      { todayDate: '2026-11-28' }
    );

    // 7-day rolling average excludes incomplete today (300 kcal) -> exact 1800 kcal!
    expect(summary.currentAvgKcal).toBe(1800);
    expect(summary.macros7d.avgProteinG).toBe(120);
    expect(summary.fibre7d.avg).toBe(30);
    expect(summary.sodium7d.avg).toBe(2000);
    // Today's own dailyKcal is still visible for today's bar
    expect(summary.trend[summary.trend.length - 1].dailyKcal).toBe(300);

    const detailed = buildDetailedNutritionReport(
      days.filter(d => d.date !== '2026-11-16' && d.date !== '2026-11-17'),
      '2026-11-28',
      {
        todayDate: '2026-11-28',
        totalDays: 14,
        failedDates: ['2026-11-16', '2026-11-17'],
        dailyKcalTarget: 1800,
      }
    );

    expect(detailed.calorie30d.latestRollingAvg).toBe(1800);
    expect(detailed.macroArea30d.currentSplit.avgProteinG).toBe(120);
    expect(detailed.failedDates).toEqual(['2026-11-16', '2026-11-17']);
    expect(detailed.unverifiedDaysCount).toBe(2);
    expect(detailed.totalDays).toBe(14);
    const unverifiedCells = detailed.adherence5w.cells.filter(c => c.isUnverified);
    expect(unverifiedCells.map(c => c.date)).toEqual(['2026-11-16', '2026-11-17']);
  });
});

describe('Priority 2: augmented search, englishQuery hint, noBrandMatchHint, and custom brand binding', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await clearNegativeSearchCache();
  });

  it('produces English query hints via normalizeSearchQuery().englishQuery', () => {
    const norm = normalizeSearchQuery('tavuk göğsü');
    expect(norm.englishQuery).toBe('chicken breast');
  });

  it('surfaces noBrandMatchHint on unmatched brand, saves custom brand food, and pins it #1 with Özel Kayıt badge', async () => {
    const genericChia: FoodSearchResult = {
      foodId: 'chia_generic_1',
      name: 'Chia Seeds',
      foodType: 'Generic',
      description: 'Per 100g - Calories: 486kcal | Fat: 30.74g | Carbs: 42.12g | Protein: 16.54g',
      calories: 486,
      protein: 16.54,
      carbs: 42.12,
      fat: 30.74,
    };
    const genericDetail: FoodDetail = {
      foodId: 'chia_generic_1',
      name: 'Chia Seeds',
      foodType: 'Generic',
      servings: [
        {
          servingId: 'sv_100g',
          description: '100 g',
          measurementDescription: 'g',
          metricAmount: 100,
          metricUnit: 'g',
          numberOfUnits: 100,
          calories: 486,
          protein: 16.54,
          carbs: 42.12,
          fat: 30.74,
          isGramBased: true,
          supportsGrams: true,
        },
      ],
    };

    const mockClient: FatSecretClient = {
      baseUrl: 'https://proxy.example.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => makeDay('2026-11-28', [])),
      searchFoods: vi.fn(async (q: string) => {
        if (q.toLowerCase().includes('yayla')) return [];
        return [genericChia];
      }),
      getFood: vi.fn(async () => genericDetail),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(),
    };

    // 1. Search "yayla chia" -> no brand match -> noBrandMatchHint fires + generic fallback returned
    const firstSearch = await searchFoodsAugmented('yayla chia', mockClient, { maxResults: 5 });
    expect(firstSearch.noBrandMatchHint).toBeTruthy();
    expect(firstSearch.noBrandMatchHint).toContain('veritabanında bulunamadı');
    expect(firstSearch.results[0].foodId).toBe('chia_generic_1');

    // 2. Resolver attaches noBrandMatchHint onto ConfirmItem
    const confirmItem = await resolveFoodClause(
      {
        raw: '20g yayla chia',
        foodName: 'yayla chia',
        normalizedClause: 'yayla chia',
        grams: 20,
        count: null,
        unit: 'g',
        gramsPerUnit: 1,
        isLiquid: false,
        category: 'branded',
        matchedBrand: 'Yayla',
        explicitState: null,
      },
      mockClient,
      {}
    );
    expect(confirmItem.noBrandMatchHint).toContain('veritabanında bulunamadı');

    // 3. User taps "Özel markalı ürün olarak kaydet" -> bindCustomFoodToCandidate
    expect(CUSTOM_FOOD_UI_COPY.createCtaLabel).toBe('Özel markalı ürün olarak kaydet');
    expect(CUSTOM_FOOD_UI_COPY.badgeLabel).toBe('Özel Kayıt');

    const hydratedGeneric = await hydrateSearchResultCandidate(genericChia, mockClient);
    expect(hydratedGeneric).not.toBeNull();

    const saved = await bindCustomFoodToCandidate({
      displayName: 'Yayla Chia Tohumu',
      brandName: 'Yayla',
      aliases: ['yayla chia'],
      candidate: hydratedGeneric!,
    });
    expect(saved.brandName).toBe('Yayla');

    // 4. Subsequent augmented search returns saved custom food at index 0 with CUSTOM_FOOD_TYPE
    const secondSearch = await searchFoodsAugmented('yayla chia', mockClient, { maxResults: 5 });
    expect(secondSearch.results[0].foodType).toBe(CUSTOM_FOOD_TYPE);
    expect(secondSearch.results[0].brandName).toBe('Yayla');

    // 5. Replacing candidate in confirm flow pins custom food at index 0 and clears noBrandMatchHint
    const hydratedCustom = await hydrateSearchResultCandidate(
      customFoodToSearchResult(saved),
      mockClient
    );
    expect(hydratedCustom).not.toBeNull();
    const updatedList = replaceConfirmItemCandidate([confirmItem], confirmItem.id, hydratedCustom!);
    const updatedItem = updatedList[0];
    expect(updatedItem.selectedCandidateIndex).toBe(0);
    expect(updatedItem.candidates[0].foodType).toBe(CUSTOM_FOOD_TYPE);
    expect(updatedItem.entryNameOverride).toBe(hydratedCustom!.name);
    expect(updatedItem.noBrandMatchHint).toBeUndefined();
  });
});
