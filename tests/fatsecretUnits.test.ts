import { describe, it, expect } from 'vitest';
import {
  GRAMS_PER_OZ,
  computeDensityPer100,
  computeMacrosForAmount,
  gramToUnits,
  isGramBasedServing,
  isMlBasedServing,
  mlToUnits,
  selectDefaultServing,
  ServingUnitInput,
} from '../src/services/fatsecret/units';
import { ServingOption } from '../src/services/fatsecret/types';

describe('FatSecret gramToUnits conversion', () => {
  it('returns GRAMS directly for gram-based servings (empirical FatSecret API rule)', () => {
    const serving100g: ServingUnitInput = {
      description: '100 g',
      measurementDescription: 'g',
      metricAmount: 100,
      metricUnit: 'g',
      numberOfUnits: 100,
    };

    expect(isGramBasedServing(serving100g)).toBe(true);
    // Live API behavior: passing 2 logs "2 g", passing 200 logs "200 g"
    expect(gramToUnits(2, serving100g)).toBe(2);
    expect(gramToUnits(200, serving100g)).toBe(200);
    expect(gramToUnits(150, serving100g)).toBe(150);
    expect(gramToUnits(75.5, serving100g)).toBe(75.5);

    // Also works when only description ("100 g" / "1 g") is present without measurementDescription
    const servingDescriptionOnly: ServingUnitInput = {
      description: '100 g',
      metricAmount: 100,
      metricUnit: 'g',
    };
    expect(isGramBasedServing(servingDescriptionOnly)).toBe(true);
    expect(gramToUnits(200, servingDescriptionOnly)).toBe(200);

    const serving1g: ServingUnitInput = {
      description: '1 g',
      measurementDescription: 'gram',
      metricAmount: 1,
      metricUnit: 'g',
      numberOfUnits: 1,
    };
    expect(isGramBasedServing(serving1g)).toBe(true);
    expect(gramToUnits(85, serving1g)).toBe(85);
  });

  it('handles F-03 / F-04 edge cases: "100 g" measurementDescription, "(cooked)", "3 oz", ml, and zero-underflow', () => {
    // F-03 Gap 4.1: measurementDescription = "100 g" must be treated as gram-based (never 100x under-logged!)
    const serving100gMeasurement: ServingUnitInput = {
      description: '100 g',
      measurementDescription: '100 g',
      metricAmount: 100,
      metricUnit: 'g',
    };
    expect(isGramBasedServing(serving100gMeasurement)).toBe(true);
    expect(gramToUnits(150, serving100gMeasurement)).toBe(150);

    // F-03 Gap 4.2: "100 g (cooked)" with missing measurementDescription & numberOfUnits
    const cooked100g: ServingUnitInput = {
      description: '100 g (cooked)',
      metricAmount: 100,
      metricUnit: 'g',
    };
    expect(isGramBasedServing(cooked100g)).toBe(true);
    expect(gramToUnits(150, cooked100g)).toBe(150);

    // F-03 Gap 4.4: "3 oz" without numberOfUnits -> metricAmount=85.05g for 3 oz => 1 oz = 28.35g
    const threeOzServing: ServingUnitInput = {
      description: '3 oz',
      measurementDescription: 'oz',
      metricAmount: 85.05,
      metricUnit: 'g',
    };
    expect(gramToUnits(85.05, threeOzServing)).toBe(3);

    // F-03 Gap 4.3: ml-based serving
    const mlServing: ServingUnitInput = {
      description: '100 ml',
      measurementDescription: 'ml',
      metricAmount: 100,
      metricUnit: 'ml',
      numberOfUnits: 100,
    };
    expect(isMlBasedServing(mlServing)).toBe(true);
    expect(mlToUnits(250, mlServing)).toBe(250);

    // F-04: Underflow guard — tiny grams against huge serving must throw instead of silently rounding to 0
    const hugeServing: ServingUnitInput = {
      description: '1 kg tub',
      measurementDescription: 'tub',
      metricAmount: 1000,
      metricUnit: 'g',
      numberOfUnits: 1,
    };
    expect(() => gramToUnits(0.1, hugeServing)).toThrow(/too small|UNIT_UNDERFLOW/i);
  });

  it('converts grams into a count for cup servings (never treated as gram-based)', () => {
    const cupServing: ServingUnitInput = {
      description: '1 cup',
      measurementDescription: 'cup',
      metricAmount: 240,
      metricUnit: 'g',
      numberOfUnits: 1,
    };

    expect(isGramBasedServing(cupServing)).toBe(false);
    expect(gramToUnits(240, cupServing)).toBe(1);
    expect(gramToUnits(120, cupServing)).toBe(0.5);
    expect(gramToUnits(360, cupServing)).toBe(1.5);
  });

  it('converts grams into a count for piece / egg / slice servings', () => {
    const pieceServing: ServingUnitInput = {
      description: '1 piece',
      measurementDescription: 'piece',
      metricAmount: 50,
      metricUnit: 'g',
      numberOfUnits: 1,
    };

    expect(isGramBasedServing(pieceServing)).toBe(false);
    expect(gramToUnits(150, pieceServing)).toBe(3);
    expect(gramToUnits(25, pieceServing)).toBe(0.5);

    // Multi-unit base serving: "2 slices" = 60 g -> 1 slice = 30 g -> 90 g = 3 slices
    const twoSlicesServing: ServingUnitInput = {
      description: '2 slices',
      measurementDescription: 'slice',
      metricAmount: 60,
      metricUnit: 'g',
      numberOfUnits: 2,
    };
    expect(isGramBasedServing(twoSlicesServing)).toBe(false);
    expect(gramToUnits(90, twoSlicesServing)).toBe(3);
    expect(gramToUnits(60, twoSlicesServing)).toBe(2);
  });

  it('converts grams into a count for oz servings (with metric grams or pure oz)', () => {
    const ozWithMetricGrams: ServingUnitInput = {
      description: '1 oz',
      measurementDescription: 'oz',
      metricAmount: 28.35,
      metricUnit: 'g',
      numberOfUnits: 1,
    };
    expect(isGramBasedServing(ozWithMetricGrams)).toBe(false);
    expect(gramToUnits(56.7, ozWithMetricGrams)).toBe(2);

    const ozWithMetricOz: ServingUnitInput = {
      description: '1 oz',
      measurementDescription: 'oz',
      metricAmount: 1,
      metricUnit: 'oz',
      numberOfUnits: 1,
    };
    expect(gramToUnits(GRAMS_PER_OZ * 3, ozWithMetricOz)).toBe(3);

    const ozWithoutMetricAmount: ServingUnitInput = {
      description: '1 oz',
      measurementDescription: 'oz',
    };
    expect(gramToUnits(GRAMS_PER_OZ, ozWithoutMetricAmount)).toBe(1);
  });

  it('selects gram-based default serving and computes per-100g density & scaled macros accurately', () => {
    const servings: ServingOption[] = [
      {
        servingId: 's_cup',
        description: '1 cup',
        measurementDescription: 'cup',
        metricAmount: 140,
        metricUnit: 'g',
        numberOfUnits: 1,
        calories: 231,
        protein: 43.4,
        carbs: 0,
        fat: 5,
      },
      {
        servingId: 's_100g',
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
    ];

    const best = selectDefaultServing(servings);
    expect(best?.servingId).toBe('s_100g');

    const density = computeDensityPer100(servings[0]);
    expect(density.kcalPer100).toBe(165);
    expect(density.proteinPer100).toBe(31);

    const scaled = computeMacrosForAmount(servings[1], 150, 'grams');
    expect(scaled).toEqual({
      calories: 248,
      protein: 46.5,
      carbs: 0,
      fat: 5.4,
    });
  });

  it('throws clear errors on invalid grams or unconvertible non-gram servings', () => {
    const gramServing: ServingUnitInput = {
      description: '100 g',
      measurementDescription: 'g',
    };

    expect(() => gramToUnits(0, gramServing)).toThrow(RangeError);
    expect(() => gramToUnits(-50, gramServing)).toThrow(RangeError);
    expect(() => gramToUnits(Number.NaN, gramServing)).toThrow(RangeError);

    const mysteryServing: ServingUnitInput = {
      description: '1 serving',
      measurementDescription: 'serving',
    };
    expect(() => gramToUnits(100, mysteryServing)).toThrow(/Cannot convert 100g/);
  });
});
