import { describe, it, expect, beforeEach, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  FatSecretClientError,
  createFatSecretClient,
} from '../src/services/fatsecret/client';
import {
  clearFatSecretCredentials,
  saveFatSecretCredentials,
} from '../src/services/fatsecret/credentials';
import { mapFatSecretErrorToTurkish } from '../src/services/fatsecret/logQueue';
import {
  FATSECRET_API_URL,
  FATSECRET_AUTH_INVALID_MESSAGE,
} from '../src/services/fatsecret/oauth1';
import {
  saveNutritionConnection,
  saveUseProxyMode,
} from '../src/services/settings/nutritionConnection';
import { __clearSecureStoreMock } from './setup/secureStoreMock';

const TEST_CREDS = {
  consumerKey: 'ck_direct_test',
  consumerSecret: 'cs_direct_test',
  oauthToken: 'ot_direct_test',
  oauthTokenSecret: 'ots_direct_test',
};

describe('Direct on-device FatSecret API transport', () => {
  beforeEach(async () => {
    __clearSecureStoreMock();
    await AsyncStorage.clear();
  });

  it('fetches diary day via food_entries.get with Europe/Istanbul epoch day and falls back to food_entries.get.v2 on error', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      // First call (food_entries.get) succeeds
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            food_entries: {
              food_entry: {
                food_entry_id: '101',
                food_id: '33691',
                serving_id: '3092',
                food_entry_name: 'Chicken Breast',
                meal: 'Lunch',
                food_entry_description: '200 g',
                number_of_units: '200',
                calories: '330',
                protein: '62',
                carbohydrate: '0',
                fat: '7.1',
                date_int: '20785',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      // Second call (food_entries.get) returns FatSecret error envelope -> triggers fallback
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 108, message: 'Deprecated method' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      // Fallback call (food_entries.get.v2) succeeds
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            food_entries: {
              food_entry: [
                {
                  food_entry_id: '102',
                  food_id: '999',
                  food_entry_name: 'Oats',
                  meal: 'Breakfast',
                  food_entry_description: '80 g',
                  number_of_units: '80',
                  calories: '304',
                  protein: '10.6',
                  carbohydrate: '54.4',
                  fat: '5.2',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const client = createFatSecretClient({
      credentials: TEST_CREDS,
      fetchFn: mockFetch,
    });

    const day1 = await client.getDiary('2026-11-28');
    expect(day1.date).toBe('2026-11-28');
    expect(day1.epochDay).toBe(20785);
    expect(day1.entries).toHaveLength(1);
    expect(day1.entries[0].entryId).toBe('101');
    expect(mockFetch.mock.calls[0][0]).toBe(FATSECRET_API_URL);
    expect(String(mockFetch.mock.calls[0][1]?.body)).toContain('method=food_entries.get');
    expect(String(mockFetch.mock.calls[0][1]?.body)).toContain('date=20785');
    expect(String(mockFetch.mock.calls[0][1]?.body)).toContain('format=json');

    // Fallback test: 2026-04-16T22:30:00Z is 2026-04-17 in Europe/Istanbul (UTC+3)
    const day2 = await client.getDiary(new Date('2026-04-16T22:30:00Z'));
    expect(day2.date).toBe('2026-04-17');
    expect(day2.entries).toHaveLength(1);
    expect(day2.entries[0].entryId).toBe('102');
    expect(String(mockFetch.mock.calls[1][1]?.body)).toContain('method=food_entries.get');
    expect(String(mockFetch.mock.calls[2][1]?.body)).toContain('method=food_entries.get.v2');
  });

  it('supports foods.search (with Turkish alias), food.get.v4, food_entry.create (grams + Istanbul date_int), and food_entry.delete', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      // 1. foods.search
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            foods: {
              food: {
                food_id: '33691',
                food_name: 'Chicken Breast',
                food_type: 'Generic',
                food_description:
                  'Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      // 2. food.get.v4
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            food: {
              food_id: '33691',
              food_name: 'Chicken Breast',
              food_type: 'Generic',
              servings: {
                serving: {
                  serving_id: '3092',
                  serving_description: '100 g',
                  measurement_description: 'g',
                  metric_serving_amount: '100.000',
                  metric_serving_unit: 'g',
                  number_of_units: '100.000',
                  calories: '165',
                  protein: '31.02',
                  carbohydrate: '0',
                  fat: '3.57',
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      // 3. food_entry.create (uses cached food detail from step 2 -> no extra food.get.v4 call!)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ food_entry_id: { value: '777888' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      // 4. food_entry.delete
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: { value: '1' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const client = createFatSecretClient({
      credentials: TEST_CREDS,
      fetchFn: mockFetch,
    });

    const results = await client.searchFoods('Tavuk Göğsü', { maxResults: 5 });
    expect(results).toHaveLength(1);
    expect(results[0].foodId).toBe('33691');
    expect(String(mockFetch.mock.calls[0][1]?.body)).toContain('method=foods.search');
    expect(String(mockFetch.mock.calls[0][1]?.body)).toContain(
      'search_expression=chicken%20breast'
    );
    expect(String(mockFetch.mock.calls[0][1]?.body)).toContain('max_results=5');

    const detail = await client.getFood('33691');
    expect(detail.foodId).toBe('33691');
    expect(detail.servings).toHaveLength(1);
    expect(String(mockFetch.mock.calls[1][1]?.body)).toContain('method=food.get.v4');
    expect(String(mockFetch.mock.calls[1][1]?.body)).toContain('food_id=33691');

    const logged = await client.logFood({
      date: '2026-11-28',
      meal: 'Lunch',
      foodId: '33691',
      servingId: '3092',
      grams: 200,
      entryName: 'HERMES ONDEVICE TEST - sil',
    });
    expect(logged).toEqual({
      entryId: '777888',
      foodId: '33691',
      servingId: '3092',
      numberOfUnits: 200,
      meal: 'Lunch',
      date: '2026-11-28',
      epochDay: 20785,
    });
    const createBody = String(mockFetch.mock.calls[2][1]?.body);
    expect(createBody).toContain('method=food_entry.create');
    expect(createBody).toContain('food_id=33691');
    expect(createBody).toContain('serving_id=3092');
    expect(createBody).toContain('number_of_units=200');
    expect(createBody).toContain('meal=lunch');
    expect(createBody).toContain('date=20785');
    expect(createBody).toContain('food_entry_name=HERMES%20ONDEVICE%20TEST%20-%20sil');

    const deleted = await client.deleteFoodEntry('777888');
    expect(deleted).toEqual({ deleted: true, entryId: '777888' });
    const deleteBody = String(mockFetch.mock.calls[3][1]?.body);
    expect(deleteBody).toContain('method=food_entry.delete');
    expect(deleteBody).toContain('food_entry_id=777888');
  });

  it('maps 401 and FatSecret invalid signature error envelope to Turkish auth message without fallback loop', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 8, message: 'Invalid signature' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

    const client = createFatSecretClient({
      credentials: TEST_CREDS,
      fetchFn: mockFetch,
    });

    let err1: unknown;
    try {
      await client.getDiary('2026-11-28');
    } catch (err) {
      err1 = err;
    }

    expect(err1).toBeInstanceOf(FatSecretClientError);
    expect((err1 as FatSecretClientError).status).toBe(401);
    expect((err1 as FatSecretClientError).serverCode).toBe('UPSTREAM_AUTH_ERROR');
    expect((err1 as FatSecretClientError).upstreamCode).toBe(8);
    expect((err1 as FatSecretClientError).message).toBe(FATSECRET_AUTH_INVALID_MESSAGE);
    // Must NOT fall back to food_entries.get.v2 on auth error
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const copy = mapFatSecretErrorToTurkish(err1);
    expect(copy.isAuthError).toBe(true);
    expect(copy.title).toBe(FATSECRET_AUTH_INVALID_MESSAGE);

    let err2: unknown;
    try {
      await client.searchFoods('oats');
    } catch (err) {
      err2 = err;
    }
    expect(err2).toBeInstanceOf(FatSecretClientError);
    expect((err2 as FatSecretClientError).status).toBe(401);
    expect((err2 as FatSecretClientError).message).toBe(FATSECRET_AUTH_INVALID_MESSAGE);
  });

  it('defaults to direct on-device OAuth1 when credentials exist and only switches to proxy when useProxy toggle is ON', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async url => {
      if (String(url).startsWith(FATSECRET_API_URL)) {
        return new Response(JSON.stringify({ food_entries: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ date: '2026-11-28', epochDay: 20785, entries: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    await saveFatSecretCredentials(TEST_CREDS);
    await saveNutritionConnection({ proxyUrl: 'http://192.168.0.3:8790', apiKey: '' });

    const client = createFatSecretClient({ fetchFn: mockFetch });

    // 1. Default useProxy=false -> hits FatSecret directly even though a proxy URL exists
    await client.getDiary('2026-11-28');
    expect(mockFetch.mock.calls[0][0]).toBe(FATSECRET_API_URL);

    // 2. Enable advanced proxy toggle -> switches to proxy
    await saveUseProxyMode(true);
    await client.getDiary('2026-11-28');
    expect(mockFetch.mock.calls[1][0]).toBe('http://192.168.0.3:8790/diary?date=2026-11-28');

    // 3. Disable toggle -> back to direct FatSecret
    await saveUseProxyMode(false);
    await client.getDiary('2026-11-28');
    expect(mockFetch.mock.calls[2][0]).toBe(FATSECRET_API_URL);

    // 4. Clearing credentials leaves no direct creds
    await clearFatSecretCredentials();
  });
});
