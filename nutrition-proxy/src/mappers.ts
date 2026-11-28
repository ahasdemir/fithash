import type {
  DiaryEntry,
  DiaryResponse,
  DiaryTotals,
  FatSecretMeal,
  FoodDetailResponse,
  FoodServing,
  MealType,
  NumericLike,
  RawFatSecretDiaryEntry,
  RawFatSecretDiaryResponse,
  RawFatSecretFoodEntryCreateResponse,
  RawFatSecretFoodEntryDeleteResponse,
  RawFatSecretFoodResponse,
  RawFatSecretSearchFood,
  RawFatSecretSearchResponse,
  RawFatSecretServing,
  SearchFoodItem,
  SearchResponse,
} from './types.js';
import { getGramsPerUnit, isGramBasedServing, isMlBasedServing } from './units.js';

export class SilentEmptyDiaryError extends Error {
  constructor(message = 'FatSecret diary response omitted food_entries (possible throttle).') {
    super(message);
    this.name = 'SilentEmptyDiaryError';
  }
}

function toArray<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function toFiniteNumber(value: NumericLike | null | undefined, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(',', '.');
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function toOptionalNumber(value: NumericLike | null | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = toFiniteNumber(value, Number.NaN);
  return Number.isFinite(parsed) ? parsed : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function cleanOneLine(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

export function normalizeMealDisplay(meal?: string | null): MealType {
  const normalized = (meal ?? '').trim().toLowerCase();
  if (normalized === 'breakfast') return 'Breakfast';
  if (normalized === 'lunch') return 'Lunch';
  if (normalized === 'dinner') return 'Dinner';
  return 'Other';
}

export function parseStrictMeal(meal: unknown): { display: MealType; upstream: FatSecretMeal } {
  if (typeof meal !== 'string') {
    throw new RangeError('meal must be a string (Breakfast, Lunch, Dinner, or Other).');
  }
  const normalized = meal.trim().toLowerCase();
  if (normalized === 'breakfast') return { display: 'Breakfast', upstream: 'breakfast' };
  if (normalized === 'lunch') return { display: 'Lunch', upstream: 'lunch' };
  if (normalized === 'dinner') return { display: 'Dinner', upstream: 'dinner' };
  if (normalized === 'other') return { display: 'Other', upstream: 'other' };
  throw new RangeError(
    `Invalid meal "${meal}". Allowed values: Breakfast, Lunch, Dinner, Other.`
  );
}

export function mapDiaryEntry(raw: RawFatSecretDiaryEntry, fallbackEpochDay: number): DiaryEntry {
  const servingId =
    raw.serving_id !== undefined && raw.serving_id !== null && String(raw.serving_id).trim() !== ''
      ? String(raw.serving_id).trim()
      : null;

  return {
    food_entry_id: String(raw.food_entry_id ?? '').trim(),
    food_id: String(raw.food_id ?? '').trim(),
    serving_id: servingId,
    name: cleanOneLine(raw.food_entry_name) || 'Unknown food',
    meal: normalizeMealDisplay(raw.meal),
    food_entry_description: cleanOneLine(raw.food_entry_description),
    number_of_units: toFiniteNumber(raw.number_of_units, 1),
    calories: toFiniteNumber(raw.calories, 0),
    protein: toFiniteNumber(raw.protein, 0),
    carbs: toFiniteNumber(raw.carbohydrate, 0),
    fat: toFiniteNumber(raw.fat, 0),
    fiber: toOptionalNumber(raw.fiber) ?? undefined,
    sodium: toOptionalNumber(raw.sodium) ?? undefined,
    date_int: toOptionalNumber(raw.date_int) ?? fallbackEpochDay,
  };
}

export function computeDiaryTotals(entries: readonly DiaryEntry[]): DiaryTotals {
  let kcal = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;
  let fiber = 0;
  let sodium = 0;

  for (const entry of entries) {
    kcal += entry.calories;
    protein += entry.protein;
    carbs += entry.carbs;
    fat += entry.fat;
    fiber += entry.fiber ?? 0;
    sodium += entry.sodium ?? 0;
  }

  return {
    kcal: round1(kcal),
    protein: round1(protein),
    carbs: round1(carbs),
    fat: round1(fat),
    fiber: round1(fiber),
    sodium: round1(sodium),
  };
}

export function mapDiaryResponse(
  raw: RawFatSecretDiaryResponse,
  date: string,
  epochDay: number
): DiaryResponse {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !Object.prototype.hasOwnProperty.call(raw, 'food_entries') ||
    raw.food_entries === undefined
  ) {
    throw new SilentEmptyDiaryError();
  }

  const rawEntries = toArray(raw.food_entries?.food_entry);
  const entries = rawEntries
    .map((item) => mapDiaryEntry(item, epochDay))
    .filter((entry) => entry.food_entry_id.length > 0);

  return {
    date,
    epochDay,
    entries,
    totals: computeDiaryTotals(entries),
  };
}

export function mapSearchItem(raw: RawFatSecretSearchFood): SearchFoodItem {
  const brand = cleanOneLine(raw.brand_name) || null;
  const item: SearchFoodItem = {
    food_id: String(raw.food_id ?? '').trim(),
    name: cleanOneLine(raw.food_name) || 'Unknown food',
    brand,
    food_type: cleanOneLine(raw.food_type) || 'Generic',
    description: cleanOneLine(raw.food_description),
  };
  const url = cleanOneLine(raw.food_url);
  if (url) {
    item.url = url;
  }
  return item;
}

export function mapSearchResponse(
  raw: RawFatSecretSearchResponse,
  query: string,
  limit: number
): SearchResponse {
  const rawItems = toArray(raw.foods?.food);
  const results = rawItems
    .map(mapSearchItem)
    .filter((item) => item.food_id.length > 0)
    .slice(0, limit);

  return {
    query,
    limit,
    results,
  };
}

export function mapFoodServing(raw: RawFatSecretServing): FoodServing {
  const measurement = cleanOneLine(raw.measurement_description) || null;
  const metricUnit = cleanOneLine(raw.metric_serving_unit) || null;

  const base: FoodServing = {
    serving_id: String(raw.serving_id ?? '').trim(),
    description: cleanOneLine(raw.serving_description),
    measurement_description: measurement,
    number_of_units: toOptionalNumber(raw.number_of_units),
    metric_serving_amount: toOptionalNumber(raw.metric_serving_amount),
    metric_serving_unit: metricUnit,
    kcal: toFiniteNumber(raw.calories, 0),
    macros: {
      protein: toFiniteNumber(raw.protein, 0),
      carbs: toFiniteNumber(raw.carbohydrate, 0),
      fat: toFiniteNumber(raw.fat, 0),
    },
  };

  const gramsPerUnit = getGramsPerUnit(base);
  base.is_gram_based = isGramBasedServing(base);
  base.is_ml_based = isMlBasedServing(base);
  base.grams_per_unit = gramsPerUnit !== null ? Math.round(gramsPerUnit * 1000) / 1000 : null;
  base.supports_grams = gramsPerUnit !== null;

  return base;
}

export function mapFoodDetailResponse(raw: RawFatSecretFoodResponse): FoodDetailResponse {
  const food = raw.food;
  if (!food || food.food_id === undefined || food.food_id === null) {
    throw new Error('FatSecret returned an empty or malformed food payload.');
  }

  const rawServings = toArray(food.servings?.serving);
  const servings = rawServings
    .map(mapFoodServing)
    .filter((serving) => serving.serving_id.length > 0);

  return {
    food_id: String(food.food_id).trim(),
    name: cleanOneLine(food.food_name) || 'Unknown food',
    brand: cleanOneLine(food.brand_name) || null,
    food_type: cleanOneLine(food.food_type) || 'Generic',
    servings,
  };
}

/**
 * Extracts `food_entry_id` from FatSecret's `food_entry.create` JSON payload,
 * handling both `{ food_entry_id: { value: "123" } }` and `{ food_entry_id: "123" }`.
 */
export function mapFoodEntryCreateResponse(raw: RawFatSecretFoodEntryCreateResponse): string {
  const field = raw.food_entry_id;
  if (typeof field === 'string' || typeof field === 'number') {
    const id = String(field).trim();
    if (id) return id;
  } else if (field && typeof field === 'object' && 'value' in field) {
    const id = String(field.value ?? '').trim();
    if (id) return id;
  }

  throw new Error('FatSecret food_entry.create response did not include food_entry_id.');
}

/**
 * Validates FatSecret's `food_entry.delete` JSON payload (`{ success: { value: "1" } }` or `{ success: "1" }`).
 */
export function mapFoodEntryDeleteResponse(raw: RawFatSecretFoodEntryDeleteResponse): boolean {
  const field = raw.success;
  let value: string | null = null;
  if (typeof field === 'string' || typeof field === 'number') {
    value = String(field).trim();
  } else if (field && typeof field === 'object' && 'value' in field) {
    value = String(field.value ?? '').trim();
  }

  if (value === '1' || value === 'true') {
    return true;
  }

  throw new Error('FatSecret food_entry.delete response did not confirm deletion.');
}
