import type { FoodServing } from './types.js';

/**
 * FatSecret `number_of_units` conversion utilities.
 *
 * EMPIRICAL RULE (verified against FatSecret `food_entry.create`):
 *
 * 1. Gram-based servings (e.g. `"100 g"`, `"1 g"`, `measurement_description: "g"`):
 *    `number_of_units` equals **GRAMS**, NOT a multiple of 100 g.
 *    - Passing `number_of_units = 2` with a `"100 g"` serving logs `"2 g"`, not `"200 g"`.
 *    - Passing `number_of_units = 200` with a `"100 g"` serving logs `"200 g"`.
 *
 * 2. Count-based servings (`cup`, `piece`, `slice`, `oz`, `large`, `tbsp`, etc.):
 *    `number_of_units` is a **count** of that serving unit.
 *    - `"1 cup"` (`metric_serving_amount: 240`, `metric_serving_unit: "g"`, `number_of_units: 1`):
 *      120 g -> `0.5` cups.
 *    - `"2 slices"` (`metric_serving_amount: 60`, `metric_serving_unit: "g"`, `number_of_units: 2`):
 *      90 g -> `3` slices (30 g per slice).
 *    - `"1 oz"` (`metric_serving_amount: 28.35`, `metric_serving_unit: "g"`):
 *      56.7 g -> `2` oz.
 */

export type ServingUnitMeta = Pick<
  FoodServing,
  | 'description'
  | 'measurement_description'
  | 'metric_serving_amount'
  | 'metric_serving_unit'
  | 'number_of_units'
>;

export const GRAMS_PER_OZ = 28.349523125;

const GRAM_UNITS = new Set(['g', 'gr', 'gram', 'grams']);
const OZ_UNITS = new Set(['oz', 'ounce', 'ounces']);
const PURE_GRAM_DESC_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)\s*$/i;
const PURE_OZ_DESC_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(?:oz|ounces?)\s*$/i;

function normalizeUnit(unit?: string | null): string {
  return (unit ?? '').trim().toLowerCase();
}

function roundUnits(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Determines whether a FatSecret serving is gram-based (as opposed to a count unit
 * like cup, piece, slice, large, or oz).
 *
 * Note: Count-based servings commonly carry `metric_serving_unit: "g"` alongside
 * `measurement_description: "cup"` — those are NOT gram-based servings.
 */
export function isGramBasedServing(serving: ServingUnitMeta): boolean {
  const measurement = normalizeUnit(serving.measurement_description);
  if (measurement.length > 0) {
    return GRAM_UNITS.has(measurement);
  }
  return PURE_GRAM_DESC_RE.test(serving.description ?? '');
}

/**
 * Converts a target weight in grams to the `number_of_units` expected by
 * FatSecret's `food_entry.create` endpoint using the serving's authoritative metadata.
 */
export function gramsToNumberOfUnits(grams: number, serving: ServingUnitMeta): number {
  if (!Number.isFinite(grams) || grams <= 0) {
    throw new RangeError(`grams must be a positive finite number, received ${String(grams)}.`);
  }

  // Gram-based servings take grams directly as `number_of_units`.
  if (isGramBasedServing(serving)) {
    return roundUnits(grams);
  }

  const metricUnit = normalizeUnit(serving.metric_serving_unit);
  const metricAmount = serving.metric_serving_amount;
  const baseUnits =
    typeof serving.number_of_units === 'number' &&
    Number.isFinite(serving.number_of_units) &&
    serving.number_of_units > 0
      ? serving.number_of_units
      : 1;

  // Count-based serving with explicit gram weight.
  if (
    GRAM_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    const gramsPerUnit = metricAmount / baseUnits;
    return roundUnits(grams / gramsPerUnit);
  }

  // Count-based serving whose metric weight is reported in ounces.
  if (
    OZ_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    const gramsPerUnit = (metricAmount * GRAMS_PER_OZ) / baseUnits;
    return roundUnits(grams / gramsPerUnit);
  }

  // Ounce serving without explicit metric_serving_amount.
  const measurement = normalizeUnit(serving.measurement_description);
  if (OZ_UNITS.has(measurement)) {
    return roundUnits(grams / GRAMS_PER_OZ);
  }

  const ozDescMatch = PURE_OZ_DESC_RE.exec(serving.description ?? '');
  if (ozDescMatch) {
    const descOz = Number(ozDescMatch[1].replace(',', '.'));
    if (Number.isFinite(descOz) && descOz > 0) {
      const gramsPerUnit = (descOz * GRAMS_PER_OZ) / baseUnits;
      return roundUnits(grams / gramsPerUnit);
    }
  }

  throw new Error(
    `Cannot convert ${grams}g to units for serving "${serving.description}" without metric gram or oz metadata.`
  );
}
