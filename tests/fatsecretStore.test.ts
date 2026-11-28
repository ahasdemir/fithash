import { describe, it, expect, vi, beforeEach } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  SEARCH_CACHE_TTL_MS,
  TODAY_REFRESH_TTL_MS,
  createNutritionStore,
  normalizeSearchCacheKey,
} from '../src/services/fatsecret/store';
import type { FatSecretClient } from '../src/services/fatsecret/client';
import { dateToEpochDay } from '../src/services/fatsecret/date';
import type {
  DiaryDay,
  DiaryEntry,
  FoodDetail,
  FoodSearchResult,
  LogFoodRequest,
} from '../src/services/fatsecret/types';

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
  };
}

function createMockClient(overrides: Partial<FatSecretClient> = {}): FatSecretClient {
  return {
    baseUrl: 'https://proxy.example.test',
    resolveQuery: q => q,
    getDiary: vi.fn(async (date?: Date | string) => makeDay(String(date ?? '2026-11-28'), [])),
    searchFoods: vi.fn(async () => []),
    getFood: vi.fn(async (foodId: string): Promise<FoodDetail> => ({
      foodId,
      name: `Food ${foodId}`,
      foodType: 'Generic',
      servings: [
        {
          servingId: 'sv1',
          description: '100 g',
          calories: 165,
          protein: 31,
          carbs: 0,
          fat: 3.6,
        },
      ],
    })),
    logFood: vi.fn(async (req: LogFoodRequest) => ({
      entryId: 'ent_new_1',
      foodId: req.foodId,
      servingId: req.servingId,
      numberOfUnits: req.grams ?? 1,
      meal: req.meal,
      date: req.date,
      epochDay: dateToEpochDay(req.date),
    })),
    deleteFoodEntry: vi.fn(async (entryId: string) => ({
      deleted: true,
      entryId,
    })),
    ...overrides,
  };
}

describe('nutritionStore refresh policy (fresh / stale / immutable past / offline fallback)', () => {
  // 2026-11-28 12:00:00 Europe/Istanbul (UTC+3) = 2026-11-28T09:00:00Z
  const TODAY = '2026-11-28';
  const YESTERDAY = '2026-11-27';
  const T0 = Date.parse('2026-11-28T09:00:00Z');

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('serves today from cache within 5 minutes, refreshes after 5 minutes, and honors forceRefresh', async () => {
    let callCount = 0;
    const client = createMockClient({
      getDiary: vi.fn(async (date?: Date | string) => {
        callCount += 1;
        return makeDay(String(date), [
          makeEntry({ entryId: `e_${callCount}`, calories: 500 * callCount }),
        ]);
      }),
    });

    let currentNow = T0;
    const store = createNutritionStore(client, { now: () => currentNow });

    // Initial miss -> hits proxy
    const first = await store.getDay(TODAY);
    expect(first.fromCache).toBe(false);
    expect(first.stale).toBe(false);
    expect(first.lastSyncedAt).toBe(T0);
    expect(first.day.totals.calories).toBe(500);
    expect(client.getDiary).toHaveBeenCalledTimes(1);

    // 4m59s later -> fresh cache hit (0 network calls)
    currentNow = T0 + TODAY_REFRESH_TTL_MS - 1000;
    const freshHit = await store.getDay(TODAY);
    expect(freshHit.fromCache).toBe(true);
    expect(freshHit.stale).toBe(false);
    expect(freshHit.lastSyncedAt).toBe(T0);
    expect(freshHit.day.totals.calories).toBe(500);
    expect(client.getDiary).toHaveBeenCalledTimes(1);

    // Explicit pull-to-refresh within 5m -> hits proxy immediately
    currentNow = T0 + 2 * 60 * 1000;
    const forced = await store.getDay(TODAY, { forceRefresh: true });
    expect(forced.fromCache).toBe(false);
    expect(forced.lastSyncedAt).toBe(currentNow);
    expect(forced.day.totals.calories).toBe(1000);
    expect(client.getDiary).toHaveBeenCalledTimes(2);

    // Exactly 5 minutes after last sync -> stale, triggers GET /diary
    currentNow = currentNow + TODAY_REFRESH_TTL_MS;
    const staleRefresh = await store.getDay(TODAY);
    expect(staleRefresh.fromCache).toBe(false);
    expect(staleRefresh.lastSyncedAt).toBe(currentNow);
    expect(staleRefresh.day.totals.calories).toBe(1500);
    expect(client.getDiary).toHaveBeenCalledTimes(3);
  });

  it('treats past days as immutable across restarts and long durations unless explicitly force-refreshed', async () => {
    let version = 0;
    const client = createMockClient({
      getDiary: vi.fn(async (date?: Date | string) => {
        version += 1;
        return makeDay(String(date), [
          makeEntry({ entryId: `past_${version}`, calories: 1400 + version * 100 }),
        ]);
      }),
    });

    let currentNow = T0;
    const store = createNutritionStore(client, { now: () => currentNow });

    // First read of yesterday fetches once
    const first = await store.getDay(YESTERDAY);
    expect(first.fromCache).toBe(false);
    expect(first.day.totals.calories).toBe(1500);
    expect(client.getDiary).toHaveBeenCalledTimes(1);

    // 48 hours later + simulated app cold-start (in-memory cleared) -> still immutable from AsyncStorage!
    currentNow = T0 + 48 * 60 * 60 * 1000;
    store.clearMemoryCache();
    const immutableHit = await store.getDay(YESTERDAY);
    expect(immutableHit.fromCache).toBe(true);
    expect(immutableHit.stale).toBe(false);
    expect(immutableHit.lastSyncedAt).toBe(T0);
    expect(immutableHit.day.totals.calories).toBe(1500);
    expect(client.getDiary).toHaveBeenCalledTimes(1);

    // Explicit pull-to-refresh on that specific past day re-fetches it
    const refreshedPast = await store.getDay(YESTERDAY, { forceRefresh: true });
    expect(refreshedPast.fromCache).toBe(false);
    expect(refreshedPast.day.totals.calories).toBe(1600);
    expect(refreshedPast.lastSyncedAt).toBe(currentNow);
    expect(client.getDiary).toHaveBeenCalledTimes(2);
  });

  it('serves stale cached day with stale=true and preserved lastSyncedAt when refresh fails offline', async () => {
    let shouldFail = false;
    const client = createMockClient({
      getDiary: vi.fn(async (date?: Date | string) => {
        if (shouldFail) throw new Error('Network offline');
        return makeDay(String(date), [makeEntry({ calories: 1620 })]);
      }),
    });

    let currentNow = T0;
    const store = createNutritionStore(client, { now: () => currentNow });

    await store.getDay(TODAY);
    expect(await store.getLastSyncedAt(TODAY)).toBe(T0);

    // Move past 5-minute TTL and simulate proxy outage
    currentNow = T0 + 10 * 60 * 1000;
    shouldFail = true;

    const fallback = await store.getDay(TODAY);
    expect(fallback.fromCache).toBe(true);
    expect(fallback.stale).toBe(true);
    expect(fallback.lastSyncedAt).toBe(T0);
    expect(fallback.day.totals.calories).toBe(1620);
    expect(fallback.error).toBeInstanceOf(Error);

    // Completely uncached date with offline failure rejects
    await expect(store.getDay('2026-11-20')).rejects.toThrow('Network offline');
  });

  it('never re-fetches cached past days on repeated 14-day window opens and reuses them for 35-day reads', async () => {
    const client = createMockClient({
      getDiary: vi.fn(async (date?: Date | string) =>
        makeDay(String(date), [makeEntry({ calories: 1580 })])
      ),
    });

    let currentNow = T0;
    const store = createNutritionStore(client, {
      now: () => currentNow,
      windowStaggerMs: 0,
    });

    // First 14-day card open fetches 14 days
    const w1 = await store.getDaysWindow(TODAY, { days: 14 });
    expect(w1.days).toHaveLength(14);
    expect(w1.fromCache).toBe(false);
    expect(client.getDiary).toHaveBeenCalledTimes(14);

    // Re-opening 14-day card 2 minutes later -> 0 network calls
    currentNow = T0 + 2 * 60 * 1000;
    const w2 = await store.getDaysWindow(TODAY, { days: 14 });
    expect(w2.days).toHaveLength(14);
    expect(w2.fromCache).toBe(true);
    expect(client.getDiary).toHaveBeenCalledTimes(14);

    // Re-opening 14-day card 20 minutes later -> ONLY today re-fetched (1 call, NOT 14!)
    currentNow = T0 + 20 * 60 * 1000;
    const w3 = await store.getDaysWindow(TODAY, { days: 14 });
    expect(w3.days).toHaveLength(14);
    expect(client.getDiary).toHaveBeenCalledTimes(15);

    // Opening 35-day detailed analysis -> ONLY fetches the 21 older uncached days (15 + 21 = 36)
    const w35 = await store.getDaysWindow(TODAY, { days: 35 });
    expect(w35.days).toHaveLength(35);
    expect(client.getDiary).toHaveBeenCalledTimes(36);
  });
});

describe('nutritionStore write-through invalidation (FatSecret truth, never optimistic)', () => {
  const TODAY = '2026-11-28';
  const YESTERDAY = '2026-11-27';
  const T0 = Date.parse('2026-11-28T09:00:00Z');

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('does not insert an optimistic copy after POST /log; stores authoritative GET /diary response and marks fresh', async () => {
    const serverEntries: DiaryEntry[] = [makeEntry({ entryId: 'e1', calories: 300 })];

    const client = createMockClient({
      getDiary: vi.fn(async (date?: Date | string) => makeDay(String(date), [...serverEntries])),
      logFood: vi.fn(async (req: LogFoodRequest) => {
        // FatSecret server records authoritative calories (different from any client guess)
        serverEntries.push(
          makeEntry({
            entryId: 'e2_truth',
            foodId: req.foodId,
            name: 'Pirinç Pilavı (FatSecret Truth)',
            meal: req.meal,
            calories: 245,
          })
        );
        return {
          entryId: 'e2_truth',
          foodId: req.foodId,
          servingId: req.servingId,
          numberOfUnits: req.grams ?? 1,
          meal: req.meal,
          date: req.date,
          epochDay: dateToEpochDay(req.date),
        };
      }),
    });

    let currentNow = T0;
    const store = createNutritionStore(client, { now: () => currentNow });

    // Seed initial cached day
    const initial = await store.getDay(TODAY);
    expect(initial.day.totals.calories).toBe(300);

    // Log food 1 minute later
    currentNow = T0 + 60 * 1000;
    const writeRes = await store.logFood({
      date: TODAY,
      meal: 'Dinner',
      foodId: 'rice_1',
      servingId: 'sv1',
      grams: 150,
    });

    expect(writeRes.day.totals.calories).toBe(545);
    expect(writeRes.day.entries).toHaveLength(2);
    expect(writeRes.day.entries[1].name).toBe('Pirinç Pilavı (FatSecret Truth)');
    expect(writeRes.lastSyncedAt).toBe(currentNow);

    // Subsequent read within 5m hits fresh cache without extra GET /diary
    currentNow = T0 + 2 * 60 * 1000;
    const afterRead = await store.getDay(TODAY);
    expect(afterRead.fromCache).toBe(true);
    expect(afterRead.day.totals.calories).toBe(545);
    expect(client.getDiary).toHaveBeenCalledTimes(2); // initial + post-write truth
  });

  it('invalidates cached day (even immutable past day) when post-write GET /diary fails, without inserting optimistic entries', async () => {
    let failGetDiary = false;
    const serverEntries: DiaryEntry[] = [makeEntry({ entryId: 'e1', calories: 400 })];

    const client = createMockClient({
      getDiary: vi.fn(async (date?: Date | string) => {
        if (failGetDiary) throw new Error('Temporary 503');
        return makeDay(String(date), [...serverEntries]);
      }),
      logFood: vi.fn(async (req: LogFoodRequest) => {
        serverEntries.push(
          makeEntry({
            entryId: 'e2_server',
            foodId: req.foodId,
            calories: 250,
          })
        );
        return {
          entryId: 'e2_server',
          foodId: req.foodId,
          servingId: req.servingId,
          numberOfUnits: req.grams ?? 1,
          meal: req.meal,
          date: req.date,
          epochDay: dateToEpochDay(req.date),
        };
      }),
    });

    const store = createNutritionStore(client, { now: () => T0 });

    // Cache yesterday (past day = immutable normally)
    await store.getDay(YESTERDAY);
    expect(client.getDiary).toHaveBeenCalledTimes(1);

    // POST /log succeeds, but follow-up GET /diary fails
    failGetDiary = true;
    await expect(
      store.logFood({
        date: YESTERDAY,
        meal: 'Lunch',
        foodId: 'f2',
        servingId: 'sv1',
        grams: 100,
      })
    ).rejects.toThrow('Temporary 503');

    // Cache MUST NOT contain an optimistic copy; only the pre-write entry remains as invalidated fallback
    const peeked = await store.peekCachedDay(YESTERDAY);
    expect(peeked?.invalidated).toBe(true);
    expect(peeked?.day.entries).toHaveLength(1);

    // Once proxy recovers, getDay(YESTERDAY) MUST re-fetch despite yesterday being a past day!
    failGetDiary = false;
    const recovered = await store.getDay(YESTERDAY);
    expect(recovered.fromCache).toBe(false);
    expect(recovered.day.totals.calories).toBe(650);
    expect(recovered.day.entries).toHaveLength(2);
  });
});

describe('nutritionStore search cache TTL (24h) & permanent food servings cache', () => {
  const T0 = Date.parse('2026-11-28T09:00:00Z');

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('keys search cache by normalized query + limit, persists 24h in AsyncStorage, and expires at 24h', async () => {
    const mockResults = (tag: string): FoodSearchResult[] => [
      {
        foodId: `food_${tag}`,
        name: `Tavuk Göğsü (${tag})`,
        foodType: 'Generic',
        description: 'Per 100g - Calories: 165kcal',
      },
    ];

    let searchSeq = 0;
    const client = createMockClient({
      searchFoods: vi.fn(async () => {
        searchSeq += 1;
        return mockResults(`v${searchSeq}`);
      }),
    });

    let currentNow = T0;
    const store = createNutritionStore(client, { now: () => currentNow });

    // Normalized cache key treats Turkish diacritics, case, and whitespace identically
    expect(normalizeSearchCacheKey('  Tavuk   Göğsü ', 5)).toBe(
      normalizeSearchCacheKey('tavuk gogsu', 5)
    );
    expect(normalizeSearchCacheKey('tavuk gogsu', 5)).not.toBe(
      normalizeSearchCacheKey('tavuk gogsu', 10)
    );

    // Initial search hits proxy
    const r1 = await store.searchFoods('Tavuk Göğsü', { maxResults: 5 });
    expect(r1[0].foodId).toBe('food_v1');
    expect(client.searchFoods).toHaveBeenCalledTimes(1);

    // Equivalent normalized query 12h later (after clearing in-memory cache!) -> hits AsyncStorage
    currentNow = T0 + 12 * 60 * 60 * 1000;
    store.clearMemoryCache();
    const r2 = await store.searchFoods('  tavuk   gogsu ', { maxResults: 5 });
    expect(r2[0].foodId).toBe('food_v1');
    expect(client.searchFoods).toHaveBeenCalledTimes(1);

    // Different limit -> distinct cache key, hits proxy
    const rLimit10 = await store.searchFoods('tavuk gogsu', { maxResults: 10 });
    expect(rLimit10[0].foodId).toBe('food_v2');
    expect(client.searchFoods).toHaveBeenCalledTimes(2);

    // Exactly 24h after initial search -> TTL expired, re-fetches
    currentNow = T0 + SEARCH_CACHE_TTL_MS;
    const rExpired = await store.searchFoods('tavuk gogsu', { maxResults: 5 });
    expect(rExpired[0].foodId).toBe('food_v3');
    expect(client.searchFoods).toHaveBeenCalledTimes(3);
  });

  it('caches GET /food/:id servings permanently in memory and AsyncStorage', async () => {
    const client = createMockClient();
    let currentNow = T0;
    const store = createNutritionStore(client, { now: () => currentNow });

    const d1 = await store.getFood('33691');
    expect(d1.foodId).toBe('33691');
    expect(client.getFood).toHaveBeenCalledTimes(1);

    // 30 days later + cold start -> still served from permanent AsyncStorage cache (0 network calls)
    currentNow = T0 + 30 * 24 * 60 * 60 * 1000;
    store.clearMemoryCache();
    const d2 = await store.getFood('33691');
    expect(d2.foodId).toBe('33691');
    expect(d2.servings).toHaveLength(1);
    expect(client.getFood).toHaveBeenCalledTimes(1);
  });
});
