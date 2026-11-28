import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createFatSecretClient,
  FatSecretClientError,
  mapDiaryResponse,
  mapFoodSearchResponse,
  parseFoodDescription,
  resolveSearchQuery,
} from '../src/services/fatsecret/client';
import {
  clearNutritionConnection,
  saveNutritionConnection,
} from '../src/services/settings/nutritionConnection';

describe('FatSecret response mapping', () => {
  it('maps normalized proxy diary responses and groups entries by meal with macro totals', () => {
    const day = mapDiaryResponse(
      {
        date: '2026-11-28',
        epochDay: 20785,
        entries: [
          {
            entryId: 'e1',
            foodId: 'f1',
            servingId: 's1',
            name: 'Rolled Oats',
            meal: 'Breakfast',
            servingDescription: '80 g',
            numberOfUnits: 80,
            calories: 304,
            protein: 10.6,
            carbs: 54.4,
            fat: 5.2,
          },
          {
            entryId: 'e2',
            foodId: 'f2',
            servingId: 's2',
            name: 'Chicken Breast',
            meal: 'Lunch',
            servingDescription: '200 g',
            numberOfUnits: 200,
            calories: 330,
            protein: 62.0,
            carbs: 0,
            fat: 7.1,
          },
          {
            entryId: 'e3',
            foodId: 'f3',
            name: 'Banana',
            meal: 'Snack',
            servingDescription: '1 medium',
            numberOfUnits: 1,
            calories: 105,
            protein: 1.3,
            carbs: 27,
            fat: 0.4,
          },
        ],
      },
      '2026-11-28'
    );

    expect(day.date).toBe('2026-11-28');
    expect(day.epochDay).toBe(20785);
    expect(day.entries).toHaveLength(3);
    expect(day.meals.Breakfast).toHaveLength(1);
    expect(day.meals.Lunch).toHaveLength(1);
    expect(day.meals.Dinner).toHaveLength(0);
    expect(day.meals.Other).toHaveLength(1);
    expect(day.meals.Other[0].name).toBe('Banana');

    expect(day.totals).toEqual({
      calories: 739,
      protein: 73.9,
      carbs: 81.4,
      fat: 12.7,
    });
  });

  it('maps raw FatSecret food_entries single-object and empty payloads with string numbers', () => {
    const singleEntryDay = mapDiaryResponse(
      {
        food_entries: {
          food_entry: {
            food_entry_id: '555',
            food_id: '33691',
            serving_id: '3092',
            food_entry_name: 'Eggs',
            meal: 'breakfast',
            food_entry_description: '3 large',
            number_of_units: '3.00',
            calories: '216',
            protein: '18.84',
            carbohydrate: '1.08',
            fat: '14.25',
            date_int: '20785',
          },
        },
      },
      '2026-11-28'
    );

    expect(singleEntryDay.entries).toHaveLength(1);
    expect(singleEntryDay.entries[0]).toMatchObject({
      entryId: '555',
      foodId: '33691',
      servingId: '3092',
      name: 'Eggs',
      meal: 'Breakfast',
      servingDescription: '3 large',
      numberOfUnits: 3,
      calories: 216,
      protein: 18.84,
      carbs: 1.08,
      fat: 14.25,
      dateInt: 20785,
    });
    expect(singleEntryDay.meals.Breakfast).toHaveLength(1);

    const emptyDay = mapDiaryResponse({ food_entries: null }, '2026-11-28');
    expect(emptyDay.entries).toEqual([]);
    expect(emptyDay.totals).toEqual({ calories: 0, protein: 0, carbs: 0, fat: 0 });
  });

  it('parses FatSecret food_description macros and maps single/array search payloads', () => {
    const parsed = parseFoodDescription(
      'Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g'
    );
    expect(parsed).toEqual({
      servingDescription: '100g',
      calories: 165,
      fat: 3.57,
      carbs: 0,
      protein: 31.02,
    });

    // Raw FatSecret shape with single object instead of array
    const rawSingle = mapFoodSearchResponse({
      foods: {
        food: {
          food_id: '33691',
          food_name: 'Chicken Breast',
          food_type: 'Generic',
          food_description:
            'Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g',
          food_url: 'https://www.fatsecret.com/calories-nutrition/generic/chicken-breast',
        },
      },
    });

    expect(rawSingle).toHaveLength(1);
    expect(rawSingle[0]).toMatchObject({
      foodId: '33691',
      name: 'Chicken Breast',
      foodType: 'Generic',
      servingDescription: '100g',
      calories: 165,
      protein: 31.02,
      carbs: 0,
      fat: 3.57,
    });

    // Normalized proxy shape with explicit fields and servings
    const normalized = mapFoodSearchResponse({
      results: [
        {
          foodId: '101',
          name: 'Greek Yogurt',
          brandName: 'Sütaş',
          foodType: 'Brand',
          description: 'Per 100g - Calories: 97kcal',
          servingDescription: '100 g',
          calories: 97,
          protein: 9,
          carbs: 3.6,
          fat: 5,
          servings: [
            {
              servingId: 'sv1',
              description: '100 g',
              measurementDescription: 'g',
              metricAmount: 100,
              metricUnit: 'g',
              numberOfUnits: 100,
              calories: 97,
              protein: 9,
              carbs: 3.6,
              fat: 5,
            },
          ],
        },
      ],
    });

    expect(normalized).toHaveLength(1);
    expect(normalized[0].brandName).toBe('Sütaş');
    expect(normalized[0].servings?.[0].measurementDescription).toBe('g');
  });
});

describe('Turkish-to-English search alias resolution', () => {
  it('resolves exact, Turkish-cased, and diacritic-folded aliases without corrupting substrings', () => {
    const aliases = {
      'tavuk göğsü': 'chicken breast',
      'süt': 'milk',
      'ıspanak': 'spinach',
      'yumurta': 'egg',
    };

    expect(resolveSearchQuery('Tavuk Göğsü', aliases)).toBe('chicken breast');
    expect(resolveSearchQuery('tavuk gogsu', aliases)).toBe('chicken breast');
    expect(resolveSearchQuery('ISPANAK', aliases)).toBe('spinach');
    expect(resolveSearchQuery('haşlanmış yumurta', aliases)).toBe('haslanmis egg');

    // "süt" must NOT match inside "sütlaç"
    expect(resolveSearchQuery('sütlaç', aliases)).toBe('sütlaç');
    // Unmapped English query stays verbatim
    expect(resolveSearchQuery('Whey Protein Isolate', aliases)).toBe('Whey Protein Isolate');
  });
});

describe('createFatSecretClient HTTP behavior', () => {
  it('calls GET /diary?date=YYYY-MM-DD and GET /search?q= with resolved Turkish aliases and no secrets', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            date: '2026-11-28',
            epochDay: 20785,
            entries: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            query: 'chicken breast',
            results: [
              {
                foodId: '33691',
                name: 'Chicken Breast',
                foodType: 'Generic',
                description:
                  'Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const client = createFatSecretClient({
      baseUrl: 'https://proxy.fithash.example/',
      aliases: { 'mercimek çorbası': 'lentil soup' },
      fetchFn: mockFetch,
    });

    const diary = await client.getDiary('2026-11-28');
    expect(diary.date).toBe('2026-11-28');
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://proxy.fithash.example/diary?date=2026-11-28',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
    );

    const foods = await client.searchFoods('Tavuk Göğsü', { maxResults: 10 });
    expect(foods).toHaveLength(1);
    expect(foods[0].calories).toBe(165);
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://proxy.fithash.example/search?q=chicken+breast&maxResults=10',
      expect.objectContaining({ method: 'GET' })
    );

    // Custom alias merged over defaults also works
    expect(client.resolveQuery('Mercimek Çorbası')).toBe('lentil soup');

    // Empty query does not invoke fetch
    const empty = await client.searchFoods('   ');
    expect(empty).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('supports GET /food/:id, POST /log with Idempotency-Key + Bearer auth, and DELETE /diary/:entryId', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    mockFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            food_id: '33691',
            name: 'Chicken Breast',
            brand: null,
            food_type: 'Generic',
            servings: [
              {
                serving_id: '3092',
                description: '100 g',
                measurement_description: 'g',
                metric_serving_amount: 100,
                metric_serving_unit: 'g',
                number_of_units: 100,
                kcal: 165,
                macros: { protein: 31, carbs: 0, fat: 3.6 },
                is_gram_based: true,
                supports_grams: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            food_entry_id: '987654',
            food_id: '33691',
            serving_id: '3092',
            number_of_units: 150,
            meal: 'Lunch',
            date: '2026-11-28',
            epoch_day: 20785,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ deleted: true, entry_id: '987654' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const client = createFatSecretClient({
      baseUrl: 'https://proxy.fithash.example',
      apiKey: 'secret-token-123',
      fetchFn: mockFetch,
    });

    const detail = await client.getFood('33691');
    expect(detail.foodId).toBe('33691');
    expect(detail.servings[0]).toMatchObject({
      servingId: '3092',
      calories: 165,
      protein: 31,
      isGramBased: true,
    });

    const logged = await client.logFood({
      date: '2026-11-28',
      meal: 'Lunch',
      foodId: '33691',
      servingId: '3092',
      grams: 150,
      entryName: 'HERMES TEST - sil',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
    });
    expect(logged.entryId).toBe('987654');
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://proxy.fithash.example/log',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer secret-token-123',
          'Idempotency-Key': '11111111-1111-4111-8111-111111111111',
        }),
      })
    );

    const del = await client.deleteFoodEntry('987654');
    expect(del).toEqual({ deleted: true, entryId: '987654' });
  });

  it('surfaces structured FatSecretClientError with serverCode on HTTP and network failures', async () => {
    const httpErrorFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 'UPSTREAM_AUTH_ERROR', message: 'Upstream unavailable' },
        }),
        { status: 401 }
      )
    );

    const client1 = createFatSecretClient({
      baseUrl: 'https://proxy.fithash.example',
      fetchFn: httpErrorFetch,
    });

    await expect(client1.getDiary('2026-11-28')).rejects.toMatchObject({
      name: 'FatSecretClientError',
      code: 'HTTP_ERROR',
      status: 401,
      serverCode: 'UPSTREAM_AUTH_ERROR',
      isRetryable: false,
      message: 'Upstream unavailable',
    });

    const networkErrorFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Network request failed'));

    const client2 = createFatSecretClient({
      baseUrl: 'https://proxy.fithash.example',
      fetchFn: networkErrorFetch,
      retryDelaysMs: [],
    });

    await expect(client2.searchFoods('egg')).rejects.toBeInstanceOf(FatSecretClientError);
  });
});

describe('createFatSecretClient runtime connection resolution', () => {
  const originalEnvUrl = process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL;
  const originalEnvKey = process.env.EXPO_PUBLIC_FATSECRET_PROXY_API_KEY;

  beforeEach(async () => {
    await AsyncStorage.clear();
    delete process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL;
    delete process.env.EXPO_PUBLIC_FATSECRET_PROXY_API_KEY;
  });

  afterEach(async () => {
    await AsyncStorage.clear();
    if (originalEnvUrl === undefined) {
      delete process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL;
    } else {
      process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL = originalEnvUrl;
    }
    if (originalEnvKey === undefined) {
      delete process.env.EXPO_PUBLIC_FATSECRET_PROXY_API_KEY;
    } else {
      process.env.EXPO_PUBLIC_FATSECRET_PROXY_API_KEY = originalEnvKey;
    }
  });

  it('resolves runtime > env > null at request time on the same client instance without reload', async () => {
    const okDiary = () =>
      new Response(
        JSON.stringify({ date: '2026-11-28', epochDay: 20785, entries: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => okDiary());

    // Instantiate ONCE before any settings or env vars exist.
    const client = createFatSecretClient({ fetchFn: mockFetch });

    // 1. Neither runtime nor env -> CONFIG_ERROR without calling fetch
    await expect(client.getDiary('2026-11-28')).rejects.toMatchObject({
      name: 'FatSecretClientError',
      code: 'CONFIG_ERROR',
    });
    expect(mockFetch).not.toHaveBeenCalled();

    // 2. Env fallback set -> same client immediately picks it up
    process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL = 'https://env-proxy.example/';
    process.env.EXPO_PUBLIC_FATSECRET_PROXY_API_KEY = 'env-secret';

    await client.getDiary('2026-11-28');
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://env-proxy.example/diary?date=2026-11-28',
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer env-secret',
        },
      })
    );

    // 3. Runtime override saved -> same client immediately switches URL + key
    await saveNutritionConnection({
      proxyUrl: 'http://192.168.0.3:8790/',
      apiKey: 'runtime-secret',
    });

    await client.getDiary('2026-11-28');
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'http://192.168.0.3:8790/diary?date=2026-11-28',
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer runtime-secret',
        },
      })
    );

    // 4. Runtime override with empty key -> Authorization header is omitted completely
    await saveNutritionConnection({
      proxyUrl: 'http://127.0.0.1:8790',
      apiKey: '',
    });

    await client.getDiary('2026-11-28');
    const thirdCallInit = mockFetch.mock.calls[2][1];
    expect(mockFetch.mock.calls[2][0]).toBe('http://127.0.0.1:8790/diary?date=2026-11-28');
    expect(thirdCallInit?.headers).toEqual({ Accept: 'application/json' });
    expect('Authorization' in ((thirdCallInit?.headers as Record<string, string>) ?? {})).toBe(false);

    // 5. Clearing runtime override -> falls back to env on the very next request
    await clearNutritionConnection();

    await client.getDiary('2026-11-28');
    expect(mockFetch).toHaveBeenNthCalledWith(
      4,
      'https://env-proxy.example/diary?date=2026-11-28',
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer env-secret',
        },
      })
    );
  });
});
