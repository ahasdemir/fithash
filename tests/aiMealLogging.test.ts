import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { __clearSecureStoreMock } from './setup/secureStoreMock';
import {
  AI_FALLBACK_TOAST,
  AI_SECURE_STORE_KEYS,
  AiBadOutputError,
  AiNotConfiguredError,
  AiTimeoutError,
  AiUpstreamError,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_TIMEOUT_MS,
  GEMINI_RESPONSE_SCHEMA,
  clearAiKey,
  getAiKey,
  getAiModel,
  hasAiKey,
  parseMealText,
  setAiKey,
  setAiModel,
  submitMealText,
} from '../src/services/ai';
import {
  DiaryDay,
  DiaryEntry,
  FatSecretClient,
  FoodDetail,
  FoodSearchResult,
  LogFoodRequest,
  LogFoodResponse,
  fatSecretClient,
} from '../src/services/fatsecret';

const TEST_API_KEY = 'AIzaSyTestSecretKey987654321';

function makeGeminiResponse(
  modelOutput: unknown,
  opts: { status?: number; rawBody?: string; thinkingPart?: string } = {}
): Response {
  const status = opts.status ?? 200;
  if (opts.rawBody !== undefined) {
    return new Response(opts.rawBody, {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const text =
    typeof modelOutput === 'string' ? modelOutput : JSON.stringify(modelOutput);
  const parts: Array<{ text: string; thought?: boolean }> = [];
  if (opts.thinkingPart) {
    parts.push({ text: opts.thinkingPart, thought: true });
  }
  parts.push({ text });
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts } }],
    }),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    }
  );
}

function makeEmptyDiary(date: string): DiaryDay {
  return {
    date,
    epochDay: 20788,
    entries: [],
    totals: { calories: 0, protein: 0, carbs: 0, fat: 0 },
    meals: { Breakfast: [], Lunch: [], Dinner: [], Other: [] },
    verificationStatus: 'verified',
  };
}

function createMockFatSecretClient(opts?: {
  initialEntries?: DiaryEntry[];
  searchMap?: Record<string, FoodSearchResult[]>;
  foodMap?: Record<string, FoodDetail>;
}) {
  const entries: DiaryEntry[] = [...(opts?.initialEntries ?? [])];
  let nextEntryNum = 100;

  const defaultFoods: Record<string, FoodDetail> = {
    '1001': {
      foodId: '1001',
      name: 'Chicken Breast (Cooked)',
      foodType: 'Generic',
      servings: [
        {
          servingId: 's-1001',
          description: '100 g',
          measurementDescription: 'g',
          metricAmount: 100,
          metricUnit: 'g',
          numberOfUnits: 100,
          calories: 165,
          protein: 31,
          carbs: 0,
          fat: 3.6,
        },
      ],
    },
    '1002': {
      foodId: '1002',
      name: 'Plain Yogurt',
      foodType: 'Generic',
      servings: [
        {
          servingId: 's-1002',
          description: '100 g',
          measurementDescription: 'g',
          metricAmount: 100,
          metricUnit: 'g',
          numberOfUnits: 100,
          calories: 61,
          protein: 3.5,
          carbs: 4.7,
          fat: 3.3,
        },
      ],
    },
    '1003': {
      foodId: '1003',
      name: 'Whole Wheat Bread',
      foodType: 'Generic',
      servings: [
        {
          servingId: 's-1003',
          description: '100 g',
          measurementDescription: 'g',
          metricAmount: 100,
          metricUnit: 'g',
          numberOfUnits: 100,
          calories: 247,
          protein: 13,
          carbs: 41,
          fat: 3.4,
        },
      ],
    },
    ...(opts?.foodMap ?? {}),
  };

  const buildDiary = (date: string): DiaryDay => {
    const day = makeEmptyDiary(date);
    for (const e of entries) {
      day.entries.push(e);
      day.meals[e.meal].push(e);
      day.totals.calories += e.calories;
      day.totals.protein += e.protein;
      day.totals.carbs += e.carbs;
      day.totals.fat += e.fat;
    }
    return day;
  };

  const getDiary = vi.fn(async (date?: Date | string): Promise<DiaryDay> => {
    const d = typeof date === 'string' ? date : '2026-12-01';
    return buildDiary(d);
  });

  const searchFoods = vi.fn(async (query: string): Promise<FoodSearchResult[]> => {
    const q = query.toLowerCase();
    if (opts?.searchMap) {
      for (const [key, res] of Object.entries(opts.searchMap)) {
        if (q.includes(key.toLowerCase())) return res;
      }
    }
    if (q.includes('chicken') || q.includes('tavuk')) {
      return [
        {
          foodId: '1001',
          name: 'Chicken Breast (Cooked)',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 165kcal | Fat: 3.60g | Carbs: 0.00g | Protein: 31.00g',
        },
      ];
    }
    if (q.includes('yogurt') || q.includes('yoğurt')) {
      return [
        {
          foodId: '1002',
          name: 'Plain Yogurt',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 61kcal | Fat: 3.30g | Carbs: 4.70g | Protein: 3.50g',
        },
      ];
    }
    if (q.includes('bread') || q.includes('ekmek')) {
      return [
        {
          foodId: '1003',
          name: 'Whole Wheat Bread',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 247kcal | Fat: 3.40g | Carbs: 41.00g | Protein: 13.00g',
        },
      ];
    }
    return [];
  });

  const getFood = vi.fn(async (foodId: string): Promise<FoodDetail> => {
    const food = defaultFoods[foodId];
    if (!food) {
      throw new Error(`Unknown food ${foodId}`);
    }
    return food;
  });

  const logFood = vi.fn(async (req: LogFoodRequest): Promise<LogFoodResponse> => {
    const food = defaultFoods[req.foodId];
    const serving =
      food?.servings.find(s => s.servingId === req.servingId) ?? food?.servings[0];
    const units = req.numberOfUnits ?? 1;
    const baseUnits = serving?.numberOfUnits ?? 1;
    const ratio = baseUnits > 0 ? units / baseUnits : units;
    const entryId = `entry-${nextEntryNum++}`;
    entries.push({
      entryId,
      foodId: req.foodId,
      name: req.entryName ?? food?.name ?? 'Food',
      meal: req.meal,
      calories: (serving?.calories ?? 100) * ratio,
      protein: (serving?.protein ?? 10) * ratio,
      carbs: (serving?.carbs ?? 10) * ratio,
      fat: (serving?.fat ?? 5) * ratio,
      servingDescription: `${Math.round((serving?.metricAmount ?? 100) * ratio)} g`,
      numberOfUnits: units,
      servingId: req.servingId,
    });
    return {
      entryId,
      date: req.date ?? '2026-12-01',
      epochDay: 20788,
      meal: req.meal,
      foodId: req.foodId,
      servingId: req.servingId,
      numberOfUnits: units,
    };
  });

  const deleteFoodEntry = vi.fn(async (entryId: string) => ({
    deleted: true,
    entryId,
  }));

  const client: FatSecretClient = {
    baseUrl: 'https://fatsecret.mock',
    getDiary,
    searchFoods,
    getFood,
    logFood,
    deleteFoodEntry,
    resolveQuery: (query, overrideAliases) =>
      fatSecretClient.resolveQuery(query, overrideAliases),
  };

  return { client, getDiary, searchFoods, getFood, logFood, entries };
}

describe('AI keyStore (expo-secure-store)', () => {
  beforeEach(async () => {
    __clearSecureStoreMock();
    await AsyncStorage.clear();
  });

  it('stores, reads, checks, and clears the API key without touching AsyncStorage', async () => {
    expect(await hasAiKey()).toBe(false);
    expect(await getAiKey()).toBeNull();

    await setAiKey(`  ${TEST_API_KEY}  `);
    expect(await hasAiKey()).toBe(true);
    expect(await getAiKey()).toBe(TEST_API_KEY);

    // Key must NEVER be written to AsyncStorage
    const asyncKeys = await AsyncStorage.getAllKeys();
    expect(asyncKeys).toEqual([]);

    await clearAiKey();
    expect(await hasAiKey()).toBe(false);
    expect(await getAiKey()).toBeNull();
  });

  it('rejects empty or whitespace-only API keys', async () => {
    await expect(setAiKey('   ')).rejects.toThrow();
    expect(await hasAiKey()).toBe(false);
  });

  it('defaults model to gemini-3.5-flash and persists custom models', async () => {
    expect(await getAiModel()).toBe(DEFAULT_AI_MODEL);
    expect(DEFAULT_AI_MODEL).toBe('gemini-3.5-flash');

    await setAiModel('gemini-2.5-pro');
    expect(await getAiModel()).toBe('gemini-2.5-pro');

    // Empty resets to default
    await setAiModel('   ');
    expect(await getAiModel()).toBe('gemini-3.5-flash');

    // SecureStore keys satisfy expo-secure-store's strict key regex
    expect(AI_SECURE_STORE_KEYS.apiKey).toMatch(/^[\w.-]+$/);
    expect(AI_SECURE_STORE_KEYS.model).toMatch(/^[\w.-]+$/);
  });
});

describe('geminiText parseMealText', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __clearSecureStoreMock();
    vi.useRealTimers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('happy path: calls Gemini directly and maps model JSON to AiMealItem[]', async () => {
    await setAiKey(TEST_API_KEY);
    await setAiModel('gemini-3.5-flash');

    const fetchMock = vi.fn(async () =>
      makeGeminiResponse(
        {
          items: [
            {
              food_name: 'tavuk göğsü',
              grams: 150.4,
              confidence: 'high',
              cooking_state: 'cooked',
              note: 'pişmiş ağırlık varsayıldı',
            },
            {
              food_name: 'yoğurt',
              grams: 200,
              confidence: 'medium',
              cooking_state: null,
              note: '1 kase',
            },
            {
              food_name: 'ekmek',
              grams: 60,
              confidence: 'high',
              cooking_state: 'packaged',
              note: null,
            },
          ],
        },
        { thinkingPart: 'internal reasoning that must be ignored' }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const items = await parseMealText('150 g tavuk, bir kase yoğurt, 2 dilim ekmek');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent?key=${encodeURIComponent(TEST_API_KEY)}`
    );
    expect(init.method).toBe('POST');

    const body = JSON.parse(init.body as string);
    expect(body.generationConfig).toEqual({
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: GEMINI_RESPONSE_SCHEMA,
    });
    expect(body.systemInstruction.parts[0].text).toContain('Turkish home cooking');
    expect(body.systemInstruction.parts[0].text).toContain('raw vs cooked weight');

    expect(items).toEqual([
      {
        food_name: 'tavuk göğsü',
        grams: 150,
        confidence: 'high',
        cooking_state: 'cooked',
        note: 'pişmiş ağırlık varsayıldı',
      },
      {
        food_name: 'yoğurt',
        grams: 200,
        confidence: 'medium',
        cooking_state: null,
        note: '1 kase',
      },
      {
        food_name: 'ekmek',
        grams: 60,
        confidence: 'high',
        cooking_state: 'packaged',
        note: null,
      },
    ]);
  });

  it('no key -> throws AiNotConfiguredError with zero network calls', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(parseMealText('150 g tavuk')).rejects.toBeInstanceOf(
      AiNotConfiguredError
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('403 and 400 -> throws AiUpstreamError with status and redacts API key', async () => {
    await setAiKey(TEST_API_KEY);

    for (const status of [403, 400]) {
      globalThis.fetch = vi.fn(async () =>
        makeGeminiResponse(null, {
          status,
          rawBody: JSON.stringify({
            error: {
              code: status,
              message: `API key ${TEST_API_KEY} rejected`,
            },
          }),
        })
      ) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await parseMealText('150 g tavuk');
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(AiUpstreamError);
      expect((caught as AiUpstreamError).status).toBe(status);
      expect((caught as AiUpstreamError).message).not.toContain(TEST_API_KEY);
    }
  });

  it('malformed JSON and invalid schema -> throws AiBadOutputError', async () => {
    await setAiKey(TEST_API_KEY);

    // 1. Truncated JSON inside candidate text
    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse('{"items":[{"food_name":"tavuk"')
    ) as unknown as typeof fetch;
    await expect(parseMealText('150 g tavuk')).rejects.toBeInstanceOf(AiBadOutputError);

    // 2. Non-JSON upstream envelope
    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse(null, { status: 200, rawBody: '<html>error</html>' })
    ) as unknown as typeof fetch;
    await expect(parseMealText('150 g tavuk')).rejects.toBeInstanceOf(AiBadOutputError);

    // 3. Empty items array (violates 1..12)
    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse({ items: [] })
    ) as unknown as typeof fetch;
    await expect(parseMealText('150 g tavuk')).rejects.toBeInstanceOf(AiBadOutputError);

    // 4. Grams out of range (violates 1..2000)
    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse({
        items: [
          {
            food_name: 'tavuk',
            grams: 5000,
            confidence: 'high',
            cooking_state: 'cooked',
            note: null,
          },
        ],
      })
    ) as unknown as typeof fetch;
    await expect(parseMealText('5000 g tavuk')).rejects.toBeInstanceOf(AiBadOutputError);
  });

  it('strips kcal, macros, food_id, and serving_id from model output', async () => {
    await setAiKey(TEST_API_KEY);

    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse({
        items: [
          {
            food_name: 'tavuk göğsü',
            grams: 150,
            confidence: 'high',
            cooking_state: 'cooked',
            note: null,
            kcal: 248,
            calories: 248,
            protein: 46.5,
            carbs: 0,
            fat: 5.4,
            macros: { p: 46.5, c: 0, f: 5.4 },
            food_id: '99999',
            serving_id: '88888',
          },
        ],
      })
    ) as unknown as typeof fetch;

    const items = await parseMealText('150 g tavuk');
    expect(items).toHaveLength(1);
    const item = items[0] as unknown as Record<string, unknown>;
    expect(Object.keys(item).sort()).toEqual([
      'confidence',
      'cooking_state',
      'food_name',
      'grams',
      'note',
    ]);
    expect(item.kcal).toBeUndefined();
    expect(item.calories).toBeUndefined();
    expect(item.protein).toBeUndefined();
    expect(item.carbs).toBeUndefined();
    expect(item.fat).toBeUndefined();
    expect(item.macros).toBeUndefined();
    expect(item.food_id).toBeUndefined();
    expect(item.serving_id).toBeUndefined();
  });

  it('timeout aborts the fetch signal after 20s and throws AiTimeoutError', async () => {
    await setAiKey(TEST_API_KEY);
    vi.useFakeTimers();

    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          capturedSignal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        })
    ) as unknown as typeof fetch;

    const pending = parseMealText('150 g tavuk');
    const assertion = expect(pending).rejects.toBeInstanceOf(AiTimeoutError);

    await vi.advanceTimersByTimeAsync(DEFAULT_AI_TIMEOUT_MS + 50);
    await assertion;
    expect(capturedSignal?.aborted).toBe(true);
  });
});

describe('submitMealText submit handler', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __clearSecureStoreMock();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('key absent -> uses local deterministic parser path with zero Gemini calls', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { client, searchFoods, logFood } = createMockFatSecretClient();

    const result = await submitMealText({
      text: '150 g tavuk, 200 g yoğurt',
      date: '2026-12-01',
      meal: 'Lunch',
      resolveClient: client,
      writeClient: client,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logFood).not.toHaveBeenCalled();
    expect(searchFoods).toHaveBeenCalled();
    expect(result.kind).toBe('local_confirm');
    if (result.kind === 'local_confirm') {
      expect(result.fallbackToast).toBeNull();
      expect(result.items.length).toBe(2);
    }
  });

  it('key present -> calls model path, resolves via FatSecret, and auto-logs confident items with read->write->read-back', async () => {
    await setAiKey(TEST_API_KEY);

    const fetchMock = vi.fn(async () =>
      makeGeminiResponse({
        items: [
          {
            food_name: 'tavuk göğsü',
            grams: 150,
            confidence: 'high',
            cooking_state: 'cooked',
            note: null,
          },
          {
            food_name: 'yoğurt',
            grams: 200,
            confidence: 'high',
            cooking_state: null,
            note: '1 kase',
          },
        ],
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { client, getDiary, logFood } = createMockFatSecretClient();

    const result = await submitMealText({
      text: '150 g tavuk, bir kase yoğurt',
      date: '2026-12-01',
      meal: 'Lunch',
      resolveClient: client,
      writeClient: client,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('ai_auto_logged');
    if (result.kind === 'ai_auto_logged') {
      expect(result.writtenCount).toBe(2);
      expect(result.skippedCount).toBe(0);
      expect(result.writtenEntryIds).toHaveLength(2);
      expect(result.diary?.meals.Lunch).toHaveLength(2);
    }
    // Existing FatSecret write semantics preserved: pre-write getDiary + writes + post-write getDiary
    expect(getDiary).toHaveBeenCalledTimes(2);
    expect(logFood).toHaveBeenCalledTimes(2);
    // Idempotency keys passed to logFood
    expect(logFood.mock.calls[0][0].idempotencyKey).toBeTruthy();
    expect(logFood.mock.calls[1][0].idempotencyKey).toBeTruthy();
  });

  it('key present -> respects existing FatSecret duplicate guard and avoids double-writing', async () => {
    await setAiKey(TEST_API_KEY);

    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse({
        items: [
          {
            food_name: 'tavuk göğsü',
            grams: 150,
            confidence: 'high',
            cooking_state: 'cooked',
            note: null,
          },
        ],
      })
    ) as unknown as typeof fetch;

    const { client, logFood } = createMockFatSecretClient({
      initialEntries: [
        {
          entryId: 'existing-1',
          foodId: '1001',
          name: 'Chicken Breast (Cooked)',
          meal: 'Lunch',
          calories: 247.5,
          protein: 46.5,
          carbs: 0,
          fat: 5.4,
          servingDescription: '150 g',
          numberOfUnits: 150,
          servingId: 's-1001',
        },
      ],
    });

    const result = await submitMealText({
      text: '150 g tavuk',
      date: '2026-12-01',
      meal: 'Lunch',
      resolveClient: client,
      writeClient: client,
    });

    expect(logFood).not.toHaveBeenCalled();
    expect(result.kind).toBe('ai_auto_logged');
    if (result.kind === 'ai_auto_logged') {
      expect(result.writtenCount).toBe(0);
      expect(result.skippedCount).toBe(1);
      expect(result.writtenEntryIds).toEqual([]);
    }
  });

  it('key present + mixed items -> auto-logs confident item and opens confirm sheet ONLY for unresolved/low-confidence items', async () => {
    await setAiKey(TEST_API_KEY);

    globalThis.fetch = vi.fn(async () =>
      makeGeminiResponse({
        items: [
          {
            food_name: 'tavuk göğsü',
            grams: 150,
            confidence: 'high',
            cooking_state: 'cooked',
            note: null,
          },
          {
            food_name: 'anne usulü gizli börek',
            grams: 180,
            confidence: 'high',
            cooking_state: 'cooked',
            note: null,
          },
          {
            food_name: 'ekmek',
            grams: 60,
            confidence: 'low',
            cooking_state: null,
            note: 'dilim boyutu belirsiz',
          },
        ],
      })
    ) as unknown as typeof fetch;

    const { client, logFood } = createMockFatSecretClient();

    const result = await submitMealText({
      text: '150 g tavuk, anne usulü gizli börek, 2 dilim ekmek',
      date: '2026-12-01',
      meal: 'Dinner',
      resolveClient: client,
      writeClient: client,
    });

    // Only the confident chicken breast was written
    expect(logFood).toHaveBeenCalledTimes(1);
    expect(logFood.mock.calls[0][0].foodId).toBe('1001');

    expect(result.kind).toBe('ai_needs_confirm');
    if (result.kind === 'ai_needs_confirm') {
      expect(result.phase).toBe('REVIEWING');
      expect(result.autoLogged.writtenCount).toBe(1);
      expect(result.autoLogged.writtenEntryIds).toHaveLength(1);
      // Confirm sheet gets ONLY the 2 items that need attention (not chicken breast)
      expect(result.items).toHaveLength(2);
      expect(result.items[0].clause.foodName).toBe('anne usulü gizli börek');
      expect(result.items[0].status).toBe('unresolved');
      expect(result.items[1].clause.foodName).toBe('ekmek');
      expect(result.items[1].status).toBe('needs_review');
    }
  });

  it('key present + 403/400 from Gemini -> falls back to local parser with Turkish fallback toast', async () => {
    await setAiKey(TEST_API_KEY);

    for (const status of [403, 400]) {
      globalThis.fetch = vi.fn(async () =>
        makeGeminiResponse(null, {
          status,
          rawBody: JSON.stringify({ error: { message: 'denied' } }),
        })
      ) as unknown as typeof fetch;

      const { client, logFood } = createMockFatSecretClient();

      const result = await submitMealText({
        text: '150 g tavuk',
        date: '2026-12-01',
        meal: 'Lunch',
        resolveClient: client,
        writeClient: client,
      });

      expect(logFood).not.toHaveBeenCalled();
      expect(result.kind).toBe('local_confirm');
      if (result.kind === 'local_confirm') {
        expect(result.fallbackToast).toBe(AI_FALLBACK_TOAST);
        expect(result.fallbackToast).toBe('AI kullanılamadı, yerel ayrıştırma');
        expect(result.items).toHaveLength(1);
      }
    }
  });
});
