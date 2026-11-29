import { describe, expect, it, vi } from 'vitest';
import {
  COMPOSER_MIN_TOUCH_TARGET,
  ConfirmItem,
  DiaryDay,
  DiaryEntry,
  ParsedFoodClause,
  ResolvedFoodCandidate,
  ServingOption,
  buildTopFoods30d,
  clearNutritionComposerAutoFocus,
  computeInitialDetailedChartWidth,
  confirmItemsReducer,
  consumeNutritionComposerAutoFocus,
  dateToEpochDay,
  formatAmountModelLabel,
  formatCandidateChipDensity,
  formatConfirmItemAmount,
  formatConfirmItemConversionHint,
  getDefaultMealForLocalTime,
  localizeServingDescription,
  peekNutritionComposerAutoFocus,
  reduceRemoveConfirmItem,
  requestNutritionComposerAutoFocus,
  resolveConfirmItemUnitLabel,
  resolveDiaryEntryAmountModel,
  unitDisplayLabel,
} from '../src/services/fatsecret';

function makeServing(overrides: Partial<ServingOption> = {}): ServingOption {
  return {
    servingId: 'srv-1',
    description: '1 serving',
    measurementDescription: 'serving',
    numberOfUnits: 1,
    calories: 140,
    protein: 10,
    carbs: 15,
    fat: 4,
    isGramBased: false,
    isMlBased: false,
    supportsGrams: false,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<ResolvedFoodCandidate> = {}): ResolvedFoodCandidate {
  const serving = overrides.serving ?? makeServing();
  return {
    foodId: 'food-1',
    name: 'Protein Bar',
    foodType: 'Brand',
    serving,
    servings: [serving],
    kcalPer100g: null,
    proteinPer100g: null,
    carbsPer100g: null,
    fatPer100g: null,
    supportsGrams: Boolean(serving.supportsGrams),
    isMlBased: Boolean(serving.isMlBased),
    qualifier: { kind: 'brand', label: 'Marka' },
    ...overrides,
  };
}

function makeClause(overrides: Partial<ParsedFoodClause> = {}): ParsedFoodClause {
  return {
    raw: '2 porsiyon protein bar',
    normalizedClause: '2 porsiyon protein bar',
    foodName: 'protein bar',
    grams: null,
    count: 2,
    unit: 'porsiyon',
    gramsPerUnit: null,
    isLiquid: false,
    category: 'branded',
    matchedBrand: null,
    explicitState: null,
    ...overrides,
  };
}

function makeConfirmItem(overrides: Partial<ConfirmItem> = {}): ConfirmItem {
  const candidate = makeCandidate();
  return {
    id: 'item-1',
    idempotencyKey: 'idem-1',
    clause: makeClause(),
    candidates: [candidate],
    selectedCandidateIndex: 0,
    grams: 0,
    count: 2,
    inputMode: 'count',
    status: 'auto_accepted',
    hasDensitySpreadOver25Pct: false,
    allowDuplicate: false,
    ...overrides,
  };
}

describe('Item 1 (doc #8): Composer target floor & default meal schedule', () => {
  it('enforces a >= 44px minimum touch target constant for composer controls', () => {
    expect(COMPOSER_MIN_TOUCH_TARGET).toBeGreaterThanOrEqual(44);
  });

  it('keeps time-based meal defaulting to Lunch/Dinner without imposing a breakfast assumption', () => {
    // 09:30 Istanbul (06:30 UTC) -> Lunch; 18:30 Istanbul (15:30 UTC) -> Dinner
    expect(getDefaultMealForLocalTime(new Date('2026-05-01T06:30:00Z'))).toBe('Lunch');
    expect(getDefaultMealForLocalTime(new Date('2026-05-01T15:30:00Z'))).toBe('Dinner');
  });
});

describe('Item 2 (doc #9): Turkish unit display & serving vs gram safety', () => {
  it('maps folded Turkish and English FatSecret units to Turkish display labels via unitDisplayLabel()', () => {
    expect(unitDisplayLabel('kasik')).toBe('yemek kaşığı');
    expect(unitDisplayLabel('olcek')).toBe('ölçek');
    expect(unitDisplayLabel('avuc')).toBe('avuç');
    expect(unitDisplayLabel('serving')).toBe('porsiyon');
    expect(unitDisplayLabel('Servings')).toBe('porsiyon');
    expect(unitDisplayLabel('slice')).toBe('dilim');
    expect(unitDisplayLabel('cup')).toBe('bardak');
    expect(unitDisplayLabel('scoop')).toBe('ölçek');
    expect(unitDisplayLabel('tbsp')).toBe('yemek kaşığı');
    expect(unitDisplayLabel('tsp')).toBe('çay kaşığı');
    expect(unitDisplayLabel('bottle')).toBe('şişe');
    expect(unitDisplayLabel('bowl')).toBe('kase');
  });

  it('never renders a serving-based item as bare grams or a unitless number', () => {
    const servingCand = makeCandidate({
      serving: makeServing({
        description: '1 serving',
        measurementDescription: 'serving',
      }),
    });
    const countItem = makeConfirmItem({
      candidates: [servingCand],
      inputMode: 'count',
      count: 2,
      grams: 0,
      clause: makeClause({ unit: null }),
    });

    const unit = resolveConfirmItemUnitLabel(countItem);
    const formatted = formatConfirmItemAmount(countItem);

    expect(unit).toBe('porsiyon');
    expect(unit).not.toBe('g');
    expect(formatted).toBe('2 porsiyon');
    expect(formatted).not.toMatch(/\b\d+\s*g\b/i);
    expect(formatted).not.toMatch(/^\d+$/);

    // Even if serving metadata mistakenly carries 'g' on a count-mode item, never emit bare grams
    const noisyCountItem = makeConfirmItem({
      inputMode: 'count',
      count: 1.5,
      candidates: [
        makeCandidate({
          serving: makeServing({
            description: '1 slice',
            measurementDescription: 'g',
          }),
        }),
      ],
      clause: makeClause({
        raw: '1.5 dilim ekmek',
        normalizedClause: '1.5 dilim ekmek',
        foodName: 'ekmek',
        count: 1.5,
        unit: 'slice',
        category: 'generic',
      }),
    });
    expect(resolveConfirmItemUnitLabel(noisyCountItem)).toBe('dilim');
    expect(formatConfirmItemAmount(noisyCountItem)).toBe('1.5 dilim');

    // DiaryEntryAmountModel for serving-based diary entry also never renders bare grams
    const entry: DiaryEntry = {
      entryId: 'e-1',
      foodId: 'food-1',
      name: 'Protein Bar',
      servingId: 'srv-1',
      servingDescription: '1 serving',
      numberOfUnits: 2,
      meal: 'Other',
      calories: 280,
      protein: 20,
      carbs: 30,
      fat: 8,
    };
    const model = resolveDiaryEntryAmountModel(entry, null);
    expect(model.inputMode).toBe('count');
    expect(model.unitLabel).toBe('porsiyon');
    expect(formatAmountModelLabel(entry, model)).toBe('2 porsiyon');
  });

  it('formats ml-based liquid items with ml unit and Turkish conversion hint', () => {
    const ayranServing = makeServing({
      description: '1 cup (200 ml)',
      measurementDescription: 'cup',
      metricAmount: 200,
      metricUnit: 'ml',
      numberOfUnits: 1,
      calories: 76,
      protein: 4,
      carbs: 6,
      fat: 4,
      isGramBased: false,
      isMlBased: true,
      supportsGrams: false,
    });
    const ayranCand = makeCandidate({
      name: 'Ayran',
      serving: ayranServing,
      kcalPer100g: 38,
      proteinPer100g: 2,
      supportsGrams: false,
      isMlBased: true,
    });
    const ayranItem = makeConfirmItem({
      candidates: [ayranCand],
      inputMode: 'grams',
      grams: 300,
      count: 0,
    });

    expect(resolveConfirmItemUnitLabel(ayranItem)).toBe('ml');
    expect(formatConfirmItemAmount(ayranItem)).toBe('300 ml');
    expect(formatConfirmItemConversionHint(ayranItem)).toBe('≈ 1.5 bardak');
    expect(formatCandidateChipDensity(ayranCand).kcalLabel).toBe('38 kcal/100 ml');
    expect(formatCandidateChipDensity(ayranCand).accessibilityDensity).toContain('100 mililitrede');
  });

  it('shows serving unit on candidate chips when kcalPer100g is unavailable (never says "100 gramda")', () => {
    const servingOnlyCand = makeCandidate({
      kcalPer100g: null,
      proteinPer100g: null,
      serving: makeServing({
        description: '1 serving',
        calories: 140,
        protein: 12,
      }),
    });

    const density = formatCandidateChipDensity(servingOnlyCand);
    expect(density.kcalLabel).toBe('140 kcal / 1 porsiyon');
    expect(density.accessibilityDensity).toContain('1 porsiyon için 140 kalori');
    expect(density.accessibilityDensity).not.toContain('100 gramda');
  });

  it('localizes English and ASCII serving descriptions into Turkish while preserving metric weights', () => {
    expect(localizeServingDescription('1 serving (30 g)')).toBe('1 porsiyon (30 g)');
    expect(localizeServingDescription('2 slices')).toBe('2 dilim');
    expect(localizeServingDescription('1 scoop (32 g)')).toBe('1 ölçek (32 g)');
    expect(localizeServingDescription('100 g')).toBe('100 g');
    expect(localizeServingDescription('250 ml')).toBe('250 ml');
  });

  it('keeps distinct custom branded foods sharing a generic foodId separate in buildTopFoods30d', () => {
    const day: DiaryDay = {
      date: '2026-05-01',
      epochDay: dateToEpochDay('2026-05-01'),
      entries: [
        {
          entryId: 'e1',
          foodId: 'generic-123',
          name: 'Aly Tortilla',
          servingDescription: '1 adet',
          numberOfUnits: 1,
          meal: 'Lunch',
          calories: 180,
          protein: 5,
          carbs: 30,
          fat: 4,
        },
        {
          entryId: 'e2',
          foodId: 'generic-123',
          name: 'Uno Tam Buğday Lavaş',
          servingDescription: '1 adet',
          numberOfUnits: 1,
          meal: 'Dinner',
          calories: 160,
          protein: 6,
          carbs: 28,
          fat: 3,
        },
      ],
      meals: { Breakfast: [], Lunch: [], Dinner: [], Other: [] },
      totals: { calories: 340, protein: 11, carbs: 58, fat: 7 },
    };

    const daysByDate = new Map<string, DiaryDay>([[day.date, day]]);
    const top = buildTopFoods30d(daysByDate, '2026-05-01');
    expect(top).toHaveLength(2);
    expect(top.map(t => t.name).sort()).toEqual(['Aly Tortilla', 'Uno Tam Buğday Lavaş']);
  });
});

describe('Item 4 (doc #12): Pure confirm-sheet item removal reducer (zero side effects)', () => {
  it('runs without console writes, timers, or mutations even under StrictMode double-invocation', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    try {
      const onlyItem = Object.freeze(makeConfirmItem({ id: 'only-1', status: 'auto_accepted' }));
      const frozenItems = Object.freeze([onlyItem]);
      const frozenState = Object.freeze({
        items: frozenItems as unknown as ConfirmItem[],
        pendingAutoDismiss: false,
      });

      // StrictMode double-invocation of the reducer with identical frozen inputs
      const first = confirmItemsReducer(frozenState, { type: 'REMOVE_ITEM', itemId: 'only-1' });
      const second = confirmItemsReducer(frozenState, { type: 'REMOVE_ITEM', itemId: 'only-1' });

      expect(first).toEqual(second);
      expect(first.pendingAutoDismiss).toBe(true);
      expect(first.items[0].status).toBe('removed');
      expect(onlyItem.status).toBe('auto_accepted'); // input untouched

      // Clearing auto-dismiss intent is also pure and deterministic
      const cleared = confirmItemsReducer(first, { type: 'CLEAR_AUTO_DISMISS' });
      expect(cleared.pendingAutoDismiss).toBe(false);
      expect(cleared.items).toBe(first.items);

      // Zero side effects inside reducer
      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(timeoutSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      timeoutSpy.mockRestore();
    }
  });

  it('sets shouldDismiss false when another visible or already-written item remains', () => {
    const items = [
      makeConfirmItem({ id: 'a', status: 'auto_accepted' }),
      makeConfirmItem({ id: 'b', status: 'auto_accepted' }),
    ];
    const afterOneRemoved = reduceRemoveConfirmItem(items, 'a');
    expect(afterOneRemoved.shouldDismiss).toBe(false);

    const withWritten = [
      makeConfirmItem({ id: 'w', status: 'written' }),
      makeConfirmItem({ id: 'u', status: 'failed' }),
    ];
    const afterFailedRemoved = reduceRemoveConfirmItem(withWritten, 'u');
    expect(afterFailedRemoved.shouldDismiss).toBe(false);
  });
});

describe('Item 6 (doc #14): Initial DetailedNutritionModal chart width calculation', () => {
  it('computes synchronous chart width matching 390px viewport to prevent mount snap', () => {
    expect(computeInitialDetailedChartWidth(390)).toBe(328);
    expect(computeInitialDetailedChartWidth(430)).toBe(368);
    expect(computeInitialDetailedChartWidth(0)).toBe(296);
    expect(computeInitialDetailedChartWidth(180)).toBe(296);
  });
});

describe('Item 7: Home "+ Ekle" -> NutritionTab composer autoFocus handoff', () => {
  it('consumes a pending auto-focus request exactly once and clears cleanly', () => {
    clearNutritionComposerAutoFocus();
    expect(peekNutritionComposerAutoFocus()).toBe(false);
    expect(consumeNutritionComposerAutoFocus()).toBe(false);

    requestNutritionComposerAutoFocus();
    expect(peekNutritionComposerAutoFocus()).toBe(true);
    expect(consumeNutritionComposerAutoFocus()).toBe(true);
    expect(peekNutritionComposerAutoFocus()).toBe(false);
    expect(consumeNutritionComposerAutoFocus()).toBe(false);

    requestNutritionComposerAutoFocus();
    clearNutritionComposerAutoFocus();
    expect(peekNutritionComposerAutoFocus()).toBe(false);
  });
});
