/**
 * Regression tests for one-tap recent-food chip re-log:
 * 1. A chip tap resolves the stored foodId/servingId/amount into exactly ONE confirm item
 *    carrying the stored grams, serving and meal — no text re-parse.
 * 2. A food deleted from FatSecret falls back to the composer prefill with Turkish copy,
 *    never a crash and never an empty confirm sheet.
 * 3. Opening the sheet performs zero diary writes (the user must still confirm).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  buildComposerTextWithRecentFood,
  buildQueuedPayloadsFromConfirmItems,
  computeRecentFrequentFoods,
  formatQuickRelogUnavailableMessage,
  resolveQuickRelogFromRecentFood,
} from '../src/services/fatsecret';
import type {
  DiaryDay,
  DiaryEntry,
  FoodDetail,
  MealType,
  ServingOption,
} from '../src/services/fatsecret';

function makeGramServing(id: string, kcal: number): ServingOption {
  return {
    servingId: id,
    description: '100 g',
    measurementDescription: 'g',
    metricAmount: 100,
    metricUnit: 'g',
    numberOfUnits: 100,
    calories: kcal,
    protein: 31,
    carbs: 0,
    fat: 3.6,
    isGramBased: true,
    isMlBased: false,
    gramsPerUnit: 1,
    supportsGrams: true,
  };
}

function makeDetail(foodId: string, serving: ServingOption): FoodDetail {
  return {
    foodId,
    name: 'Tavuk Göğsü',
    foodType: 'Generic',
    servings: [serving],
  };
}

function makeEntry(overrides: Partial<DiaryEntry> = {}): DiaryEntry {
  return {
    entryId: overrides.entryId ?? 'e-1',
    foodId: overrides.foodId ?? '1641',
    servingId: overrides.servingId ?? '50321',
    name: overrides.name ?? 'Tavuk Göğsü',
    meal: overrides.meal ?? 'Lunch',
    servingDescription: overrides.servingDescription ?? '150 g',
    numberOfUnits: overrides.numberOfUnits ?? 150,
    calories: overrides.calories ?? 248,
    protein: overrides.protein ?? 46.5,
    carbs: overrides.carbs ?? 0,
    fat: overrides.fat ?? 5.4,
  };
}

function makeDay(date: string, entries: DiaryEntry[]): DiaryDay {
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
  for (const entry of entries) {
    meals[entry.meal].push(entry);
    calories += entry.calories;
    protein += entry.protein;
    carbs += entry.carbs;
    fat += entry.fat;
  }
  return {
    date,
    epochDay: 0,
    entries,
    meals,
    totals: { calories, protein, carbs, fat },
    verificationStatus: 'verified',
  };
}

describe('one-tap recent-food chip re-log', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('opens one confirm item with the stored grams, serving and meal (no text re-parse)', async () => {
    const serving = makeGramServing('50321', 165);
    const days = [
      makeDay('2026-11-28', [makeEntry({ entryId: 'old', meal: 'Lunch' })]),
      // Most recent usage wins the stored meal and amount.
      makeDay('2026-11-29', [
        makeEntry({ entryId: 'new', meal: 'Dinner', numberOfUnits: 175, servingDescription: '175 g' }),
      ]),
    ];

    const [chicken] = computeRecentFrequentFoods(days);
    expect(chicken.lastMeal).toBe('Dinner');

    const logFood = vi.fn();
    const source = {
      peekCachedFood: vi.fn(async () => makeDetail('1641', serving)),
      getFood: vi.fn(async () => makeDetail('1641', serving)),
      logFood,
    };

    const resolution = await resolveQuickRelogFromRecentFood(chicken, 'Breakfast', source);

    expect(resolution.kind).toBe('confirm');
    if (resolution.kind !== 'confirm') return;

    // Stored meal wins over the currently selected fallback meal.
    expect(resolution.meal).toBe('Dinner');
    expect(resolution.session.meal).toBe('Dinner');
    expect(resolution.session.autoFocusFirstAmount).toBe(true);
    expect(resolution.session.items).toHaveLength(1);

    const [item] = resolution.session.items;
    expect(item.grams).toBe(175);
    expect(item.inputMode).toBe('grams');
    expect(item.autoFocusAmount).toBe(true);
    expect(item.entryNameOverride).toBe('Tavuk Göğsü');
    expect(item.candidates[0].foodId).toBe('1641');
    expect(item.candidates[0].serving.servingId).toBe('50321');

    // Exactly one write payload is reachable after an explicit confirm — never a duplicate.
    const payloads = buildQueuedPayloadsFromConfirmItems(
      resolution.session.items,
      '2026-11-29',
      resolution.session.meal
    );
    expect(payloads).toHaveLength(1);
    expect(payloads[0].request.foodId).toBe('1641');
    expect(payloads[0].request.servingId).toBe('50321');

    // Opening the sheet itself is read-only: no write was attempted.
    expect(logFood).not.toHaveBeenCalled();
    expect(source.getFood).not.toHaveBeenCalled(); // served from the permanent cache
  });

  it('falls back to the composer prefill with Turkish copy when the food was deleted', async () => {
    const serving = makeGramServing('50321', 165);
    const days = [
      makeDay('2026-11-29', [
        makeEntry({
          foodId: 'deleted-999',
          servingId: 'deleted-serving',
          name: 'Silinmiş Besin',
          meal: 'Dinner',
          numberOfUnits: 120,
          servingDescription: '120 g',
        }),
      ]),
    ];

    const [gone] = computeRecentFrequentFoods(days);
    const getFood = vi.fn(async () => {
      throw new Error('food not found');
    });
    const cache = { peekCachedFood: vi.fn(async () => null), getFood };

    const resolution = await resolveQuickRelogFromRecentFood(gone, 'Lunch', cache);

    expect(resolution.kind).toBe('composer_fallback');
    if (resolution.kind !== 'composer_fallback') return;
    expect(resolution.meal).toBe('Dinner');
    expect(resolution.message).toBe(formatQuickRelogUnavailableMessage('Silinmiş Besin'));
    expect(resolution.message).toContain('bulunamadı');
    expect(resolution.composerPrefillText).toBe('120 g Silinmiş Besin');

    // The secondary path still builds usable composer text from the stored record.
    expect(buildComposerTextWithRecentFood('', gone)).toBe('120 g Silinmiş Besin');
    expect(buildComposerTextWithRecentFood('2 adet yumurta', gone)).toBe(
      '2 adet yumurta, 120 g Silinmiş Besin'
    );
  });

  it('falls back when the stored record has no foodId and never resolves an empty sheet', async () => {
    const days = [
      makeDay('2026-11-29', [
        makeEntry({ foodId: '', servingId: '', name: 'Ad-hoc Besin', numberOfUnits: 1, servingDescription: '1 porsiyon' }),
      ]),
    ];
    const [adhoc] = computeRecentFrequentFoods(days);

    const resolution = await resolveQuickRelogFromRecentFood(adhoc, 'Other', {
      getFood: async () => {
        throw new Error('must not be called without a foodId');
      },
    });

    expect(resolution.kind).toBe('composer_fallback');
    if (resolution.kind !== 'composer_fallback') return;
    expect(resolution.composerPrefillText).toBe('1 porsiyon Ad-hoc Besin');
  });
});
