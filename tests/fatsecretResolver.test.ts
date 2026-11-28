import { describe, it, expect, vi } from 'vitest';
import type { FatSecretClient } from '../src/services/fatsecret/client';
import {
  CUSTOM_FOOD_TYPE,
  buildConfirmItemsFromDiaryEntries,
  createNegativeSearchCache,
  evaluateConfidenceGates,
  hasCandidateDensitySpread,
  resolveFoodClause,
} from '../src/services/fatsecret/resolver';
import { parseFoodClause } from '../src/services/fatsecret/parser';
import {
  DiaryEntry,
  FoodPreferenceRecord,
  ResolvedFoodCandidate,
} from '../src/services/fatsecret/types';

function makeCandidate(overrides: Partial<ResolvedFoodCandidate> & {
  foodId: string;
  name: string;
  kcalPer100g: number;
  proteinPer100g?: number;
  carbsPer100g?: number;
  fatPer100g?: number;
}): ResolvedFoodCandidate {
  const kcal = overrides.kcalPer100g;
  const protein = overrides.proteinPer100g ?? 10;
  const carbs = overrides.carbsPer100g ?? 10;
  const fat = overrides.fatPer100g ?? 2;
  const serving = overrides.serving ?? {
    servingId: `sv_${overrides.foodId}`,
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

  return {
    foodId: overrides.foodId,
    name: overrides.name,
    brandName: overrides.brandName,
    foodType: overrides.foodType ?? 'Generic',
    serving,
    servings: overrides.servings ?? [serving],
    kcalPer100g: kcal,
    proteinPer100g: protein,
    carbsPer100g: carbs,
    fatPer100g: fat,
    qualifier: overrides.qualifier ?? { kind: 'generic', label: 'Genel' },
    supportsGrams: overrides.supportsGrams ?? true,
    isMlBased: overrides.isMlBased ?? false,
  };
}

describe('FatSecret resolver confidence gates & energy density spread', () => {
  it('flags cooked/raw chicken when candidates disagree by > 25% on kcal/100g', () => {
    const clause = parseFoodClause('150 g tavuk göğsü');
    const candidates = [
      makeCandidate({
        foodId: '1',
        name: 'Chicken Breast (Cooked)',
        kcalPer100g: 165,
        proteinPer100g: 31,
        qualifier: { kind: 'cooked', label: 'Pişmiş' },
      }),
      makeCandidate({
        foodId: '2',
        name: 'Chicken Breast (Raw)',
        kcalPer100g: 110,
        proteinPer100g: 23,
        qualifier: { kind: 'raw', label: 'Çiğ' },
      }),
    ];

    expect(hasCandidateDensitySpread(candidates, 0.25)).toBe(true);

    const decision = evaluateConfidenceGates({
      clause,
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates,
    });

    expect(decision.status).toBe('needs_review');
    expect(decision.reviewReasonCode).toBe('COOKED_RAW_AMBIGUOUS');
    expect(decision.reviewReasonLabel).toBe('Pişmiş / çiğ?');
    expect(decision.hasDensitySpreadOver25Pct).toBe(true);
  });

  it('flags dry/cooked pasta with "Kuru / pişmiş?" when density disagrees by > 25%', () => {
    const clause = parseFoodClause('50 g makarna');
    const candidates = [
      makeCandidate({
        foodId: '10',
        name: 'Pasta (Dry)',
        kcalPer100g: 371,
        proteinPer100g: 13,
        carbsPer100g: 75,
        qualifier: { kind: 'dry', label: 'Kuru' },
      }),
      makeCandidate({
        foodId: '11',
        name: 'Pasta (Cooked)',
        kcalPer100g: 131,
        proteinPer100g: 5,
        carbsPer100g: 25,
        qualifier: { kind: 'cooked', label: 'Pişmiş' },
      }),
    ];

    const decision = evaluateConfidenceGates({
      clause,
      resolvedQuery: 'pasta',
      wasAliased: true,
      candidates,
    });

    expect(decision.status).toBe('needs_review');
    expect(decision.reviewReasonCode).toBe('DRY_COOKED_AMBIGUOUS');
    expect(decision.reviewReasonLabel).toBe('Kuru / pişmiş?');
    expect(decision.hasDensitySpreadOver25Pct).toBe(true);
  });

  it('fast-passes small condiments (<= 30g and <= 45 kcal) such as "15 g sriracHA"', () => {
    const clause = parseFoodClause('15 g sriracHA');
    const candidates = [
      makeCandidate({
        foodId: '99',
        name: 'Sriracha Hot Chili Sauce',
        brandName: 'Huy Fong',
        foodType: 'Brand',
        kcalPer100g: 100,
        qualifier: { kind: 'sauce', label: 'Sos' },
      }),
      makeCandidate({
        foodId: '100',
        name: 'Sriracha Mayo',
        kcalPer100g: 320,
        qualifier: { kind: 'sauce', label: 'Sos' },
      }),
    ];

    const decision = evaluateConfidenceGates({
      clause,
      resolvedQuery: 'sriracha',
      wasAliased: false,
      candidates,
    });

    // 15g * 100 kcal/100g = 15 kcal <= 45 kcal and <= 30g -> auto_accepted
    expect(decision.status).toBe('auto_accepted');
    expect(decision.grams).toBe(15);
  });

  it('enforces Gate 5c typo guard (> 1000g or > 1200 kcal) even with personal history fast-track', () => {
    const clause = parseFoodClause('1500 g tavuk göğsü');
    const candidates = [
      makeCandidate({
        foodId: '1',
        name: 'Chicken Breast (Cooked)',
        kcalPer100g: 165,
        qualifier: { kind: 'cooked', label: 'Pişmiş' },
      }),
    ];
    const preference: FoodPreferenceRecord = {
      normalizedClause: clause.normalizedClause,
      foodId: '1',
      servingId: 'sv_1',
      count: 10,
      updatedAt: Date.now(),
    };

    const decision = evaluateConfidenceGates({
      clause,
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates,
      preference,
    });

    expect(decision.status).toBe('needs_review');
    expect(decision.reviewReasonCode).toBe('HIGH_QUANTITY');
    expect(decision.reviewReasonLabel).toBe('Yüksek miktar');
  });

  it('promotes preferred candidate to index 0 and auto-accepts via Gate 6 when confirmed >= 2 times', () => {
    const clause = parseFoodClause('150 g tavuk göğsü');
    const candidates = [
      makeCandidate({
        foodId: '1',
        name: 'Chicken Breast (Raw)',
        kcalPer100g: 110,
        qualifier: { kind: 'raw', label: 'Çiğ' },
      }),
      makeCandidate({
        foodId: '2',
        name: 'Chicken Breast (Cooked)',
        kcalPer100g: 165,
        qualifier: { kind: 'cooked', label: 'Pişmiş' },
      }),
    ];
    const preference: FoodPreferenceRecord = {
      normalizedClause: clause.normalizedClause,
      foodId: '2',
      servingId: 'sv_2',
      count: 3,
      updatedAt: Date.now(),
    };

    const decision = evaluateConfidenceGates({
      clause,
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates,
      preference,
    });

    expect(decision.status).toBe('auto_accepted');
    expect(candidates[0].foodId).toBe('2');
  });

  it('flags missing quantity, brand mismatch, and empty candidate results cleanly', () => {
    const noQtyClause = parseFoodClause('tavuk göğsü');
    const noQtyDecision = evaluateConfidenceGates({
      clause: noQtyClause,
      resolvedQuery: 'chicken breast',
      wasAliased: true,
      candidates: [
        makeCandidate({ foodId: '1', name: 'Chicken Breast', kcalPer100g: 165 }),
      ],
    });
    expect(noQtyDecision.status).toBe('needs_review');
    expect(noQtyDecision.reviewReasonCode).toBe('VERIFY_QUANTITY');

    const brandClause = parseFoodClause('200 g Pınar süzme yoğurt');
    const brandDecision = evaluateConfidenceGates({
      clause: brandClause,
      resolvedQuery: 'pinar strained yogurt',
      wasAliased: true,
      candidates: [
        makeCandidate({
          foodId: '50',
          name: 'Plain Yogurt',
          foodType: 'Generic',
          kcalPer100g: 63,
        }),
      ],
    });
    expect(brandDecision.status).toBe('needs_review');
    expect(brandDecision.reviewReasonCode).toBe('BRAND_MISMATCH');

    const emptyDecision = evaluateConfidenceGates({
      clause: parseFoodClause('100 g xyzzy'),
      resolvedQuery: 'xyzzy',
      wasAliased: false,
      candidates: [],
    });
    expect(emptyDecision.status).toBe('unresolved');
    expect(emptyDecision.reviewReasonCode).toBe('NO_MATCH');
  });

  it('resolves Turkish plural clauses via augmented search and auto-accepts clean generic matches', async () => {
    const mockClient: FatSecretClient = {
      baseUrl: 'https://mock.fatsecret.test',
      resolveQuery: q => q,
      getDiary: vi.fn(),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(),
      searchFoods: vi.fn(async q => {
        if (q === 'tomato') {
          return [
            {
              foodId: '6138',
              name: 'Tomatoes',
              foodType: 'Generic',
              description: 'Per 100g - Calories: 18kcal',
            },
          ];
        }
        return [];
      }),
      getFood: vi.fn(async foodId => ({
        foodId,
        name: 'Tomatoes',
        foodType: 'Generic',
        servings: [
          {
            servingId: 's_100g',
            description: '100 g',
            measurementDescription: 'g',
            metricAmount: 100,
            metricUnit: 'g',
            numberOfUnits: 100,
            calories: 18,
            protein: 0.9,
            carbs: 3.9,
            fat: 0.2,
            isGramBased: true,
            supportsGrams: true,
          },
        ],
      })),
    };

    const negCache = createNegativeSearchCache({ persist: false });
    const item = await resolveFoodClause(
      parseFoodClause('200 g Domatesler'),
      mockClient,
      {},
      { negativeCache: negCache, customFoods: [] }
    );

    expect(item.status).toBe('auto_accepted');
    expect(item.candidates[0].foodId).toBe('6138');
    expect(item.candidates[0].name).toBe('Tomatoes');
    expect(item.grams).toBe(200);
  });

  it('resolves a local custom branded food at #1, satisfies Gate 2, and sets entryNameOverride', async () => {
    const mockClient: FatSecretClient = {
      baseUrl: 'https://mock.fatsecret.test',
      resolveQuery: q => q,
      getDiary: vi.fn(),
      logFood: vi.fn(),
      deleteFoodEntry: vi.fn(),
      searchFoods: vi.fn(async q => {
        if (q === 'yayla chia seeds' || q === 'chia seeds') {
          return [
            {
              foodId: '90178387',
              name: 'Chia Seeds',
              foodType: 'Generic',
              description: 'Per 100g - Calories: 490kcal',
            },
          ];
        }
        return [];
      }),
      getFood: vi.fn(async foodId => ({
        foodId,
        name: 'Chia Seeds',
        foodType: 'Generic',
        servings: [
          {
            servingId: 's_chia_100g',
            description: '100 g',
            measurementDescription: 'g',
            metricAmount: 100,
            metricUnit: 'g',
            numberOfUnits: 100,
            calories: 490,
            protein: 15.6,
            carbs: 43.8,
            fat: 30.8,
            isGramBased: true,
            supportsGrams: true,
          },
        ],
      })),
    };

    const customFoods = [
      {
        id: 'custom_yayla_chia',
        displayName: 'Yayla Chia Tohumu',
        brandName: 'Yayla',
        normalizedKey: 'yayla chia tohumu',
        boundFoodId: '90178387',
        boundFoodName: 'Chia Seeds',
        createdAt: 1,
        updatedAt: 1,
      },
    ];

    const negCache = createNegativeSearchCache({ persist: false });
    const item = await resolveFoodClause(
      parseFoodClause('30 g Yayla Chia Tohumu'),
      mockClient,
      {},
      { negativeCache: negCache, customFoods }
    );

    expect(item.status).toBe('auto_accepted');
    expect(item.candidates[0]).toMatchObject({
      foodId: '90178387',
      name: 'Yayla Chia Tohumu',
      brandName: 'Yayla',
      foodType: CUSTOM_FOOD_TYPE,
      qualifier: { kind: 'brand', label: 'Özel · Yayla' },
      kcalPer100g: 490,
    });
    expect(item.entryNameOverride).toBe('Yayla Chia Tohumu');
  });

  it('hydrates yesterday diary entries directly into auto_accepted confirm items with zero search calls', () => {
    const yesterdayEntries: DiaryEntry[] = [
      {
        entryId: 'e1',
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
      {
        entryId: 'e2',
        foodId: '9911',
        servingId: '881',
        name: 'Boiled Egg',
        meal: 'Lunch',
        servingDescription: '2 large',
        numberOfUnits: 2,
        calories: 155,
        protein: 12.6,
        carbs: 1.1,
        fat: 10.6,
      },
    ];

    const items = buildConfirmItemsFromDiaryEntries(yesterdayEntries, 'Lunch');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      status: 'auto_accepted',
      inputMode: 'grams',
      grams: 150,
      entryNameOverride: 'Chicken Breast',
    });
    expect(items[0].candidates[0].foodId).toBe('33691');
    expect(items[0].candidates[0].serving.servingId).toBe('3092');

    expect(items[1]).toMatchObject({
      status: 'auto_accepted',
      inputMode: 'count',
      count: 2,
      entryNameOverride: 'Boiled Egg',
    });
  });
});
