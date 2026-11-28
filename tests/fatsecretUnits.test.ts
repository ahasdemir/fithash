import { describe, it, expect } from 'vitest';
import {
  GRAMS_PER_OZ,
  gramToUnits,
  isGramBasedServing,
  ServingUnitInput,
} from '../src/services/fatsecret/units';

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
