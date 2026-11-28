import { describe, it, expect, beforeEach, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DUPLICATE_UNITS_TOLERANCE,
  detectDuplicateConfirmItems,
  enqueueRawDraft,
  enqueueResolvedBatch,
  executeConfirmWrite,
  findDuplicateEntry,
  flushOfflineResolvedQueue,
  generateIdempotencyKey,
  readCachedDiaryDay,
  readWriteSession,
  unitsWithinTolerance,
  writeCachedDiaryDay,
} from '../src/services/fatsecret/logQueue';
import {
  buildRemainingFailedComposerText,
  computeConfirmRunningTotals,
  getConfirmPrimaryCta,
  removeConfirmItem,
  toggleConfirmItemDuplicateSkip,
  undoCommittedConfirmItems,
  updateConfirmItemAmount,
} from '../src/services/fatsecret/confirmFlow';
import { FatSecretClient, FatSecretClientError } from '../src/services/fatsecret/client';
import { parseFoodClause } from '../src/services/fatsecret/parser';
import { ConfirmItem, DiaryDay, DiaryEntry, LogFoodRequest, MealType } from '../src/services/fatsecret/types';

function makeDiaryDay(date: string, entries: DiaryEntry[]): DiaryDay {
  const meals: Record<MealType, DiaryEntry[]> = {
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
    epochDay: 20785,
    entries,
    meals,
    totals: { calories, protein, carbs, fat },
  };
}

function makeConfirmItem(params: {
  id: string;
  foodId: string;
  name: string;
  grams: number;
  kcalPer100g: number;
  raw?: string;
  status?: ConfirmItem['status'];
}): ConfirmItem {
  const serving = {
    servingId: `sv_${params.foodId}`,
    description: '100 g',
    measurementDescription: 'g',
    metricAmount: 100,
    metricUnit: 'g',
    numberOfUnits: 100,
    calories: params.kcalPer100g,
    protein: 20,
    carbs: 10,
    fat: 5,
    isGramBased: true,
    isMlBased: false,
    gramsPerUnit: 1,
    supportsGrams: true,
  };
  return {
    id: params.id,
    idempotencyKey: generateIdempotencyKey(),
    clause: parseFoodClause(params.raw ?? `${params.grams} g ${params.name}`),
    status: params.status ?? 'auto_accepted',
    hasDensitySpreadOver25Pct: false,
    grams: params.grams,
    count: 1,
    inputMode: 'grams',
    candidates: [
      {
        foodId: params.foodId,
        name: params.name,
        foodType: 'Generic',
        serving,
        servings: [serving],
        kcalPer100g: params.kcalPer100g,
        proteinPer100g: 20,
        carbsPer100g: 10,
        fatPer100g: 5,
        qualifier: { kind: 'generic', label: 'Genel' },
        supportsGrams: true,
        isMlBased: false,
      },
    ],
    selectedCandidateIndex: 0,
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

describe('Duplicate guard (same food_id + meal + units within 5%)', () => {
  it('enforces the exact 5% tolerance boundary', () => {
    expect(DUPLICATE_UNITS_TOLERANCE).toBe(0.05);
    expect(unitsWithinTolerance(100, 100)).toBe(true);
    expect(unitsWithinTolerance(100, 95)).toBe(true); // 5.0% exact boundary
    expect(unitsWithinTolerance(150, 143)).toBe(true); // 4.67%
    expect(unitsWithinTolerance(100, 94.9)).toBe(false); // 5.1%
    expect(unitsWithinTolerance(150, 140)).toBe(false); // 6.67%
    expect(unitsWithinTolerance(0, 0)).toBe(false);
  });

  it('matches only when foodId, meal, and units within 5% all match', () => {
    const existing: DiaryEntry[] = [
      {
        entryId: 'e10',
        foodId: '33691',
        servingId: '3092',
        name: 'Chicken Breast',
        meal: 'Lunch',
        servingDescription: '150 g',
        numberOfUnits: 150,
        calories: 248,
        protein: 46.5,
        carbs: 0,
        fat: 5.4,
      },
    ];

    expect(
      findDuplicateEntry({ foodId: '33691', meal: 'Lunch', units: 145 }, existing)
    ).toMatchObject({ existingEntryId: 'e10' });

    // Different meal -> not a duplicate
    expect(
      findDuplicateEntry({ foodId: '33691', meal: 'Dinner', units: 150 }, existing)
    ).toBeNull();

    // Units outside 5% -> not a duplicate
    expect(
      findDuplicateEntry({ foodId: '33691', meal: 'Lunch', units: 180 }, existing)
    ).toBeNull();

    // Different foodId -> not a duplicate
    expect(
      findDuplicateEntry({ foodId: '99999', meal: 'Lunch', units: 150 }, existing)
    ).toBeNull();
  });

  it('annotates duplicate confirm items as skipped_duplicate and respects allowDuplicate override', () => {
    const diary = makeDiaryDay('2026-11-28', [
      {
        entryId: 'e10',
        foodId: '33691',
        name: 'Chicken Breast',
        meal: 'Lunch',
        servingDescription: '150 g',
        numberOfUnits: 150,
        calories: 248,
        protein: 46.5,
        carbs: 0,
        fat: 5.4,
      },
    ]);

    const chicken = makeConfirmItem({
      id: 'i1',
      foodId: '33691',
      name: 'Chicken Breast',
      grams: 152,
      kcalPer100g: 165,
    });
    const pasta = makeConfirmItem({
      id: 'i2',
      foodId: '44001',
      name: 'Pasta',
      grams: 50,
      kcalPer100g: 371,
    });

    const { items, duplicateCount } = detectDuplicateConfirmItems(
      [chicken, pasta],
      'Lunch',
      diary
    );
    expect(duplicateCount).toBe(1);
    expect(items[0].status).toBe('skipped_duplicate');
    expect(items[0].duplicateMatch?.existingEntryId).toBe('e10');
    expect(items[1].status).toBe('auto_accepted');

    // Flipping back to "Yine de ekle"
    const toggled = toggleConfirmItemDuplicateSkip(items, 'i1');
    expect(toggled[0].status).toBe('user_confirmed');
    expect(toggled[0].allowDuplicate).toBe(true);
  });
});

describe('executeConfirmWrite — partial failure, idempotency reconciliation & post-write truth', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('continues past item 2 failure, reports 1 & 3 honestly, re-reads GET /diary, and retries ONLY item 2', async () => {
    const loggedEntries: DiaryEntry[] = [];
    const loggedCalls: LogFoodRequest[] = [];

    const client = createMockClient({
      getDiary: vi.fn(async (date: string) => makeDiaryDay(date, [...loggedEntries])),
      logFood: vi.fn(async (req: LogFoodRequest) => {
        loggedCalls.push(req);
        if (req.foodId === '222' && loggedCalls.filter(c => c.foodId === '222').length === 1) {
          throw new FatSecretClientError('HTTP_ERROR', 'Upstream failed', 502, 'UPSTREAM_ERROR');
        }
        const entryId = `ent_${req.foodId}_${loggedCalls.length}`;
        loggedEntries.push({
          entryId,
          foodId: req.foodId,
          servingId: req.servingId,
          name: req.entryName ?? req.foodId,
          meal: req.meal,
          servingDescription: `${req.grams} g`,
          numberOfUnits: req.grams ?? 1,
          calories: 100,
          protein: 10,
          carbs: 10,
          fat: 2,
        });
        return {
          entryId,
          foodId: req.foodId,
          servingId: req.servingId,
          numberOfUnits: req.grams ?? 1,
          meal: req.meal,
          date: req.date,
          epochDay: 20785,
        };
      }),
    });

    const items = [
      makeConfirmItem({ id: 'a', foodId: '111', name: 'Tavuk', grams: 150, kcalPer100g: 165 }),
      makeConfirmItem({ id: 'b', foodId: '222', name: 'Makarna', grams: 50, kcalPer100g: 371 }),
      makeConfirmItem({ id: 'c', foodId: '333', name: 'Sriracha', grams: 15, kcalPer100g: 100 }),
    ];

    const sessionKey = generateIdempotencyKey();
    const firstRun = await executeConfirmWrite({
      sessionKey,
      date: '2026-11-28',
      meal: 'Lunch',
      items,
      client,
    });

    expect(firstRun.writtenCount).toBe(2);
    expect(firstRun.failedCount).toBe(1);
    expect(firstRun.items[0].status).toBe('written');
    expect(firstRun.items[1].status).toBe('failed');
    expect(firstRun.items[2].status).toBe('written');
    expect(firstRun.diary?.entries).toHaveLength(2);
    // Session persisted because 1 item failed
    expect(await readWriteSession()).not.toBeNull();

    // Retry ONLY failed items with the same sessionKey
    const retryRun = await executeConfirmWrite({
      sessionKey,
      date: '2026-11-28',
      meal: 'Lunch',
      items: firstRun.items,
      client,
    });

    expect(retryRun.writtenCount).toBe(3);
    expect(retryRun.failedCount).toBe(0);
    expect(retryRun.diary?.entries).toHaveLength(3);
    // Item 1 and Item 3 were NEVER called a second time!
    expect(loggedCalls.map(c => c.foodId)).toEqual(['111', '222', '333', '222']);
    // Session cleared once all settled
    expect(await readWriteSession()).toBeNull();
  });

  it('reconciles ambiguous network timeout against GET /diary on retry instead of double-writing', async () => {
    const serverEntries: DiaryEntry[] = [];
    let logCallCount = 0;

    const client = createMockClient({
      getDiary: vi.fn(async (date: string) => makeDiaryDay(date, [...serverEntries])),
      logFood: vi.fn(async (req: LogFoodRequest) => {
        logCallCount += 1;
        // Simulate server committing the entry, then connection timing out before client gets response!
        serverEntries.push({
          entryId: 'ent_landed_1',
          foodId: req.foodId,
          servingId: req.servingId,
          name: req.entryName ?? 'Chicken Breast',
          meal: req.meal,
          servingDescription: `${req.grams} g`,
          numberOfUnits: req.grams ?? 1,
          calories: 248,
          protein: 46,
          carbs: 0,
          fat: 5,
        });
        throw new FatSecretClientError('TIMEOUT', 'Request timed out');
      }),
    });

    const item = makeConfirmItem({
      id: 'amb1',
      foodId: '33691',
      name: 'Chicken Breast',
      grams: 150,
      kcalPer100g: 165,
    });
    const sessionKey = generateIdempotencyKey();

    const firstAttempt = await executeConfirmWrite({
      sessionKey,
      date: '2026-11-28',
      meal: 'Lunch',
      items: [item],
      client,
    });

    expect(firstAttempt.failedCount).toBe(1);
    expect(firstAttempt.items[0].writeAmbiguous).toBe(true);
    expect(logCallCount).toBe(1);

    // Retry with same sessionKey -> must reconcile via GET /diary and NOT call logFood again!
    const retryAttempt = await executeConfirmWrite({
      sessionKey,
      date: '2026-11-28',
      meal: 'Lunch',
      items: firstAttempt.items,
      client,
    });

    expect(logCallCount).toBe(1); // ZERO double-write!
    expect(retryAttempt.writtenCount).toBe(1);
    expect(retryAttempt.failedCount).toBe(0);
    expect(retryAttempt.items[0].status).toBe('written');
    expect(retryAttempt.items[0].writtenEntryId).toBe('ent_landed_1');
    expect(retryAttempt.diary?.entries).toHaveLength(1);
  });

  it('reports diaryRefreshError cleanly when POST /log succeeds but post-write GET /diary fails', async () => {
    let diaryCalls = 0;
    const client = createMockClient({
      getDiary: vi.fn(async (date: string) => {
        diaryCalls += 1;
        if (diaryCalls === 1) {
          return makeDiaryDay(date, []);
        }
        throw new FatSecretClientError('NETWORK_ERROR', 'Offline after write');
      }),
      logFood: vi.fn(async (req: LogFoodRequest) => ({
        entryId: 'ent_ok_1',
        foodId: req.foodId,
        servingId: req.servingId,
        numberOfUnits: req.grams ?? 1,
        meal: req.meal,
        date: req.date,
        epochDay: 20785,
      })),
    });

    const item = makeConfirmItem({
      id: 'rf1',
      foodId: '101',
      name: 'Yulaf',
      grams: 80,
      kcalPer100g: 380,
    });

    const res = await executeConfirmWrite({
      sessionKey: generateIdempotencyKey(),
      date: '2026-11-28',
      meal: 'Breakfast',
      items: [item],
      client,
    });

    expect(res.writtenCount).toBe(1);
    expect(res.failedCount).toBe(0);
    expect(res.diary).toBeNull();
    expect(res.diaryRefreshError).not.toBeNull();
    expect(res.fatalError).toBeNull();
  });

  it('preserves cached diary for read-only offline fallback and flushes only resolved offline queue batches', async () => {
    const cachedDay = makeDiaryDay('2026-11-28', [
      {
        entryId: 'e1',
        foodId: '500',
        name: 'Oats',
        meal: 'Breakfast',
        servingDescription: '80 g',
        numberOfUnits: 80,
        calories: 304,
        protein: 10,
        carbs: 54,
        fat: 5,
      },
    ]);
    await writeCachedDiaryDay(cachedDay);
    const loaded = await readCachedDiaryDay('2026-11-28');
    expect(loaded?.totals.calories).toBe(304);

    // Enqueue 1 resolved batch (1 duplicate + 1 new) and 1 raw draft
    await enqueueResolvedBatch('2026-11-28', 'Breakfast', [
      {
        id: 'q1',
        idempotencyKey: generateIdempotencyKey(),
        name: 'Oats',
        request: {
          date: '2026-11-28',
          meal: 'Breakfast',
          foodId: '500',
          servingId: 'sv1',
          grams: 80,
        },
      },
      {
        id: 'q2',
        idempotencyKey: generateIdempotencyKey(),
        name: 'Banana',
        request: {
          date: '2026-11-28',
          meal: 'Breakfast',
          foodId: '600',
          servingId: 'sv2',
          grams: 120,
        },
      },
    ]);
    await enqueueRawDraft('2026-11-28', 'Lunch', '150 g tavuk göğsü');

    const logFoodMock = vi.fn(async (req: LogFoodRequest) => ({
      entryId: `ent_${req.foodId}`,
      foodId: req.foodId,
      servingId: req.servingId,
      numberOfUnits: req.grams ?? 1,
      meal: req.meal,
      date: req.date,
      epochDay: 20785,
    }));

    const client = createMockClient({
      getDiary: vi.fn(async () => cachedDay),
      logFood: logFoodMock,
    });

    const flush = await flushOfflineResolvedQueue(client);
    expect(flush.flushedEntries).toBe(1);
    expect(flush.skippedDuplicates).toBe(1);
    expect(logFoodMock).toHaveBeenCalledTimes(1);
    expect(logFoodMock).toHaveBeenCalledWith(expect.objectContaining({ foodId: '600' }));
    // Raw draft must NEVER be auto-logged; it remains for explicit user confirmation!
    expect(flush.remainingRecords).toHaveLength(1);
    expect(flush.remainingRecords[0].kind).toBe('raw_draft');
  });
});

describe('confirmFlow pure UI logic & undo helpers', () => {
  it('computes running macro totals, CTA labels, remaining failed composer text, and undo deletes', async () => {
    const i1 = makeConfirmItem({
      id: '1',
      foodId: '10',
      name: 'Tavuk',
      grams: 150,
      kcalPer100g: 165,
      raw: '150 g tavuk',
    });
    const i2 = makeConfirmItem({
      id: '2',
      foodId: '20',
      name: 'Makarna',
      grams: 50,
      kcalPer100g: 370,
      raw: '50 g makarna',
    });
    const i3 = makeConfirmItem({
      id: '3',
      foodId: '30',
      name: 'Sriracha',
      grams: 15,
      kcalPer100g: 100,
      raw: '15 g sriracha',
    });

    const totals = computeConfirmRunningTotals([i1, i2, i3]);
    // 150*1.65 = 247.5 -> 248, 50*3.70 = 185, 15*1.00 = 15 => 448 kcal
    expect(totals.calories).toBe(448);

    const edited = updateConfirmItemAmount([i1, i2, i3], '1', 200);
    expect(edited[0].grams).toBe(200);

    const removed = removeConfirmItem(edited, '3');
    expect(getConfirmPrimaryCta('REVIEWING', removed)).toEqual({
      label: 'Kaydet · 2 öğe',
      disabled: false,
    });

    expect(getConfirmPrimaryCta('REFRESH_FAILED', removed)).toEqual({
      label: 'Yenile',
      disabled: false,
    });

    const partial: ConfirmItem[] = [
      { ...i1, status: 'written', writtenEntryId: 'ent_1' },
      { ...i2, status: 'failed', errorReason: 'Yazılamadı · Bağlantı zaman aşımı' },
      { ...i3, status: 'written', writtenEntryId: 'ent_3' },
    ];
    expect(getConfirmPrimaryCta('PARTIAL_FAILURE', partial)).toEqual({
      label: 'Kalan 1 öğeyi tekrar dene',
      disabled: false,
    });
    expect(buildRemainingFailedComposerText(partial)).toBe('50 g makarna');

    const deleteMock = vi.fn(async (id: string) => ({ deleted: true, entryId: id }));
    const getDiaryMock = vi.fn(async (date: string) => makeDiaryDay(date, []));
    const client = createMockClient({
      deleteFoodEntry: deleteMock,
      getDiary: getDiaryMock,
    });

    const undo = await undoCommittedConfirmItems(partial, '2026-11-28', client);
    expect(undo.deletedCount).toBe(2);
    expect(undo.failedDeleteCount).toBe(0);
    expect(deleteMock).toHaveBeenCalledWith('ent_1');
    expect(deleteMock).toHaveBeenCalledWith('ent_3');
    expect(getDiaryMock).toHaveBeenCalledWith('2026-11-28');
  });
});
