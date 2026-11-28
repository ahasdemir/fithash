import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRAMS_PER_OZ,
  formatUnitsForFatSecret,
  gramsToNumberOfUnits,
  isGramBasedServing,
  isMlBasedServing,
  mlToNumberOfUnits,
} from '../src/units.js';

describe('units (FatSecret empirical gram vs count rule)', () => {
  it('returns GRAMS directly for gram-based servings (never divides by 100)', () => {
    const serving100g = {
      description: '100 g',
      measurement_description: 'g',
      number_of_units: 100,
      metric_serving_amount: 100,
      metric_serving_unit: 'g',
    };

    assert.equal(isGramBasedServing(serving100g), true);
    assert.equal(gramsToNumberOfUnits(200, serving100g), 200);
    assert.equal(gramsToNumberOfUnits(150, serving100g), 150);
    assert.equal(gramsToNumberOfUnits(2, serving100g), 2);
  });

  it('handles 1 g servings, measurement_description "100 g", and "100 g (cooked)" edge cases', () => {
    const serving1g = {
      description: '1 g',
      measurement_description: 'g',
      number_of_units: 1,
      metric_serving_amount: 1,
      metric_serving_unit: 'g',
    };
    assert.equal(gramsToNumberOfUnits(85.5, serving1g), 85.5);

    const descOnlyGram = {
      description: '100g',
      measurement_description: null,
      number_of_units: null,
      metric_serving_amount: 100,
      metric_serving_unit: 'g',
    };
    assert.equal(isGramBasedServing(descOnlyGram), true);
    assert.equal(gramsToNumberOfUnits(250, descOnlyGram), 250);

    // F-03 edge case 1: measurement_description literally "100 g"
    const measurement100g = {
      description: '100 g',
      measurement_description: '100 g',
      number_of_units: null,
      metric_serving_amount: 100,
      metric_serving_unit: 'g',
    };
    assert.equal(isGramBasedServing(measurement100g), true);
    assert.equal(gramsToNumberOfUnits(200, measurement100g), 200);

    // F-03 edge case 2: description "100 g (cooked)" with missing measurement_description
    const cookedGram = {
      description: '100 g (cooked)',
      measurement_description: null,
      number_of_units: null,
      metric_serving_amount: 100,
      metric_serving_unit: 'g',
    };
    assert.equal(isGramBasedServing(cookedGram), true);
    assert.equal(gramsToNumberOfUnits(200, cookedGram), 200);
  });

  it('converts grams to cup / piece / slice counts using metric_serving_amount and base units', () => {
    const cupServing = {
      description: '1 cup',
      measurement_description: 'cup',
      number_of_units: 1,
      metric_serving_amount: 240,
      metric_serving_unit: 'g',
    };
    assert.equal(isGramBasedServing(cupServing), false);
    assert.equal(gramsToNumberOfUnits(120, cupServing), 0.5);
    assert.equal(gramsToNumberOfUnits(360, cupServing), 1.5);

    const pieceServing = {
      description: '1 large egg',
      measurement_description: 'large',
      number_of_units: 1,
      metric_serving_amount: 50,
      metric_serving_unit: 'g',
    };
    assert.equal(gramsToNumberOfUnits(150, pieceServing), 3);

    const twoSlicesServing = {
      description: '2 slices',
      measurement_description: 'slice',
      number_of_units: 2,
      metric_serving_amount: 60,
      metric_serving_unit: 'g',
    };
    // 60g per 2 slices => 30g per slice => 90g = 3 slices
    assert.equal(gramsToNumberOfUnits(90, twoSlicesServing), 3);
  });

  it('converts grams to ounces for oz servings including "3 oz" without number_of_units', () => {
    const ozWithMetric = {
      description: '1 oz',
      measurement_description: 'oz',
      number_of_units: 1,
      metric_serving_amount: 28.35,
      metric_serving_unit: 'g',
    };
    assert.equal(gramsToNumberOfUnits(56.7, ozWithMetric), 2);

    const ozWithoutMetric = {
      description: '1 oz',
      measurement_description: 'oz',
      number_of_units: 1,
      metric_serving_amount: null,
      metric_serving_unit: null,
    };
    assert.equal(gramsToNumberOfUnits(GRAMS_PER_OZ * 3, ozWithoutMetric), 3);

    // F-03 edge case 4: "3 oz" description with missing number_of_units
    const threeOzDescOnly = {
      description: '3 oz',
      measurement_description: null,
      number_of_units: null,
      metric_serving_amount: null,
      metric_serving_unit: null,
    };
    assert.equal(gramsToNumberOfUnits(GRAMS_PER_OZ * 3, threeOzDescOnly), 3);
  });

  it('handles ml servings via mlToNumberOfUnits and guards zero-underflow & scientific notation', () => {
    const mlServing = {
      description: '100 ml',
      measurement_description: 'ml',
      number_of_units: 100,
      metric_serving_amount: 100,
      metric_serving_unit: 'ml',
    };
    assert.equal(isMlBasedServing(mlServing), true);
    assert.equal(mlToNumberOfUnits(250, mlServing), 250);

    const bottleServing = {
      description: '1 bottle',
      measurement_description: 'bottle',
      number_of_units: 1,
      metric_serving_amount: 500,
      metric_serving_unit: 'ml',
    };
    assert.equal(isMlBasedServing(bottleServing), false);
    assert.equal(mlToNumberOfUnits(250, bottleServing), 0.5);

    // F-04 zero underflow: 0.1g of 240g cup rounds to 0 -> throws UNIT_UNDERFLOW
    const cupServing = {
      description: '1 cup',
      measurement_description: 'cup',
      number_of_units: 1,
      metric_serving_amount: 240,
      metric_serving_unit: 'g',
    };
    assert.throws(() => gramsToNumberOfUnits(0.1, cupServing), /UNIT_UNDERFLOW/);

    // F-04 formatting: never emits scientific notation
    assert.equal(formatUnitsForFatSecret(0.001), '0.001');
    assert.equal(formatUnitsForFatSecret(200), '200');
    assert.equal(formatUnitsForFatSecret(1.5), '1.5');
    assert.throws(() => formatUnitsForFatSecret(1e-7), /UNIT_UNDERFLOW/);
  });

  it('rejects non-positive grams and non-gram servings without gram/oz metric weight', () => {
    const mlOnlyServing = {
      description: '1 bottle',
      measurement_description: 'bottle',
      number_of_units: 1,
      metric_serving_amount: 500,
      metric_serving_unit: 'ml',
    };

    assert.throws(() => gramsToNumberOfUnits(0, mlOnlyServing), RangeError);
    assert.throws(() => gramsToNumberOfUnits(-50, mlOnlyServing), RangeError);
    assert.throws(() => gramsToNumberOfUnits(250, mlOnlyServing), /without metric gram or oz/);
  });
});
