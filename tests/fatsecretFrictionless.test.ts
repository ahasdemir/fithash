import AsyncStorage from '@react-native-async-storage/async-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FAVORITE_LIMIT_MESSAGE,
  MAX_FAVORITE_FOODS,
  applyConfirmItemRangeBound,
  buildConfirmItemFromRecentFood,
  buildMealRepeatConfirmItems,
  buildQuickRelogConfirmSession,
  clearFavoriteFoods,
  computeRecentFrequentFoods,
  createNutritionStore,
  dateToEpochDay,
  deleteDiaryEntry,
  describePreparationChoice,
  evaluateConfidenceGates,
  formatResolvedServingHumanLabel,
  loadFavoriteFoods,
  normalizeSearchQuery,
  parseFoodClause,
  pinFavoriteFood,
  rankFoodSearchResults,
  readRecentFrequentFoodsFromCache,
  resolveConfirmRangeBoundValue,
  selectConfirmItemCandidate,
  toggleFavoriteFood,
} from '../src/services/fatsecret';
import type {
  ConfirmItem,
  DiaryDay,
  DiaryEntry,
  FatSecretClient,
  FoodDetail,
  FoodPreferenceRecord,
  FoodSearchResult,
  ResolvedFoodCandidate,
  ServingOption,
} from '../src/services/fatsecret';

function makeGramServing(
  id: string,
  kcal: number,
  protein = 10,
  carbs = 10,
  fat = 2
): ServingOption {
  return {
    servingId: id,
    description: '100 g',
    measurementDescription: 'g',
    metricAmount: 100,
    metricUnit: 'g',
    numberOfUnits: 100,
    calories: kcal,
    protein,
    carbs,
    fat,
    isGramBased: true,
    isMlBased: false,
    gramsPerUnit: 1,
    supportsGrams: true,
  };
}

function makeCandidate(
  overrides: Partial<ResolvedFoodCandidate> & {
    foodId: string;
    name: string;
    kcalPer100g: number;
  }
): ResolvedFoodCandidate {
  const defaultServing = overrides.serving ?? makeGramServing(`sv_${overrides.foodId}`, overrides.kcalPer100g);
  return {
    foodId: overrides.foodId,
    name: overrides.name,
    brandName: overrides.brandName,
    foodType: overrides.foodType ?? 'Generic',
    serving: defaultServing,
    servings: overrides.servings ?? [defaultServing],
    kcalPer100g: overrides.kcalPer100g,
    proteinPer100g: overrides.proteinPer100g ?? 10,
    carbsPer100g: overrides.carbsPer100g ?? 10,
    fatPer100g: overrides.fatPer100g ?? 2,
    qualifier: overrides.qualifier ?? { kind: 'generic', label: 'Genel' },
    supportsGrams: overrides.supportsGrams ?? true,
    isMlBased: overrides.isMlBased ?? false,
  };
}

function makeEntry(overrides: Partial<DiaryEntry> = {}): DiaryEntry {
  return {
    entryId: overrides.entryId ?? 'e-1',
    foodId: overrides.foodId ?? '1641',
    servingId: overrides.servingId ?? 'sv-1',
    name: overrides.name ?? 'Tavuk Göğsü',
    brandName: overrides.brandName,
    meal: overrides.meal ?? 'Lunch',
    servingDescription: overrides.servingDescription ?? '200 g',
    numberOfUnits: overrides.numberOfUnits ?? 200,
    calories: overrides.calories ?? 330,
    protein: overrides.protein ?? 62,
    carbs: overrides.carbs ?? 0,
    fat: overrides.fat ?? 7.2,
  };
}

function makeDay(
  date: string,
  entries: DiaryEntry[],
  verificationStatus: 'verified' | 'unverified' = 'verified'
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
    verificationStatus,
  };
}

describe('Repeat Turkish staples search ranking & preparation conflict scoring', () => {
  it('ranks plain staples cleanly above frozen/sweetened/powder variants', () => {
    const yogurtQuery = normalizeSearchQuery('ev yapimi yogurt');
    const yogurtHits: FoodSearchResult[] = [
      {
        foodId: '1',
        name: 'Sweetened Frozen Yogurt',
        foodType: 'Generic',
        description: 'Per 100g - Calories: 159kcal',
      },
      {
        foodId: '2',
        name: 'Plain Yogurt',
        foodType: 'Generic',
        description: 'Per 100g - Calories: 61kcal',
      },
    ];
    const rankedYogurt = rankFoodSearchResults(yogurtHits, yogurtQuery);
    expect(rankedYogurt[0].hit.foodId).toBe('2');

    // User's staple queries normalize accurately
    expect(normalizeSearchQuery('tavuk gogsu').englishQuery).toBe('chicken breast');
    expect(normalizeSearchQuery('basmati pirinc').englishQuery).toContain('basmati');
    expect(normalizeSearchQuery('yumurta').englishQuery).toBe('egg');
    expect(normalizeSearchQuery('chia').englishQuery).toContain('chia');
    expect(normalizeSearchQuery('nohut').englishQuery).toContain('chickpea');
    expect(normalizeSearchQuery('salatalik').englishQuery).toBe('cucumber');
    expect(normalizeSearchQuery('domates').englishQuery).toBe('tomato');
    expect(normalizeSearchQuery('aYRAN').englishQuery).toContain('ayran');
  });

  it('penalizes raw/cooked state conflicts when user explicitly specifies cooking state', () => {
    const cookedQuery = normalizeSearchQuery('haşlanmış tavuk göğsü');
    const chickenHits: FoodSearchResult[] = [
      {
        foodId: 'raw_1',
        name: 'Chicken Breast (Raw)',
        foodType: 'Generic',
        description: 'Per 100g - Calories: 110kcal',
      },
      {
        foodId: 'cooked_1',
        name: 'Chicken Breast (Cooked)',
        foodType: 'Generic',
        description: 'Per 100g - Calories: 165kcal',
      },
    ];
    expect(rankFoodSearchResults(chickenHits, cookedQuery)[0].hit.foodId).toBe('cooked_1');

    const rawQuery = normalizeSearchQuery('çiğ tavuk göğsü');
    expect(rankFoodSearchResults(chickenHits, rawQuery)[0].hit.foodId).toBe('raw_1');
  });
});

describe('Confirm sheet clarity: serving assumptions, range bound chips & raw/cooked explanation', () => {
  it('resolves counts without grams ("2 yumurta", "yarim kase yogurt", "3 dilim ekmek", "1 kase corba") with human unit assumption', () => {
    // 1. "2 yumurta" -> matches FatSecret "1 large" (50 g) -> 100 g, "1 adet = 50 g"
    const eggLarge: ServingOption = {
      servingId: 'sv_egg_large',
      description: '1 large',
      measurementDescription: 'large',
      metricAmount: 50,
      metricUnit: 'g',
      numberOfUnits: 1,
      calories: 72,
      protein: 6.3,
      carbs: 0.4,
      fat: 4.8,
      isGramBased: false,
      supportsGrams: true,
    };
    const eggCand = makeCandidate({
      foodId: '3092',
      name: 'Egg',
      kcalPer100g: 144,
      serving: makeGramServing('sv_egg_100g', 144, 12.6, 0.8, 9.6),
      servings: [makeGramServing('sv_egg_100g', 144, 12.6, 0.8, 9.6), eggLarge],
    });
    const eggDecision = evaluateConfidenceGates({
      clause: parseFoodClause('2 yumurta'),
      resolvedQuery: 'egg',
      wasAliased: true,
      candidates: [eggCand],
    });
    expect(eggDecision.status).toBe('auto_accepted');
    expect(eggDecision.grams).toBe(100);
    expect(eggDecision.servingAssumption).toMatchObject({
      unitLabel: 'adet',
      gramsPerUnit: 50,
      displayLabel: '1 adet = 50 g',
    });
    expect(formatResolvedServingHumanLabel(eggCand, eggDecision.servingAssumption)).toBe(
      '1 adet = 50 g'
    );

    // 2. "yarim kase yogurt" -> 0.5 * 200 g = 100 g, "1 kase = 200 g"
    const yogurtCand = makeCandidate({
      foodId: '501',
      name: 'Plain Yogurt',
      kcalPer100g: 61,
    });
    const yogurtDecision = evaluateConfidenceGates({
      clause: parseFoodClause('yarim kase yogurt'),
      resolvedQuery: 'plain yogurt',
      wasAliased: true,
      candidates: [yogurtCand],
    });
    expect(yogurtDecision.status).toBe('auto_accepted');
    expect(yogurtDecision.grams).toBe(100);
    expect(yogurtDecision.servingAssumption?.displayLabel).toBe('1 kase = 200 g');

    // 3. "3 dilim ekmek" -> 3 * 25 g = 75 g, "1 dilim = 25 g"
    const breadCand = makeCandidate({
      foodId: '601',
      name: 'Whole Wheat Bread',
      kcalPer100g: 247,
    });
    const breadDecision = evaluateConfidenceGates({
      clause: parseFoodClause('3 dilim ekmek'),
      resolvedQuery: 'bread',
      wasAliased: true,
      candidates: [breadCand],
    });
    expect(breadDecision.status).toBe('auto_accepted');
    expect(breadDecision.grams).toBe(75);
    expect(breadDecision.servingAssumption?.displayLabel).toBe('1 dilim = 25 g');

    // 4. "ceyrek ekmek" -> 0.25 * 200 g (whole loaf, NOT slice) = 50 g
    const quarterBreadDecision = evaluateConfidenceGates({
      clause: parseFoodClause('ceyrek ekmek'),
      resolvedQuery: 'bread',
      wasAliased: true,
      candidates: [breadCand],
    });
    expect(quarterBreadDecision.grams).toBe(50);
    expect(quarterBreadDecision.servingAssumption?.displayLabel).toBe('1 adet = 200 g');

    // 5. "1 kase corba" -> 1 * 250 g = 250 g, "1 kase = 250 g"
    const soupCand = makeCandidate({
      foodId: '701',
      name: 'Lentil Soup',
      kcalPer100g: 56,
    });
    const soupDecision = evaluateConfidenceGates({
      clause: parseFoodClause('1 kase corba'),
      resolvedQuery: 'soup',
      wasAliased: true,
      candidates: [soupCand],
    });
    expect(soupDecision.grams).toBe(250);
    expect(soupDecision.servingAssumption?.displayLabel).toBe('1 kase = 250 g');
  });

  it('flags malformed quantity ("1,2,3 dilim ekmek") via Gate 0 with Turkish error label', () => {
    const decision = evaluateConfidenceGates({
      clause: parseFoodClause('1,2,3 dilim ekmek'),
      resolvedQuery: 'bread',
      wasAliased: true,
      candidates: [makeCandidate({ foodId: '601', name: 'Bread', kcalPer100g: 250 })],
    });
    expect(decision.status).toBe('needs_review');
    expect(decision.reviewReasonCode).toBe('VERIFY_QUANTITY');
    expect(decision.reviewReasonLabel).toBe('Geçersiz miktar');
  });

  it('fills midpoint for "150-200 g tavuk" and switches cleanly to min / midpoint / max bound chips', () => {
    const clause = parseFoodClause('150-200 g tavuk');
    const cand = makeCandidate({
      foodId: '1641',
      name: 'Chicken Breast (Cooked)',
      kcalPer100g: 165,
      qualifier: { kind: 'cooked', label: 'Pişmiş' },
    });
    const decision = evaluateConfidenceGates({
      clause,
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates: [cand],
    });

    expect(decision.grams).toBe(175);

    const item: ConfirmItem = {
      id: 'item-range',
      idempotencyKey: 'idem-range',
      clause,
      status: decision.status,
      hasDensitySpreadOver25Pct: false,
      grams: decision.grams,
      count: decision.count,
      inputMode: decision.inputMode,
      candidates: [cand],
      selectedCandidateIndex: 0,
    };

    expect(resolveConfirmRangeBoundValue(item, 'min')).toBe(150);
    expect(resolveConfirmRangeBoundValue(item, 'midpoint')).toBe(175);
    expect(resolveConfirmRangeBoundValue(item, 'max')).toBe(200);

    const afterMin = applyConfirmItemRangeBound([item], 'item-range', 'min');
    expect(afterMin[0].grams).toBe(150);
    const afterMax = applyConfirmItemRangeBound(afterMin, 'item-range', 'max');
    expect(afterMax[0].grams).toBe(200);
    const afterMid = applyConfirmItemRangeBound(afterMax, 'item-range', 'midpoint');
    expect(afterMid[0].grams).toBe(175);
  });

  it('explains which preparation (raw vs cooked) was chosen and why across explicit, history, default, and manual switch', () => {
    const rawCand = makeCandidate({
      foodId: 'raw-1',
      name: 'Chicken Breast (Raw)',
      kcalPer100g: 110,
      qualifier: { kind: 'raw', label: 'Çiğ' },
    });
    const cookedCand = makeCandidate({
      foodId: 'cooked-1',
      name: 'Chicken Breast (Cooked)',
      kcalPer100g: 165,
      qualifier: { kind: 'cooked', label: 'Pişmiş' },
    });

    // 1. Explicit cooking state in user text promotes Cooked and explains why
    const explicitCandidates = [rawCand, cookedCand];
    const explicitDecision = evaluateConfidenceGates({
      clause: parseFoodClause('200 g haşlanmış tavuk göğsü'),
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates: explicitCandidates,
    });
    expect(explicitCandidates[0].foodId).toBe('cooked-1');
    expect(explicitDecision.preparationChoice).toMatchObject({
      chosenKind: 'cooked',
      reasonCode: 'explicit_text',
      summary: 'Pişmiş seçildi · metinde belirtildi',
    });

    // 2. Personal history preference explains why
    const pref: FoodPreferenceRecord = {
      normalizedClause: 'tavuk gogsu',
      foodId: 'cooked-1',
      servingId: cookedCand.serving.servingId,
      count: 4,
      updatedAt: Date.now(),
    };
    const historyCandidates = [rawCand, cookedCand];
    const historyDecision = evaluateConfidenceGates({
      clause: parseFoodClause('200 g tavuk göğsü'),
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates: historyCandidates,
      preference: pref,
    });
    expect(historyDecision.preparationChoice?.summary).toBe(
      'Pişmiş seçildi · önceki tercihine göre'
    );

    // 3. Default top search match calls out available raw/cooked alternative
    const defaultPrep = describePreparationChoice({
      candidates: [cookedCand, rawCand],
      selectedIndex: 0,
      selectionReason: 'top_search_match',
    });
    expect(defaultPrep?.summary).toBe('Pişmiş seçildi · varsayılan eşleşme (Çiğ seçeneği var)');

    // 4. Switching candidate in confirm sheet updates explanation to "sen seçtin"
    const item: ConfirmItem = {
      id: 'item-prep',
      idempotencyKey: 'idem-prep',
      clause: parseFoodClause('200 g tavuk göğsü'),
      status: 'needs_review',
      hasDensitySpreadOver25Pct: true,
      grams: 200,
      count: 1,
      inputMode: 'grams',
      candidates: [cookedCand, rawCand],
      selectedCandidateIndex: 0,
      preparationChoice: defaultPrep,
    };
    const switched = selectConfirmItemCandidate([item], 'item-prep', 1);
    expect(switched[0].preparationChoice?.summary).toBe('Çiğ seçildi · sen seçtin');

    // 5. Food without raw/cooked conflict emits null (no unnecessary clutter)
    expect(
      describePreparationChoice({
        candidates: [makeCandidate({ foodId: '9', name: 'Cucumber', kcalPer100g: 15 })],
        selectedIndex: 0,
        selectionReason: 'top_search_match',
      })
    ).toBeNull();
  });
});

describe('One-tap recent re-log, per-meal "Dünün aynısı", and AsyncStorage Favorites (max 5)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await clearFavoriteFoods();
  });

  it('one-tap re-log opens straight to confirm sheet with prior amount filled and auto-focused (zero network, zero write)', () => {
    const days = [
      makeDay('2026-11-28', [
        makeEntry({
          entryId: 'e1',
          foodId: '1641',
          servingId: '50321',
          name: 'Tavuk Göğsü',
          servingDescription: '200 g',
          numberOfUnits: 200,
          calories: 330,
          protein: 62,
          carbs: 0,
          fat: 7.2,
        }),
      ]),
    ];

    const [recentChicken] = computeRecentFrequentFoods(days);
    const confirmItem = buildConfirmItemFromRecentFood(recentChicken, 'Lunch');
    expect(confirmItem).toMatchObject({
      status: 'auto_accepted',
      inputMode: 'grams',
      grams: 200,
      autoFocusAmount: true,
      entryNameOverride: 'Tavuk Göğsü',
    });
    expect(confirmItem.candidates[0].foodId).toBe('1641');
    expect(confirmItem.candidates[0].serving.calories).toBe(330);

    const session = buildQuickRelogConfirmSession(recentChicken, 'Dinner');
    expect(session.phase).toBe('REVIEWING');
    expect(session.meal).toBe('Dinner');
    expect(session.autoFocusFirstAmount).toBe(true);
    expect(session.items).toHaveLength(1);
    expect(session.items[0].autoFocusAmount).toBe(true);
    expect(session.items[0].grams).toBe(200);
  });

  it('scopes "Dünün aynısı" strictly to the requested meal and routes through confirm sheet', () => {
    const yesterday = makeDay('2026-11-27', [
      makeEntry({ entryId: 'l1', meal: 'Lunch', name: 'Tavuk Göğsü', numberOfUnits: 200, servingDescription: '200 g' }),
      makeEntry({ entryId: 'l2', meal: 'Lunch', name: 'Basmati Pirinç', numberOfUnits: 150, servingDescription: '150 g' }),
      makeEntry({ entryId: 'd1', meal: 'Dinner', name: 'Ev Yapımı Yoğurt', numberOfUnits: 200, servingDescription: '200 g' }),
      makeEntry({ entryId: 's1', meal: 'Other', name: 'Ayran', numberOfUnits: 250, servingDescription: '250 ml' }),
    ]);

    const lunchItems = buildMealRepeatConfirmItems(yesterday, 'Lunch');
    expect(lunchItems.map(i => i.clause.foodName)).toEqual(['Tavuk Göğsü', 'Basmati Pirinç']);
    expect(lunchItems.every(i => i.status === 'auto_accepted')).toBe(true);

    const dinnerItems = buildMealRepeatConfirmItems(yesterday, 'Dinner');
    expect(dinnerItems.map(i => i.clause.foodName)).toEqual(['Ev Yapımı Yoğurt']);

    const snackItems = buildMealRepeatConfirmItems(yesterday, 'Other');
    expect(snackItems.map(i => i.clause.foodName)).toEqual(['Ayran']);

    // User does not eat breakfast -> strictly empty
    expect(buildMealRepeatConfirmItems(yesterday, 'Breakfast')).toEqual([]);

    // Unverified yesterday diary never generates repeat items
    const unverifiedYesterday = makeDay('2026-11-27', yesterday.entries, 'unverified');
    expect(buildMealRepeatConfirmItems(unverifiedYesterday, 'Lunch')).toEqual([]);
  });

  it('pins up to 5 favorites in AsyncStorage, ranks them first with isFavorite=true, and preserves them when diary entries are deleted', async () => {
    const today = '2026-11-28';
    const stapleNames = [
      { foodId: '1', name: 'Tavuk Göğsü', amt: 200 },
      { foodId: '2', name: 'Basmati Pirinç', amt: 150 },
      { foodId: '3', name: 'Ev Yapımı Yoğurt', amt: 200 },
      { foodId: '4', name: 'Yumurta', amt: 100 },
      { foodId: '5', name: 'Ayran', amt: 250 },
      { foodId: '6', name: 'Salatalık', amt: 120 },
    ];

    let todayEntries: DiaryEntry[] = [
      // Non-favorite logged 4 times (higher frequency than pinned items)
      ...Array.from({ length: 4 }, (_, idx) =>
        makeEntry({
          entryId: `dom-${idx}`,
          foodId: '99',
          name: 'Domates',
          numberOfUnits: 100,
          servingDescription: '100 g',
        })
      ),
      ...stapleNames.map((s, idx) =>
        makeEntry({
          entryId: `st-${idx}`,
          foodId: s.foodId,
          name: s.name,
          numberOfUnits: s.amt,
          servingDescription: `${s.amt} g`,
        })
      ),
    ];

    const initialRecents = computeRecentFrequentFoods([makeDay(today, todayEntries)], [], {
      limit: 10,
    });
    expect(initialRecents[0].name).toBe('Domates');

    // Pin 5 staples
    for (let i = 0; i < MAX_FAVORITE_FOODS; i++) {
      const target = initialRecents.find(r => r.name === stapleNames[i].name)!;
      const res = await pinFavoriteFood(target, { now: 1000 + i * 10 });
      expect(res.added).toBe(true);
      expect(res.limitReached).toBe(false);
    }

    // 6th favorite must be rejected cleanly without evicting existing 5
    const sixth = initialRecents.find(r => r.name === 'Salatalık')!;
    const sixthRes = await pinFavoriteFood(sixth, { now: 2000 });
    expect(sixthRes.added).toBe(false);
    expect(sixthRes.limitReached).toBe(true);
    expect(sixthRes.message).toBe(FAVORITE_LIMIT_MESSAGE);

    // Cold-start reload from AsyncStorage preserves all 5 in pin order
    const persisted = await loadFavoriteFoods();
    expect(persisted).toHaveLength(5);
    expect(persisted.map(f => f.name)).toEqual([
      'Tavuk Göğsü',
      'Basmati Pirinç',
      'Ev Yapımı Yoğurt',
      'Yumurta',
      'Ayran',
    ]);

    // Pinned 5 rank FIRST ahead of 4x-logged Domates!
    const rankedWithFavs = computeRecentFrequentFoods([makeDay(today, todayEntries)], [], {
      limit: 8,
      favorites: persisted,
    });
    expect(rankedWithFavs.slice(0, 5).map(r => r.name)).toEqual([
      'Tavuk Göğsü',
      'Basmati Pirinç',
      'Ev Yapımı Yoğurt',
      'Yumurta',
      'Ayran',
    ]);
    expect(rankedWithFavs.slice(0, 5).every(r => r.isFavorite)).toBe(true);
    expect(rankedWithFavs[5].name).toBe('Domates');
    expect(rankedWithFavs[5].isFavorite).toBe(false);

    // Deleting a diary entry MUST NOT remove the pinned favorite!
    const foodDetail: FoodDetail = {
      foodId: '1',
      name: 'Tavuk Göğsü',
      foodType: 'Generic',
      servings: [makeGramServing('sv-1', 165, 31, 0, 3.6)],
    };
    const client: FatSecretClient = {
      baseUrl: 'https://test.local',
      resolveQuery: q => q,
      getDiary: vi.fn(async () => makeDay(today, [...todayEntries])),
      searchFoods: vi.fn(async () => []),
      getFood: vi.fn(async () => foodDetail),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(async id => {
        todayEntries = todayEntries.filter(e => e.entryId !== id);
        return { deleted: true as const, entryId: id };
      }),
    };
    const store = createNutritionStore(client);
    await store.getDay(today);

    const chickenEntry = todayEntries.find(e => e.foodId === '1')!;
    await deleteDiaryEntry({ entry: chickenEntry, date: today, client, store });

    // Re-read recents from cache (zero network): Tavuk Göğsü is STILL pinned at #1!
    const recentsAfterDelete = await readRecentFrequentFoodsFromCache(store, today, {
      days: 14,
      limit: 8,
      todayDate: today,
    });
    expect(recentsAfterDelete[0].name).toBe('Tavuk Göğsü');
    expect(recentsAfterDelete[0].isFavorite).toBe(true);
    expect(recentsAfterDelete[0].lastAmountLabel).toBe('200 g');

    // Unpinning via toggleFavoriteFood removes it cleanly
    const toggled = await toggleFavoriteFood(recentsAfterDelete[0]);
    expect(toggled.isFavorite).toBe(false);
    expect(toggled.favorites).toHaveLength(4);
  });
});
