/**
 * FatSecret `number_of_units` conversion utilities.
 *
 * EMPIRICAL RULE (verified directly against the live FatSecret API):
 *
 * 1. Gram-based servings (e.g. "100 g", "1 g", `measurement_description: "g"`):
 *    `number_of_units` equals **GRAMS**, NOT a multiple of the 100 g serving!
 *    - Passing `number_of_units = 2` with a `"100 g"` serving logs **"2 g"**
 *      (1/50th of 100 g — a silent 100x under-log bug if you divide by 100).
 *    - Passing `number_of_units = 200` with a `"100 g"` serving logs **"200 g"**.
 *    This happens because FatSecret internally stores gram servings with a
 *    unit size of 1 g (the "100 g" serving definition itself has
 *    `number_of_units = 100` and `measurement_description = "g"`).
 *
 * 2. Count-based servings (cup, piece, slice, oz, large, scoop, tbsp, etc.):
 *    `number_of_units` is a **count** of that serving unit.
 *    - Example: for `"1 cup"` (`metricAmount = 240 g`, `numberOfUnits = 1`),
 *      120 g -> `0.5` cups.
 *    - Example: for `"1 oz"` (`metricAmount = 28.35 g`, `numberOfUnits = 1`),
 *      56.7 g -> `2` oz.
 *    - Example: for `"2 slices"` (`metricAmount = 60 g`, `numberOfUnits = 2`),
 *      90 g -> `3` slices (each slice is 30 g).
 */

import { ServingOption } from './types';

export type ServingUnitInput = Pick<
  ServingOption,
  'description' | 'measurementDescription' | 'metricAmount' | 'metricUnit' | 'numberOfUnits'
>;

export const GRAMS_PER_OZ = 28.349523125;

const GRAM_MEASUREMENT_UNITS = new Set(['g', 'gr', 'gram', 'grams']);
const OZ_MEASUREMENT_UNITS = new Set(['oz', 'ounce', 'ounces']);
const PURE_GRAM_DESCRIPTION_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)\s*$/i;
const PURE_OZ_DESCRIPTION_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(?:oz|ounces?)\s*$/i;

function normalizeUnit(unit?: string): string {
  return (unit ?? '').trim().toLowerCase();
}

function roundUnits(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Determines whether a FatSecret serving is gram-based (as opposed to a discrete
 * count unit like cup, piece, slice, large, or oz).
 *
 * Note: Count-based servings often ALSO carry `metricAmount` + `metricUnit: "g"`
 * (for example `"1 cup"` has `measurementDescription: "cup"` and `metricAmount: 240,
 * metricUnit: "g"`). Those MUST NOT be treated as gram-based servings.
 */
export function isGramBasedServing(serving: ServingUnitInput): boolean {
  const measurement = normalizeUnit(serving.measurementDescription);
  if (measurement.length > 0) {
    return GRAM_MEASUREMENT_UNITS.has(measurement);
  }

  return PURE_GRAM_DESCRIPTION_RE.test(serving.description ?? '');
}

/**
 * Converts a desired weight in grams into the `number_of_units` value expected
 * by FatSecret's `food_entry.create` API for the given serving.
 *
 * - For gram-based servings (e.g. `"100 g"`, `"1 g"`): returns `grams` directly
 *   because FatSecret interprets `number_of_units` as grams (2 -> "2 g", 200 -> "200 g").
 * - For cup / piece / oz / count-based servings: divides `grams` by the gram weight
 *   of a single serving unit to produce a unit count.
 */
export function gramToUnits(grams: number, serving: ServingUnitInput): number {
  if (!Number.isFinite(grams) || grams <= 0) {
    throw new RangeError(`grams must be a positive finite number, received ${String(grams)}.`);
  }

  // Empirical FatSecret API rule: for gram-based servings, number_of_units IS grams.
  // Never divide by 100 for a "100 g" serving — passing 2 logs "2 g", not "200 g".
  if (isGramBasedServing(serving)) {
    return roundUnits(grams);
  }

  const metricUnit = normalizeUnit(serving.metricUnit);
  const metricAmount = serving.metricAmount;
  const baseUnits =
    typeof serving.numberOfUnits === 'number' &&
    Number.isFinite(serving.numberOfUnits) &&
    serving.numberOfUnits > 0
      ? serving.numberOfUnits
      : 1;

  // Count-based serving with an explicit gram weight (e.g. "1 cup" = 240 g,
  // "1 piece" = 50 g, "1 oz" = 28.35 g, "2 slices" = 60 g).
  if (
    GRAM_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    const gramsPerUnit = metricAmount / baseUnits;
    return roundUnits(grams / gramsPerUnit);
  }

  // Ounce-based serving when metric weight is reported in oz (or omitted on an "oz" serving).
  if (
    OZ_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    const gramsPerUnit = (metricAmount * GRAMS_PER_OZ) / baseUnits;
    return roundUnits(grams / gramsPerUnit);
  }

  const measurement = normalizeUnit(serving.measurementDescription);
  if (OZ_MEASUREMENT_UNITS.has(measurement)) {
    return roundUnits(grams / GRAMS_PER_OZ);
  }

  const ozDescMatch = PURE_OZ_DESCRIPTION_RE.exec(serving.description ?? '');
  if (ozDescMatch) {
    const descOz = Number(ozDescMatch[1].replace(',', '.'));
    if (Number.isFinite(descOz) && descOz > 0) {
      const gramsPerUnit = (descOz * GRAMS_PER_OZ) / baseUnits;
      return roundUnits(grams / gramsPerUnit);
    }
  }

  throw new Error(
    `Cannot convert ${grams}g to units for non-gram serving "${serving.description}" without a valid metricAmount in grams or oz.`
  );
}
