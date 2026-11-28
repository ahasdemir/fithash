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
export const MIN_GRAMS = 0.1;
export const MAX_GRAMS = 10_000;
export const MIN_UNITS = 0.001;
export const MAX_UNITS = 10_000;

const GRAM_UNITS = new Set(['g', 'gr', 'gram', 'grams']);
const ML_UNITS = new Set(['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres']);
const OZ_UNITS = new Set(['oz', 'ounce', 'ounces']);
const PURE_GRAM_DESC_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)\s*$/i;
const LEADING_GRAM_DESC_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)(?:\s|$|\()/i;
const PURE_ML_DESC_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:ml|milliliters?|millilitres?)\s*$/i;
const LEADING_ML_DESC_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:ml|milliliters?|millilitres?)(?:\s|$|\()/i;
const PURE_OZ_DESC_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(?:oz|ounces?)\s*$/i;

function normalizeUnit(unit?: string | null): string {
  return (unit ?? '').trim().toLowerCase();
}

export function roundUnits(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  if (!Number.isFinite(rounded) || rounded < MIN_UNITS) {
    throw new RangeError(
      `UNIT_UNDERFLOW: Converted number_of_units (${value}) rounded below minimum ${MIN_UNITS}.`
    );
  }
  return rounded;
}

/**
 * Formats `number_of_units` for FatSecret without ever emitting scientific notation
 * (e.g. `"1e-7"` is impossible).
 */
export function formatUnitsForFatSecret(units: number): string {
  const rounded = roundUnits(units);
  if (rounded > MAX_UNITS) {
    throw new RangeError(
      `number_of_units (${rounded}) exceeds maximum allowed value ${MAX_UNITS}.`
    );
  }
  return rounded.toFixed(3).replace(/\.?0+$/, '');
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
    return GRAM_UNITS.has(measurement) || PURE_GRAM_DESC_RE.test(measurement);
  }
  const desc = serving.description ?? '';
  if (PURE_GRAM_DESC_RE.test(desc)) {
    return true;
  }
  const metricUnit = normalizeUnit(serving.metric_serving_unit);
  return GRAM_UNITS.has(metricUnit) && LEADING_GRAM_DESC_RE.test(desc);
}

/**
 * Determines whether a FatSecret serving is millilitre-based (e.g. `"100 ml"`, `"1 ml"`).
 */
export function isMlBasedServing(serving: ServingUnitMeta): boolean {
  const measurement = normalizeUnit(serving.measurement_description);
  if (measurement.length > 0) {
    return ML_UNITS.has(measurement) || PURE_ML_DESC_RE.test(measurement);
  }
  const desc = serving.description ?? '';
  if (PURE_ML_DESC_RE.test(desc)) {
    return true;
  }
  const metricUnit = normalizeUnit(serving.metric_serving_unit);
  return ML_UNITS.has(metricUnit) && LEADING_ML_DESC_RE.test(desc);
}

/**
 * Returns the gram weight represented by 1 `number_of_units` of this serving,
 * or `null` if the serving cannot be converted from grams.
 */
export function getGramsPerUnit(serving: ServingUnitMeta): number | null {
  if (isGramBasedServing(serving)) {
    return 1;
  }

  const metricUnit = normalizeUnit(serving.metric_serving_unit);
  const metricAmount = serving.metric_serving_amount;
  const hasExplicitBase =
    typeof serving.number_of_units === 'number' &&
    Number.isFinite(serving.number_of_units) &&
    serving.number_of_units > 0;
  const ozDescForBase = PURE_OZ_DESC_RE.exec(serving.description ?? '');
  const inferredBase =
    !hasExplicitBase && ozDescForBase
      ? Number(ozDescForBase[1].replace(',', '.'))
      : 1;
  const baseUnits = hasExplicitBase
    ? serving.number_of_units!
    : Number.isFinite(inferredBase) && inferredBase > 0
      ? inferredBase
      : 1;

  if (
    GRAM_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return metricAmount / baseUnits;
  }

  if (
    OZ_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return (metricAmount * GRAMS_PER_OZ) / baseUnits;
  }

  const measurement = normalizeUnit(serving.measurement_description);
  if (OZ_UNITS.has(measurement)) {
    return GRAMS_PER_OZ;
  }

  const ozDescMatch = PURE_OZ_DESC_RE.exec(serving.description ?? '');
  if (ozDescMatch) {
    const descOz = Number(ozDescMatch[1].replace(',', '.'));
    if (Number.isFinite(descOz) && descOz > 0) {
      // When FatSecret omits `number_of_units` on a pure `"3 oz"` description,
      // the unit itself is 1 oz (just like `"100 g"` has 1 g unit).
      const ozBase = hasExplicitBase ? baseUnits : descOz;
      return (descOz * GRAMS_PER_OZ) / ozBase;
    }
  }

  return null;
}

export function supportsGrams(serving: ServingUnitMeta): boolean {
  return getGramsPerUnit(serving) !== null;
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

  const gramsPerUnit = getGramsPerUnit(serving);
  if (gramsPerUnit !== null && gramsPerUnit > 0) {
    return roundUnits(grams / gramsPerUnit);
  }

  throw new Error(
    `Cannot convert ${grams}g to units for serving "${serving.description}" without metric gram or oz metadata.`
  );
}

/**
 * Converts a target volume in millilitres to the `number_of_units` expected by
 * FatSecret's `food_entry.create` endpoint for ml-based or ml-metric servings.
 */
export function mlToNumberOfUnits(ml: number, serving: ServingUnitMeta): number {
  if (!Number.isFinite(ml) || ml <= 0) {
    throw new RangeError(`ml must be a positive finite number, received ${String(ml)}.`);
  }

  if (isMlBasedServing(serving)) {
    return roundUnits(ml);
  }

  const metricUnit = normalizeUnit(serving.metric_serving_unit);
  const metricAmount = serving.metric_serving_amount;
  const baseUnits =
    typeof serving.number_of_units === 'number' &&
    Number.isFinite(serving.number_of_units) &&
    serving.number_of_units > 0
      ? serving.number_of_units
      : 1;

  if (
    ML_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    const mlPerUnit = metricAmount / baseUnits;
    return roundUnits(ml / mlPerUnit);
  }

  throw new Error(
    `Cannot convert ${ml}ml to units for serving "${serving.description}" without metric ml metadata.`
  );
}
