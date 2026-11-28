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

import { MacroTotals, ServingOption } from './types';

export type ServingUnitInput = Pick<
  ServingOption,
  'description' | 'measurementDescription' | 'metricAmount' | 'metricUnit' | 'numberOfUnits'
>;

export const GRAMS_PER_OZ = 28.349523125;
export const MIN_UNITS = 0.001;
export const MAX_UNITS = 10_000;

const GRAM_MEASUREMENT_UNITS = new Set(['g', 'gr', 'gram', 'grams']);
const ML_MEASUREMENT_UNITS = new Set(['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres']);
const OZ_MEASUREMENT_UNITS = new Set(['oz', 'ounce', 'ounces']);
const PURE_GRAM_DESCRIPTION_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)\s*$/i;
const LEADING_GRAM_DESCRIPTION_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|grams?)(?:\s|$|\()/i;
const PURE_ML_DESCRIPTION_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:ml|milliliters?|millilitres?)\s*$/i;
const LEADING_ML_DESCRIPTION_RE = /^\s*\d+(?:[.,]\d+)?\s*(?:ml|milliliters?|millilitres?)(?:\s|$|\()/i;
const PURE_OZ_DESCRIPTION_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(?:oz|ounces?)\s*$/i;

function normalizeUnit(unit?: string): string {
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
    return GRAM_MEASUREMENT_UNITS.has(measurement) || PURE_GRAM_DESCRIPTION_RE.test(measurement);
  }

  const desc = serving.description ?? '';
  if (PURE_GRAM_DESCRIPTION_RE.test(desc)) {
    return true;
  }

  const metricUnit = normalizeUnit(serving.metricUnit);
  return GRAM_MEASUREMENT_UNITS.has(metricUnit) && LEADING_GRAM_DESCRIPTION_RE.test(desc);
}

/**
 * Determines whether a FatSecret serving is millilitre-based (e.g. `"100 ml"`, `"1 ml"`).
 */
export function isMlBasedServing(serving: ServingUnitInput): boolean {
  const measurement = normalizeUnit(serving.measurementDescription);
  if (measurement.length > 0) {
    return ML_MEASUREMENT_UNITS.has(measurement) || PURE_ML_DESCRIPTION_RE.test(measurement);
  }

  const desc = serving.description ?? '';
  if (PURE_ML_DESCRIPTION_RE.test(desc)) {
    return true;
  }

  const metricUnit = normalizeUnit(serving.metricUnit);
  return ML_MEASUREMENT_UNITS.has(metricUnit) && LEADING_ML_DESCRIPTION_RE.test(desc);
}

/**
 * Returns the gram weight represented by 1 `number_of_units` of this serving,
 * or `null` if the serving cannot be converted from grams.
 */
export function getServingGramsPerUnit(serving: ServingUnitInput): number | null {
  if (isGramBasedServing(serving)) {
    return 1;
  }

  const metricUnit = normalizeUnit(serving.metricUnit);
  const metricAmount = serving.metricAmount;
  const hasExplicitBase =
    typeof serving.numberOfUnits === 'number' &&
    Number.isFinite(serving.numberOfUnits) &&
    serving.numberOfUnits > 0;
  const ozDescForBase = PURE_OZ_DESCRIPTION_RE.exec(serving.description ?? '');
  const inferredBase =
    !hasExplicitBase && ozDescForBase
      ? Number(ozDescForBase[1].replace(',', '.'))
      : 1;
  const baseUnits = hasExplicitBase
    ? serving.numberOfUnits!
    : Number.isFinite(inferredBase) && inferredBase > 0
      ? inferredBase
      : 1;

  if (
    GRAM_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return metricAmount / baseUnits;
  }

  if (
    OZ_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return (metricAmount * GRAMS_PER_OZ) / baseUnits;
  }

  const measurement = normalizeUnit(serving.measurementDescription);
  if (OZ_MEASUREMENT_UNITS.has(measurement)) {
    return GRAMS_PER_OZ;
  }

  const ozDescMatch = PURE_OZ_DESCRIPTION_RE.exec(serving.description ?? '');
  if (ozDescMatch) {
    const descOz = Number(ozDescMatch[1].replace(',', '.'));
    if (Number.isFinite(descOz) && descOz > 0) {
      const ozBase = hasExplicitBase ? baseUnits : descOz;
      return (descOz * GRAMS_PER_OZ) / ozBase;
    }
  }

  return null;
}

export function supportsGramConversion(serving: ServingUnitInput): boolean {
  return getServingGramsPerUnit(serving) !== null;
}

/**
 * Returns the total gram weight represented by this serving definition's
 * reported `calories` / `protein` / `carbs` / `fat` values (e.g. `100` for "100 g",
 * `240` for "1 cup" = 240 g, `60` for "2 slices" = 60 g).
 */
export function getServingTotalGrams(serving: ServingUnitInput): number | null {
  const metricUnit = normalizeUnit(serving.metricUnit);
  const metricAmount = serving.metricAmount;

  if (
    GRAM_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return metricAmount;
  }

  if (
    OZ_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return metricAmount * GRAMS_PER_OZ;
  }

  if (isGramBasedServing(serving)) {
    if (
      typeof serving.numberOfUnits === 'number' &&
      Number.isFinite(serving.numberOfUnits) &&
      serving.numberOfUnits > 0
    ) {
      return serving.numberOfUnits;
    }
    const descNum = /^\s*(\d+(?:[.,]\d+)?)\s*(?:g|gr|grams?)/i.exec(serving.description ?? '');
    if (descNum) {
      const parsed = Number(descNum[1].replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 100;
  }

  const perUnit = getServingGramsPerUnit(serving);
  if (perUnit !== null) {
    const baseUnits =
      typeof serving.numberOfUnits === 'number' &&
      Number.isFinite(serving.numberOfUnits) &&
      serving.numberOfUnits > 0
        ? serving.numberOfUnits
        : 1;
    return perUnit * baseUnits;
  }

  return null;
}

/**
 * Returns the total ml volume represented by a liquid serving definition, if known.
 */
export function getServingTotalMl(serving: ServingUnitInput): number | null {
  const metricUnit = normalizeUnit(serving.metricUnit);
  const metricAmount = serving.metricAmount;
  if (
    ML_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return metricAmount;
  }
  if (isMlBasedServing(serving)) {
    if (
      typeof serving.numberOfUnits === 'number' &&
      Number.isFinite(serving.numberOfUnits) &&
      serving.numberOfUnits > 0
    ) {
      return serving.numberOfUnits;
    }
    const descNum = /^\s*(\d+(?:[.,]\d+)?)\s*(?:ml|milliliters?|millilitres?)/i.exec(
      serving.description ?? ''
    );
    if (descNum) {
      const parsed = Number(descNum[1].replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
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

  const gramsPerUnit = getServingGramsPerUnit(serving);
  if (gramsPerUnit !== null && gramsPerUnit > 0) {
    return roundUnits(grams / gramsPerUnit);
  }

  throw new Error(
    `Cannot convert ${grams}g to units for non-gram serving "${serving.description}" without a valid metricAmount in grams or oz.`
  );
}

/**
 * Converts a desired volume in ml into `number_of_units` for ml-based / ml-metric servings.
 */
export function mlToUnits(ml: number, serving: ServingUnitInput): number {
  if (!Number.isFinite(ml) || ml <= 0) {
    throw new RangeError(`ml must be a positive finite number, received ${String(ml)}.`);
  }

  if (isMlBasedServing(serving)) {
    return roundUnits(ml);
  }

  const metricUnit = normalizeUnit(serving.metricUnit);
  const metricAmount = serving.metricAmount;
  const baseUnits =
    typeof serving.numberOfUnits === 'number' &&
    Number.isFinite(serving.numberOfUnits) &&
    serving.numberOfUnits > 0
      ? serving.numberOfUnits
      : 1;

  if (
    ML_MEASUREMENT_UNITS.has(metricUnit) &&
    typeof metricAmount === 'number' &&
    Number.isFinite(metricAmount) &&
    metricAmount > 0
  ) {
    return roundUnits(ml / (metricAmount / baseUnits));
  }

  throw new Error(
    `Cannot convert ${ml}ml to units for serving "${serving.description}" without a valid metricAmount in ml.`
  );
}

/**
 * Deterministically picks the safest default serving for weight-based logging:
 * 1. Exact "100 g" or "1 g" gram-based serving
 * 2. Any gram-based serving
 * 3. Any count serving with valid gram conversion (`supportsGramConversion`)
 * 4. Any ml-based serving (for liquids)
 * 5. First available serving (UI locks to count mode)
 */
export function selectDefaultServing(
  servings: readonly ServingOption[],
  preferMl = false
): ServingOption | null {
  if (!servings || servings.length === 0) return null;

  if (preferMl) {
    const exact100Ml = servings.find(
      s => isMlBasedServing(s) && (s.numberOfUnits === 100 || s.metricAmount === 100)
    );
    if (exact100Ml) return exact100Ml;

    const anyMl = servings.find(s => isMlBasedServing(s));
    if (anyMl) return anyMl;
  }

  const exact100g = servings.find(
    s =>
      isGramBasedServing(s) &&
      (s.numberOfUnits === 100 ||
        s.metricAmount === 100 ||
        /^\s*100\s*g\b/i.test(s.description))
  );
  if (exact100g) return exact100g;

  const exact1g = servings.find(
    s =>
      isGramBasedServing(s) &&
      (s.numberOfUnits === 1 || s.metricAmount === 1 || /^\s*1\s*g\b/i.test(s.description))
  );
  if (exact1g) return exact1g;

  const anyGram = servings.find(s => isGramBasedServing(s));
  if (anyGram) return anyGram;

  const convertibleCount = servings.find(s => supportsGramConversion(s));
  if (convertibleCount) return convertibleCount;

  const anyMl = servings.find(s => isMlBasedServing(s));
  if (anyMl) return anyMl;

  return servings[0];
}

/**
 * Computes kcal and macros per 100 g (or per 100 ml for ml-only liquids) for a serving.
 */
export function computeDensityPer100(serving: ServingOption): {
  kcalPer100: number | null;
  proteinPer100: number | null;
  carbsPer100: number | null;
  fatPer100: number | null;
} {
  const baseGrams = getServingTotalGrams(serving) ?? getServingTotalMl(serving);
  if (!baseGrams || baseGrams <= 0) {
    return { kcalPer100: null, proteinPer100: null, carbsPer100: null, fatPer100: null };
  }
  const factor = 100 / baseGrams;
  return {
    kcalPer100: Math.round(serving.calories * factor),
    proteinPer100: Math.round(serving.protein * factor * 10) / 10,
    carbsPer100: Math.round(serving.carbs * factor * 10) / 10,
    fatPer100: Math.round(serving.fat * factor * 10) / 10,
  };
}

/**
 * Computes live scaled macros for either gram/ml mode or count mode on a serving.
 */
export function computeMacrosForAmount(
  serving: ServingOption,
  amount: number,
  mode: 'grams' | 'count'
): MacroTotals {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { calories: 0, protein: 0, carbs: 0, fat: 0 };
  }

  let ratio = 0;
  if (mode === 'grams') {
    const baseGrams = getServingTotalGrams(serving) ?? getServingTotalMl(serving);
    if (baseGrams && baseGrams > 0) {
      ratio = amount / baseGrams;
    }
  } else {
    const baseUnits =
      typeof serving.numberOfUnits === 'number' &&
      Number.isFinite(serving.numberOfUnits) &&
      serving.numberOfUnits > 0
        ? serving.numberOfUnits
        : 1;
    ratio = amount / baseUnits;
  }

  return {
    calories: Math.round(serving.calories * ratio),
    protein: Math.round(serving.protein * ratio * 10) / 10,
    carbs: Math.round(serving.carbs * ratio * 10) / 10,
    fat: Math.round(serving.fat * ratio * 10) / 10,
  };
}
