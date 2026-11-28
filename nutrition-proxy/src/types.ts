export type MealType = 'Breakfast' | 'Lunch' | 'Dinner' | 'Other';

export type FatSecretMeal = 'breakfast' | 'lunch' | 'dinner' | 'other';

export type NumericLike = number | string;

export interface ProxyConfig {
  port: number;
  host: string;
  apiUrl: string;
  timeZone: string;
  timeoutMs: number;
  apiKey?: string;
  corsAllowedOrigin?: string;
  idempotencyStorePath?: string;
  credentials: FatSecretCredentials;
}

export interface FatSecretCredentials {
  consumerKey: string;
  consumerSecret: string;
  token: string;
  tokenSecret: string;
}

export interface DiaryTotals {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Sum of fibre in grams; 0 when FatSecret omits the field for every entry. */
  fiber: number;
  /** Sum of sodium in milligrams; 0 when FatSecret omits the field. */
  sodium: number;
}

export interface DiaryEntry {
  food_entry_id: string;
  food_id: string;
  serving_id: string | null;
  name: string;
  meal: MealType;
  food_entry_description: string;
  number_of_units: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Fibre in grams, when the upstream entry reports it. */
  fiber?: number;
  /** Sodium in milligrams, when the upstream entry reports it. */
  sodium?: number;
  date_int: number;
}

export interface DiaryResponse {
  date: string;
  epochDay: number;
  entries: DiaryEntry[];
  totals: DiaryTotals;
}

export interface SearchFoodItem {
  food_id: string;
  name: string;
  brand: string | null;
  food_type: string;
  description: string;
  url?: string;
}

export interface SearchResponse {
  query: string;
  limit: number;
  results: SearchFoodItem[];
}

export interface ServingMacros {
  protein: number;
  carbs: number;
  fat: number;
}

export interface FoodServing {
  serving_id: string;
  description: string;
  measurement_description: string | null;
  number_of_units: number | null;
  metric_serving_amount: number | null;
  metric_serving_unit: string | null;
  kcal: number;
  macros: ServingMacros;
  /** Authoritative proxy-computed unit conversion hints. */
  is_gram_based?: boolean;
  is_ml_based?: boolean;
  grams_per_unit?: number | null;
  supports_grams?: boolean;
}

export interface FoodDetailResponse {
  food_id: string;
  name: string;
  brand: string | null;
  food_type: string;
  servings: FoodServing[];
}

export interface LogFoodResponse {
  food_entry_id: string;
  food_id: string;
  serving_id: string;
  number_of_units: number;
  meal: MealType;
  date: string;
  epochDay: number;
}

export interface DeleteFoodEntryResponse {
  deleted: true;
  food_entry_id: string;
}

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    upstreamCode?: number;
  };
}

// --- Raw FatSecret Wire Shapes ---

export interface FatSecretErrorPayload {
  error?: {
    code?: NumericLike;
    message?: string;
  };
}

export interface RawFatSecretDiaryEntry {
  food_entry_id?: string | number;
  food_id?: string | number;
  serving_id?: string | number;
  food_entry_name?: string;
  food_entry_description?: string;
  meal?: string;
  number_of_units?: NumericLike;
  calories?: NumericLike;
  protein?: NumericLike;
  carbohydrate?: NumericLike;
  fat?: NumericLike;
  fiber?: NumericLike;
  sodium?: NumericLike;
  date_int?: NumericLike;
}

export interface RawFatSecretDiaryResponse extends FatSecretErrorPayload {
  food_entries?: {
    food_entry?: RawFatSecretDiaryEntry | RawFatSecretDiaryEntry[] | null;
  } | null;
}

export interface RawFatSecretSearchFood {
  food_id?: string | number;
  food_name?: string;
  brand_name?: string;
  food_type?: string;
  food_description?: string;
  food_url?: string;
}

export interface RawFatSecretSearchResponse extends FatSecretErrorPayload {
  foods?: {
    food?: RawFatSecretSearchFood | RawFatSecretSearchFood[] | null;
    max_results?: NumericLike;
    page_number?: NumericLike;
    total_results?: NumericLike;
  } | null;
}

export interface RawFatSecretServing {
  serving_id?: string | number;
  serving_description?: string;
  measurement_description?: string;
  number_of_units?: NumericLike;
  metric_serving_amount?: NumericLike;
  metric_serving_unit?: string;
  calories?: NumericLike;
  protein?: NumericLike;
  carbohydrate?: NumericLike;
  fat?: NumericLike;
}

export interface RawFatSecretFoodResponse extends FatSecretErrorPayload {
  food?: {
    food_id?: string | number;
    food_name?: string;
    brand_name?: string;
    food_type?: string;
    servings?: {
      serving?: RawFatSecretServing | RawFatSecretServing[] | null;
    } | null;
  } | null;
}

export interface RawFatSecretFoodEntryCreateResponse extends FatSecretErrorPayload {
  food_entry_id?:
    | string
    | number
    | {
        value?: string | number;
      }
    | null;
}

export interface RawFatSecretFoodEntryDeleteResponse extends FatSecretErrorPayload {
  success?:
    | string
    | number
    | {
        value?: string | number;
      }
    | null;
}
