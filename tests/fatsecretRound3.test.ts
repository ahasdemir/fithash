import { describe, it, expect, vi, beforeEach } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  FatSecretClient,
  FatSecretClientError,
  createFatSecretClient,
} from '../src/services/fatsecret/client';
import { dateToEpochDay } from '../src/services/fatsecret/date';
import {
  UNDO_DELETE_WINDOW_MS,
  buildEditFoodEntryRequest,
  computeEditedEntryPreview,
  createSessionSaveUndoRecord,
  deleteDiaryEntry,
  deriveEntryEditModel,
  editDiaryEntry,
  formatDeleteConfirmation,
  isUndoRecordActive,
  undoConfirmSession,
  undoDeletedEntry,
} from '../src/services/fatsecret/entryActions';
import {
  buildComposerTextWithRecentFood,
  computeRecentFrequentFoods,
  formatEntryAmountLabel,
  readRecentFrequentFoodsFromCache,
} from '../src/services/fatsecret/recentFoods';
import {
  NUTRITION_ANALYTICS_WINDOW_PREFIX,
  createNutritionStore,
} from '../src/services/fatsecret/store';
import type { CustomBrandedFood } from '../src/services/fatsecret/searchCustomFoods';
import type {
  DiaryDay,
  DiaryEntry,
  EditFoodEntryRequest,
  EditFoodEntryResponse,
  EntryRowMutationStatus,
  FoodDetail,
  LogFoodRequest,
  LogFoodResponse,
} from '../src/services/fatsecret/types';

function makeEntry(overrides: Partial<DiaryEntry> = {}): DiaryEntry {
  return {
    entryId: overrides.entryId ?? 'e-100',
    foodId: overrides.foodId ?? '1641',
    servingId: overrides.servingId ?? '50321',
    name: overrides.name ?? 'Tavuk Göğsü',
    brandName: overrides.brandName,
    meal: overrides.meal ?? 'Lunch',
    servingDescription: overrides.servingDescription ?? '150 g',
    numberOfUnits: overrides.numberOfUnits ?? 150,
    calories: overrides.calories ?? 293,
    protein: overrides.protein ?? 44.3,
    carbs: overrides.carbs ?? 0,
    fat: overrides.fat ?? 11.6,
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

const CHICKEN_FOOD_DETAIL: FoodDetail = {
  foodId: '1641',
  name: 'Tavuk Göğsü',
  foodType: 'Generic',
  servings: [
    {
      servingId: '50321',
      description: '100 g',
      measurementDescription: 'g',
      metricAmount: 100,
      metricUnit: 'g',
      numberOfUnits: 100,
      calories: 195,
      protein: 29.55,
      carbs: 0,
      fat: 7.72,
      isGramBased: true,
      supportsGrams: true,
    },
  ],
};

const OATS_CUP_DETAIL: FoodDetail = {
  foodId: '4500',
  name: 'Yulaf Ezmesi',
  foodType: 'Generic',
  servings: [
    {
      servingId: 'sv_cup',
      description: '1 cup',
      measurementDescription: 'cup',
      metricAmount: 80,
      metricUnit: 'g',
      numberOfUnits: 1,
      calories: 300,
      protein: 10,
      carbs: 54,
      fat: 5,
      isGramBased: false,
      supportsGrams: true,
    },
  ],
};

const EGG_COUNT_ONLY_DETAIL: FoodDetail = {
  foodId: '3092',
  name: 'Haşlanmış Yumurta',
  foodType: 'Generic',
  servings: [
    {
      servingId: 'sv_egg',
      description: '1 large',
      measurementDescription: 'large',
      numberOfUnits: 1,
      calories: 78,
      protein: 6.3,
      carbs: 0.6,
      fat: 5.3,
      isGramBased: false,
      supportsGrams: false,
    },
  ],
};

describe('Round 3 — 1. Delete logged entry, per-row state, cache invalidation & 8s undo', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('formats Turkish delete confirmation message cleanly without duplicating food name', () => {
    const clean = formatDeleteConfirmation(
      makeEntry({ name: 'Tavuk Göğsü', servingDescription: '150 g', calories: 293 })
    );
    expect(clean.title).toBe('Kaydı sil?');
    expect(clean.message).toBe('150 g Tavuk Göğsü - 293 kcal');
    expect(clean.fullText).toBe('Kaydı sil? 150 g Tavuk Göğsü - 293 kcal');

    const withIncludedName = formatDeleteConfirmation(
      makeEntry({
        name: 'Tavuk Göğsü',
        servingDescription: '150 g Tavuk Göğsü',
        calories: 293,
      })
    );
    expect(withIncludedName.fullText).toBe('Kaydı sil? 150 g Tavuk Göğsü - 293 kcal');
  });

  it('transitions siliniyor -> silindi, invalidates today + analytics windows, re-reads day, and restores via 8s undo', async () => {
    const date = '2026-11-28';
    const entryA = makeEntry({ entryId: 'e-keep', name: 'Yulaf', calories: 300, numberOfUnits: 80, servingDescription: '80 g' });
    const entryB = makeEntry({
      entryId: 'e-del',
      foodId: '1641',
      servingId: '50321',
      name: 'Tavuk Göğsü',
      meal: 'Lunch',
      servingDescription: '150 g',
      numberOfUnits: 150,
      calories: 293,
      protein: 44.3,
      carbs: 0,
      fat: 11.6,
    });

    let serverEntries: DiaryEntry[] = [entryA, entryB];
    const logCalls: LogFoodRequest[] = [];

    const client: FatSecretClient = {
      baseUrl: 'https://direct.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => makeDay(date, [...serverEntries])),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => CHICKEN_FOOD_DETAIL),
      logFood: vi.fn(async (req: LogFoodRequest): Promise<LogFoodResponse> => {
        logCalls.push(req);
        const restored = makeEntry({
          entryId: 'e-restored-1',
          foodId: req.foodId,
          servingId: req.servingId,
          name: req.entryName ?? 'Tavuk Göğsü',
          meal: req.meal,
          servingDescription: `${req.numberOfUnits ?? req.grams} g`,
          numberOfUnits: req.numberOfUnits ?? req.grams ?? 150,
          calories: 293,
          protein: 44.3,
          carbs: 0,
          fat: 11.6,
        });
        serverEntries.push(restored);
        return {
          entryId: restored.entryId,
          date,
          epochDay: dateToEpochDay(date),
          meal: req.meal,
          foodId: req.foodId,
          servingId: req.servingId,
          numberOfUnits: restored.numberOfUnits,
        };
      }),
      deleteFoodEntry: vi.fn(async (entryId: string) => {
        serverEntries = serverEntries.filter(e => e.entryId !== entryId);
        return { deleted: true as const, entryId };
      }),
    };

    const store = createNutritionStore(client);
    // Prime day cache and a synthetic analytics window cache key
    await store.getDay(date);
    await AsyncStorage.setItem(`${NUTRITION_ANALYTICS_WINDOW_PREFIX}14d_${date}`, '{"cached":true}');
    const versionBefore = store.getAnalyticsCacheVersion();

    const rowStates: EntryRowMutationStatus[] = [];
    const t0 = 1_764_360_000_000;

    const delResult = await deleteDiaryEntry({
      entry: entryB,
      date,
      client,
      store,
      now: t0,
      onRowStateChange: status => rowStates.push(status),
    });

    expect(rowStates).toEqual(['siliniyor', 'silindi']);
    expect(delResult.status).toBe('silindi');
    expect(delResult.day?.entries).toHaveLength(1);
    expect(delResult.day?.totals.calories).toBe(300);
    expect(store.getAnalyticsCacheVersion()).toBeGreaterThan(versionBefore);
    expect(
      await AsyncStorage.getItem(`${NUTRITION_ANALYTICS_WINDOW_PREFIX}14d_${date}`)
    ).toBeNull();
    expect(delResult.undoRecord).toBeDefined();
    expect(delResult.undoRecord?.expiresAt).toBe(t0 + UNDO_DELETE_WINDOW_MS);

    // Undo within 5 seconds recreates with exact same food_id, serving_id, number_of_units, meal, date
    const undoRes = await undoDeletedEntry(delResult.undoRecord!, client, {
      store,
      now: t0 + 2500,
    });
    expect(undoRes.status).toBe('restored');
    expect(logCalls).toHaveLength(1);
    expect(logCalls[0]).toMatchObject({
      foodId: '1641',
      servingId: '50321',
      numberOfUnits: 150,
      meal: 'Lunch',
      date,
    });
    if (undoRes.status === 'restored') {
      expect(undoRes.day?.entries).toHaveLength(2);
      expect(undoRes.day?.totals.calories).toBe(593);
    }

    // Double-tap after consumed does nothing (0 extra network calls)
    const secondTap = await undoDeletedEntry(delResult.undoRecord!, client, {
      store,
      now: t0 + 3000,
    });
    expect(secondTap).toEqual({ status: 'expired' });
    expect(logCalls).toHaveLength(1);
  });

  it('stays active for 8 seconds and does NOTHING once the 8-second window expires', async () => {
    const date = '2026-11-28';
    const entry = makeEntry({ entryId: 'e-exp' });
    const logFood = vi.fn();

    const client: FatSecretClient = {
      baseUrl: 'https://direct.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => makeDay(date, [])),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => CHICKEN_FOOD_DETAIL),
      logFood,
      deleteFoodEntry: vi.fn(async () => ({ deleted: true as const, entryId: 'e-exp' })),
    };
    const store = createNutritionStore(client);
    const t0 = 1_764_360_000_000;

    const delResult = await deleteDiaryEntry({ entry, date, client, store, now: t0 });
    expect(delResult.status).toBe('silindi');
    expect(UNDO_DELETE_WINDOW_MS).toBe(8_000);

    // Still active at 7500 ms (past the old 5s cutoff)
    expect(isUndoRecordActive(delResult.undoRecord, t0 + 7500)).toBe(true);

    // 8001 ms later -> strictly expired
    expect(isUndoRecordActive(delResult.undoRecord, t0 + UNDO_DELETE_WINDOW_MS + 1)).toBe(false);
    const lateUndo = await undoDeletedEntry(delResult.undoRecord!, client, {
      store,
      now: t0 + UNDO_DELETE_WINDOW_MS + 1,
    });
    expect(lateUndo).toEqual({ status: 'expired' });
    expect(logFood).not.toHaveBeenCalled();
  });

  it('transitions siliniyor -> hata and keeps row intact when server disagrees', async () => {
    const date = '2026-11-28';
    const entry = makeEntry({ entryId: 'e-fail', calories: 293 });
    const getDiary = vi.fn(async () => makeDay(date, [entry]));

    const client: FatSecretClient = {
      baseUrl: 'https://direct.test',
      resolveQuery: q => q,
      getDiary,
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => CHICKEN_FOOD_DETAIL),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(async () => {
        throw new FatSecretClientError('HTTP_ERROR', 'Server refused delete', 500, 'UPSTREAM_ERROR');
      }),
    };
    const store = createNutritionStore(client);
    await store.getDay(date);

    const states: EntryRowMutationStatus[] = [];
    const res = await deleteDiaryEntry({
      entry,
      date,
      client,
      store,
      onRowStateChange: s => states.push(s),
    });

    expect(states).toEqual(['siliniyor', 'hata']);
    expect(res.status).toBe('hata');
    expect(res.undoRecord).toBeUndefined();
    // Cached diary STILL holds the entry — never optimistically dropped on failure
    const cached = await store.peekCachedDay(date);
    expect(cached?.day.entries).toHaveLength(1);
    expect(cached?.day.entries[0].entryId).toBe('e-fail');
  });

  it('retries undo with grams when proxy enforces USE_GRAMS_FOR_GRAM_SERVING', async () => {
    const date = '2026-11-28';
    const entry = makeEntry({ entryId: 'e-proxy', numberOfUnits: 150, servingId: '50321' });
    const logCalls: LogFoodRequest[] = [];

    const client: FatSecretClient = {
      baseUrl: 'https://proxy.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => makeDay(date, [entry])),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => CHICKEN_FOOD_DETAIL),
      logFood: vi.fn(async (req: LogFoodRequest) => {
        logCalls.push(req);
        if (req.numberOfUnits !== undefined) {
          throw new FatSecretClientError('HTTP_ERROR', 'Use grams', 400, 'USE_GRAMS_FOR_GRAM_SERVING');
        }
        return {
          entryId: 'e-restored-proxy',
          date,
          epochDay: dateToEpochDay(date),
          meal: req.meal,
          foodId: req.foodId,
          servingId: req.servingId,
          numberOfUnits: req.grams ?? 150,
        };
      }),
      deleteFoodEntry: vi.fn(async () => ({ deleted: true as const, entryId: 'e-proxy' })),
    };

    const store = createNutritionStore(client);
    const t0 = 1_764_360_000_000;
    const del = await deleteDiaryEntry({ entry, date, client, store, now: t0 });
    const undo = await undoDeletedEntry(del.undoRecord!, client, { store, now: t0 + 1000 });

    expect(undo.status).toBe('restored');
    expect(logCalls).toHaveLength(2);
    expect(logCalls[0].numberOfUnits).toBe(150);
    expect(logCalls[1].grams).toBe(150);
    expect(logCalls[1].numberOfUnits).toBeUndefined();
  });
});

describe('Round 3 — 2. Edit logged entry amount & meal (food_entry.edit + safe fallback + serving math)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('recomputes macros using exact logging serving math for gram, convertible cup, and count-only servings', () => {
    // Gram-based "100 g": 150 g -> 150 units (NEVER 1.5), macros scaled by 1.5x
    const chickenEntry = makeEntry({
      foodId: '1641',
      servingId: '50321',
      numberOfUnits: 100,
      servingDescription: '100 g',
      calories: 195,
    });
    const gramModel = deriveEntryEditModel(chickenEntry, CHICKEN_FOOD_DETAIL);
    expect(gramModel.inputMode).toBe('grams');
    expect(gramModel.initialAmount).toBe(100);
    const gramPreview = computeEditedEntryPreview(gramModel, 150);
    expect(gramPreview.conversionError).toBeNull();
    expect(gramPreview.convertedUnits).toBe(150);
    expect(gramPreview.macros.calories).toBe(293); // Math.round(195 * 1.5)
    expect(gramPreview.macros.protein).toBe(44.3);

    // Convertible cup ("1 cup" = 80 g): 0.5 cup entry -> prefilled 40 g -> editing to 120 g gives 1.5 cups & 450 kcal
    const oatsEntry = makeEntry({
      foodId: '4500',
      servingId: 'sv_cup',
      name: 'Yulaf Ezmesi',
      servingDescription: '0.5 cup',
      numberOfUnits: 0.5,
      calories: 150,
    });
    const cupModel = deriveEntryEditModel(oatsEntry, OATS_CUP_DETAIL);
    expect(cupModel.inputMode).toBe('grams');
    expect(cupModel.initialAmount).toBe(40);
    const cupPreview = computeEditedEntryPreview(cupModel, 120);
    expect(cupPreview.convertedUnits).toBe(1.5);
    expect(cupPreview.macros.calories).toBe(450);
    expect(cupPreview.macros.protein).toBe(15);

    // Non-convertible count ("1 large" egg): 2 -> 3 scales 3x
    const eggEntry = makeEntry({
      foodId: '3092',
      servingId: 'sv_egg',
      name: 'Haşlanmış Yumurta',
      servingDescription: '2 large',
      numberOfUnits: 2,
      calories: 156,
    });
    const countModel = deriveEntryEditModel(eggEntry, EGG_COUNT_ONLY_DETAIL);
    expect(countModel.inputMode).toBe('count');
    expect(countModel.initialAmount).toBe(2);
    const countPreview = computeEditedEntryPreview(countModel, 3);
    expect(countPreview.convertedUnits).toBe(3);
    expect(countPreview.macros.calories).toBe(234);

    const editReq = buildEditFoodEntryRequest({
      entry: chickenEntry,
      model: gramModel,
      amount: 150,
      meal: 'Dinner',
      date: '2026-11-28',
    });
    expect(editReq).toMatchObject({
      entryId: chickenEntry.entryId,
      foodId: '1641',
      servingId: '50321',
      grams: 150,
      meal: 'Dinner',
      date: '2026-11-28',
    });
  });

  it('uses native food_entry.edit in direct OAuth mode and returns strategy="food_entry.edit"', async () => {
    const calls: Array<{ method: string; body: URLSearchParams }> = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : String(input);
      const queryParams = new URL(urlStr).searchParams;
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const bodyParams = new URLSearchParams(bodyStr);
      const method = bodyParams.get('method') ?? queryParams.get('method') ?? '';
      calls.push({ method, body: bodyParams.get('method') ? bodyParams : queryParams });

      if (method === 'food.get.v4' || method === 'food.get') {
        return new Response(
          JSON.stringify({
            food: {
              food_id: '1641',
              food_name: 'Tavuk Göğsü',
              food_type: 'Generic',
              servings: {
                serving: {
                  serving_id: '50321',
                  serving_description: '100 g',
                  measurement_description: 'g',
                  metric_serving_amount: '100.000',
                  metric_serving_unit: 'g',
                  number_of_units: '100.000',
                  calories: '195',
                  protein: '29.55',
                  carbohydrate: '0',
                  fat: '7.72',
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'food_entry.edit') {
        return new Response(JSON.stringify({ success: { value: '1' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'food_entries.get' || method === 'food_entries.get.v2') {
        return new Response(
          JSON.stringify({
            food_entries: {
              food_entry: {
                food_entry_id: 'e-100',
                food_id: '1641',
                serving_id: '50321',
                food_entry_name: 'Tavuk Göğsü',
                food_entry_description: '150 g',
                meal: 'Dinner',
                number_of_units: '150.000',
                calories: '293',
                protein: '44.32',
                carbohydrate: '0',
                fat: '11.58',
                date_int: String(dateToEpochDay('2026-11-28')),
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Unexpected method ${method}`);
    }) as unknown as typeof fetch;

    const client = createFatSecretClient({
      credentials: {
        consumerKey: 'ck',
        consumerSecret: 'cs',
        oauthToken: 'at',
        oauthTokenSecret: 'ats',
      },
      fetchFn,
    });
    const store = createNutritionStore(client);
    const entry = makeEntry({ entryId: 'e-100', numberOfUnits: 100, calories: 195 });
    const model = deriveEntryEditModel(entry, CHICKEN_FOOD_DETAIL);

    const res = await editDiaryEntry({
      entry,
      model,
      amount: 150,
      meal: 'Dinner',
      date: '2026-11-28',
      client,
      store,
    });

    expect(res.edit.strategy).toBe('food_entry.edit');
    expect(res.edit.entryId).toBe('e-100');
    expect(res.edit.numberOfUnits).toBe(150);
    expect(res.day.entries[0].numberOfUnits).toBe(150);
    expect(res.day.entries[0].meal).toBe('Dinner');

    const editCall = calls.find(c => c.method === 'food_entry.edit');
    expect(editCall).toBeDefined();
    expect(editCall!.body.get('food_entry_id')).toBe('e-100');
    expect(editCall!.body.get('number_of_units')).toBe('150');
    expect(editCall!.body.get('meal')).toBe('dinner');
  });

  it('falls back to safe create -> verify -> delete when PATCH /diary/:entryId returns 404 NOT_FOUND', async () => {
    const seq: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      seq.push(`${method} ${new URL(url).pathname}`);

      if (method === 'PATCH' && url.includes('/diary/e-old')) {
        return new Response(
          JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }),
          { status: 404, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'POST' && url.includes('/log')) {
        return new Response(
          JSON.stringify({
            entryId: 'e-new-verified',
            date: '2026-11-28',
            epochDay: dateToEpochDay('2026-11-28'),
            meal: 'Dinner',
            foodId: '1641',
            servingId: '50321',
            numberOfUnits: 200,
            entryName: 'Tavuk Göğsü',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'GET' && url.includes('/diary')) {
        return new Response(
          JSON.stringify(
            makeDay('2026-11-28', [
              makeEntry({ entryId: 'e-old', numberOfUnits: 100 }),
              makeEntry({ entryId: 'e-new-verified', numberOfUnits: 200, meal: 'Dinner', calories: 390 }),
            ])
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (method === 'DELETE' && url.includes('/diary/e-old')) {
        return new Response(JSON.stringify({ deleted: true, entryId: 'e-old' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected call: ${method} ${url}`);
    }) as unknown as typeof fetch;

    const client = createFatSecretClient({
      baseUrl: 'https://proxy.example.test',
      fetchFn,
    });

    const editRes = await client.editFoodEntry!({
      entryId: 'e-old',
      foodId: '1641',
      servingId: '50321',
      grams: 200,
      meal: 'Dinner',
      date: '2026-11-28',
      entryName: 'Tavuk Göğsü',
    });

    expect(editRes.strategy).toBe('create_then_delete');
    expect(editRes.entryId).toBe('e-new-verified');
    // Strict order: PATCH (404) -> POST /log -> GET /diary (verify) -> DELETE /diary/e-old
    expect(seq).toEqual([
      'PATCH /diary/e-old',
      'POST /log',
      'GET /diary',
      'DELETE /diary/e-old',
    ]);
  });

  it('NEVER deletes the original entry during fallback if post-create verification fails', async () => {
    const seq: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      seq.push(`${method} ${new URL(url).pathname}`);

      if (method === 'PATCH') {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.includes('/log')) {
        return new Response(
          JSON.stringify({
            entryId: 'e-ghost',
            date: '2026-11-28',
            epochDay: dateToEpochDay('2026-11-28'),
            meal: 'Lunch',
            foodId: '1641',
            servingId: '50321',
            numberOfUnits: 200,
            entryName: 'Tavuk Göğsü',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.includes('/diary')) {
        // Server diary does NOT contain 'e-ghost'
        return new Response(
          JSON.stringify(makeDay('2026-11-28', [makeEntry({ entryId: 'e-old' })])),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Should never reach ${method} ${url}`);
    }) as unknown as typeof fetch;

    const client = createFatSecretClient({
      baseUrl: 'https://proxy.example.test',
      fetchFn,
    });

    await expect(
      client.editFoodEntry!({
        entryId: 'e-old',
        foodId: '1641',
        servingId: '50321',
        grams: 200,
        meal: 'Lunch',
        date: '2026-11-28',
      })
    ).rejects.toThrow();

    expect(seq.some(s => s.startsWith('DELETE'))).toBe(false);
  });
});

describe('Round 3 — 3. Recent & frequent foods (cache-only, zero network, custom badges, post-delete accuracy)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('ranks by frequency then recency, caps at 8, formats "Name · 150 g", and badges custom foods', () => {
    const customProteinBar: CustomBrandedFood = {
      id: 'cf-1',
      displayName: 'Züber Protein Bar',
      normalizedKey: 'zuber protein bar',
      brandName: 'Züber',
      boundFoodId: '9901',
      boundFoodName: 'Protein Bar',
      boundServingId: 'sv99',
      boundCalories: 200,
      createdAt: 1_764_000_000_000,
      updatedAt: 1_764_000_000_000,
    };

    const days: DiaryDay[] = [
      makeDay('2026-11-20', [
        makeEntry({ entryId: '1', foodId: '1641', name: 'Tavuk Göğsü', servingDescription: '120 g', numberOfUnits: 120 }),
        makeEntry({ entryId: '2', foodId: '9901', name: 'Züber Protein Bar', servingDescription: '1 bar', numberOfUnits: 1 }),
        makeEntry({ entryId: '3', foodId: '301', name: 'Muz', servingDescription: '1 piece', numberOfUnits: 1 }),
      ]),
      makeDay('2026-11-25', [
        makeEntry({ entryId: '4', foodId: '1641', name: 'Tavuk Göğsü', servingDescription: '150 g', numberOfUnits: 150 }),
        makeEntry({ entryId: '5', foodId: '9901', name: 'Züber Protein Bar', servingDescription: '2 bar', numberOfUnits: 2 }),
        makeEntry({ entryId: '6', foodId: '302', name: 'Elma', servingDescription: '1 piece', numberOfUnits: 1 }),
        makeEntry({ entryId: '7', foodId: '303', name: 'Süt', servingDescription: '200 ml', numberOfUnits: 200 }),
        makeEntry({ entryId: '8', foodId: '304', name: 'Pirinç', servingDescription: '100 g', numberOfUnits: 100 }),
        makeEntry({ entryId: '9', foodId: '305', name: 'Yoğurt', servingDescription: '150 g', numberOfUnits: 150 }),
        makeEntry({ entryId: '10', foodId: '306', name: 'Yumurta', servingDescription: '2 large', numberOfUnits: 2 }),
        makeEntry({ entryId: '11', foodId: '307', name: 'Badem', servingDescription: '30 g', numberOfUnits: 30 }),
        makeEntry({ entryId: '12', foodId: '308', name: 'Fıstık Ezmesi', servingDescription: '20 g', numberOfUnits: 20 }),
      ]),
    ];

    const ranked = computeRecentFrequentFoods(days, [customProteinBar], { limit: 8 });
    expect(ranked).toHaveLength(8);

    // Top 2 both have frequency 2 on 2026-11-25; Züber Protein Bar was logged after Tavuk Göğsü -> recency tie-breaker
    expect(ranked[0].name).toBe('Züber Protein Bar');
    expect(ranked[0].frequency).toBe(2);
    expect(ranked[0].isCustom).toBe(true);
    expect(ranked[0].chipLabel).toBe('Züber Protein Bar · 2 bar');

    expect(ranked[1].name).toBe('Tavuk Göğsü');
    expect(ranked[1].frequency).toBe(2);
    expect(ranked[1].isCustom).toBe(false);
    // Uses LAST amount logged (150 g on Nov 25, not 120 g on Nov 20)
    expect(ranked[1].chipLabel).toBe('Tavuk Göğsü · 150 g');

    // One-tap prefill produces composer text without any network call
    expect(buildComposerTextWithRecentFood('', ranked[1])).toBe('150 g Tavuk Göğsü');
    expect(buildComposerTextWithRecentFood('2 adet yumurta', ranked[1])).toBe(
      '2 adet yumurta, 150 g Tavuk Göğsü'
    );
    expect(formatEntryAmountLabel(makeEntry({ servingDescription: '200 ml Süt', numberOfUnits: 200 }))).toBe(
      '200 ml'
    );
  });

  it('renders from cached 14-day window with ZERO network calls and updates accurately after delete', async () => {
    const today = '2026-11-28';
    const yesterday = '2026-11-27';

    // Step 1: Populate cache via a working client
    let todayEntries: DiaryEntry[] = [
      makeEntry({ entryId: 'e-today-1', foodId: '1641', name: 'Tavuk Göğsü', servingDescription: '180 g', numberOfUnits: 180 }),
      makeEntry({ entryId: 'e-today-2', foodId: '501', name: 'Sadece Bugün Yiyeceği', servingDescription: '100 g', numberOfUnits: 100 }),
    ];
    const yesterdayEntries: DiaryEntry[] = [
      makeEntry({ entryId: 'e-yest-1', foodId: '1641', name: 'Tavuk Göğsü', servingDescription: '120 g', numberOfUnits: 120 }),
    ];

    const onlineClient: FatSecretClient = {
      baseUrl: 'https://online.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async (d?: Date | string) =>
        String(d) === yesterday ? makeDay(yesterday, yesterdayEntries) : makeDay(today, [...todayEntries])
      ),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => CHICKEN_FOOD_DETAIL),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(async (id: string) => {
        todayEntries = todayEntries.filter(e => e.entryId !== id);
        return { deleted: true as const, entryId: id };
      }),
    };

    const onlineStore = createNutritionStore(onlineClient);
    await onlineStore.getDay(yesterday);
    await onlineStore.getDay(today);

    // Step 2: Completely disable network — every client method throws NETWORK_DISABLED
    const networkDisabledClient: FatSecretClient = {
      baseUrl: 'https://offline.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => {
        throw new Error('NETWORK_DISABLED');
      }),
      searchFoods: vi.fn(async () => {
        throw new Error('NETWORK_DISABLED');
      }),
      getFood: vi.fn(async () => {
        throw new Error('NETWORK_DISABLED');
      }),
      logFood: vi.fn(async () => {
        throw new Error('NETWORK_DISABLED');
      }),
      deleteFoodEntry: vi.fn(async () => {
        throw new Error('NETWORK_DISABLED');
      }),
    };

    const offlineStore = createNutritionStore(networkDisabledClient);
    const cachedRecents = await readRecentFrequentFoodsFromCache(offlineStore, today, {
      days: 14,
      limit: 8,
      todayDate: today,
    });

    expect(networkDisabledClient.getDiary).not.toHaveBeenCalled();
    expect(cachedRecents.map(r => r.chipLabel)).toEqual([
      'Tavuk Göğsü · 180 g',
      'Sadece Bugün Yiyeceği · 100 g',
    ]);
    expect(cachedRecents[0].frequency).toBe(2);

    // Step 3: Delete today's two entries via online path and confirm recents immediately stay accurate
    await deleteDiaryEntry({ entry: todayEntries[1], date: today, client: onlineClient, store: onlineStore });
    await deleteDiaryEntry({ entry: todayEntries[0], date: today, client: onlineClient, store: onlineStore });

    // Re-read offline from cache: "Sadece Bugün Yiyeceği" is gone, and "Tavuk Göğsü" reverts to freq=1 & 120 g!
    const afterDeleteOfflineStore = createNutritionStore(networkDisabledClient);
    const recentsAfterDelete = await readRecentFrequentFoodsFromCache(
      afterDeleteOfflineStore,
      today,
      { days: 14, limit: 8, todayDate: today }
    );

    expect(networkDisabledClient.getDiary).not.toHaveBeenCalled();
    expect(recentsAfterDelete.map(r => r.chipLabel)).toEqual(['Tavuk Göğsü · 120 g']);
    expect(recentsAfterDelete[0].frequency).toBe(1);
  });
});

describe('Round 3 — 4. Whole confirm-session undo ("Tümünü geri al")', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('deletes STRICTLY the entries created by that confirm session and never touches earlier entries', async () => {
    const date = '2026-11-28';
    const preExisting = makeEntry({ entryId: 'e-existing-morning', name: 'Kahvaltı Yulaf', meal: 'Breakfast', calories: 320 });
    const sessionItem1 = makeEntry({ entryId: 'e-sess-1', name: 'Tavuk Göğsü', meal: 'Lunch', calories: 293 });
    const sessionItem2 = makeEntry({ entryId: 'e-sess-2', name: 'Pirinç Pilavı', meal: 'Lunch', calories: 240 });

    let serverEntries: DiaryEntry[] = [preExisting, sessionItem1, sessionItem2];
    const deletedIds: string[] = [];

    const client: FatSecretClient = {
      baseUrl: 'https://direct.test',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => makeDay(date, [...serverEntries])),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => CHICKEN_FOOD_DETAIL),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(async (id: string) => {
        deletedIds.push(id);
        serverEntries = serverEntries.filter(e => e.entryId !== id);
        return { deleted: true as const, entryId: id };
      }),
    };
    const store = createNutritionStore(client);
    const t0 = 1_764_360_000_000;

    const sessionRecord = createSessionSaveUndoRecord(['e-sess-1', 'e-sess-2'], date, t0);
    const undoRes = await undoConfirmSession(sessionRecord, client, {
      store,
      now: t0 + 1500,
    });

    expect(undoRes.status).toBe('undone');
    expect(deletedIds).toEqual(['e-sess-1', 'e-sess-2']);
    expect(deletedIds).not.toContain('e-existing-morning');
    if (undoRes.status === 'undone') {
      expect(undoRes.day?.entries).toHaveLength(1);
      expect(undoRes.day?.entries[0].entryId).toBe('e-existing-morning');
      expect(undoRes.day?.totals.calories).toBe(320);
    }

    // Expired tap after window does nothing
    const expiredRecord = createSessionSaveUndoRecord(['e-existing-morning'], date, t0, 5000);
    const expiredRes = await undoConfirmSession(expiredRecord, client, {
      store,
      now: t0 + 5001,
    });
    expect(expiredRes).toEqual({ status: 'expired' });
    expect(deletedIds).toEqual(['e-sess-1', 'e-sess-2']);
  });
});
