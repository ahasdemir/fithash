/**
 * Domain types for FitHash's FatSecret-backed Nutrition module.
 */

export type MealType = 'Breakfast' | 'Lunch' | 'Dinner' | 'Other';

export const MEAL_ORDER: readonly MealType[] = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Other',
] as const;

export interface MacroTotals {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

/**
 * A single serving definition for a FatSecret food item.
 * Used for both display and `gramToUnits` conversion.
 */
export interface ServingOption {
  servingId: string;
  description: string;
  /** FatSecret `measurement_description`, e.g. "g", "cup", "piece", "oz", "large". */
  measurementDescription?: string;
  /** FatSecret `metric_serving_amount`, e.g. 100 or 240. */
  metricAmount?: number;
  /** FatSecret `metric_serving_unit`, e.g. "g", "ml", "oz". */
  metricUnit?: string;
  /** Base `number_of_units` for this serving definition (e.g. 100 for "100 g", 1 for "1 cup"). */
  numberOfUnits?: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

export interface DiaryEntry {
  entryId: string;
  foodId: string;
  servingId?: string;
  name: string;
  brandName?: string;
  meal: MealType;
  servingDescription: string;
  numberOfUnits: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Optional dietary fibre in grams when provided by FatSecret/proxy. */
  fiber?: number;
  /** Optional sodium in milligrams when provided by FatSecret/proxy. */
  sodium?: number;
  /** FatSecret local epoch day (days since 1970-01-01 in Europe/Istanbul). */
  dateInt?: number;
}

export interface DiaryDay {
  /** Local calendar date in YYYY-MM-DD format (Europe/Istanbul). */
  date: string;
  /** Days since 1970-01-01 in the user's local calendar day (Europe/Istanbul). */
  epochDay: number;
  entries: DiaryEntry[];
  meals: Record<MealType, DiaryEntry[]>;
  totals: MacroTotals;
}

export interface FoodSearchResult {
  foodId: string;
  name: string;
  brandName?: string;
  foodType: 'Generic' | 'Brand' | string;
  /** Human-readable summary line from FatSecret (e.g. "Per 100g - Calories: 165kcal | ..."). */
  description: string;
  servingDescription?: string;
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  servings?: ServingOption[];
  url?: string;
}

// --- Raw / Proxy Wire Shapes (accepted by mappers) ---

export type NumericLike = number | string;

export interface RawDiaryEntry {
  entryId?: string;
  food_entry_id?: string;
  foodId?: string;
  food_id?: string;
  servingId?: string;
  serving_id?: string;
  name?: string;
  food_entry_name?: string;
  brandName?: string;
  brand_name?: string;
  meal?: string;
  servingDescription?: string;
  food_entry_description?: string;
  numberOfUnits?: NumericLike;
  number_of_units?: NumericLike;
  calories?: NumericLike;
  protein?: NumericLike;
  carbs?: NumericLike;
  carbohydrate?: NumericLike;
  fat?: NumericLike;
  fiber?: NumericLike;
  fibre?: NumericLike;
  sodium?: NumericLike;
  dateInt?: NumericLike;
  date_int?: NumericLike;
}

export interface RawDiaryResponse {
  date?: string;
  epochDay?: number;
  entries?: RawDiaryEntry[];
  food_entries?: {
    food_entry?: RawDiaryEntry | RawDiaryEntry[] | null;
  } | null;
}

export interface RawServing {
  servingId?: string;
  serving_id?: string;
  description?: string;
  serving_description?: string;
  measurementDescription?: string;
  measurement_description?: string;
  metricAmount?: NumericLike;
  metric_serving_amount?: NumericLike;
  metricUnit?: string;
  metric_serving_unit?: string;
  numberOfUnits?: NumericLike;
  number_of_units?: NumericLike;
  calories?: NumericLike;
  protein?: NumericLike;
  carbs?: NumericLike;
  carbohydrate?: NumericLike;
  fat?: NumericLike;
}

export interface RawFoodSearchItem {
  foodId?: string;
  food_id?: string;
  name?: string;
  food_name?: string;
  brandName?: string;
  brand_name?: string;
  foodType?: string;
  food_type?: string;
  description?: string;
  food_description?: string;
  servingDescription?: string;
  calories?: NumericLike;
  protein?: NumericLike;
  carbs?: NumericLike;
  carbohydrate?: NumericLike;
  fat?: NumericLike;
  url?: string;
  food_url?: string;
  servings?: RawServing[] | { serving?: RawServing | RawServing[] | null } | null;
}

export interface RawFoodSearchResponse {
  query?: string;
  results?: RawFoodSearchItem[];
  foods?:
    | RawFoodSearchItem[]
    | {
        food?: RawFoodSearchItem | RawFoodSearchItem[] | null;
      }
    | null;
  foods_search?: {
    results?: {
      food?: RawFoodSearchItem | RawFoodSearchItem[] | null;
    } | null;
  } | null;
}

/**
 * Planned write-path contract for `POST /log` (documented in docs/fatsecret-proxy.md).
 * Not called during the read-only phase.
 */
export interface LogFoodRequest {
  date: string;
  meal: MealType;
  foodId: string;
  servingId: string;
  numberOfUnits: number;
  entryName?: string;
}

export interface LogFoodResponse {
  entryId: string;
  date: string;
  epochDay: number;
}
