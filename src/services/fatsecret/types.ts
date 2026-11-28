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

/** Frequency-first meal order for the composer & confirm sheet. */
export const COMPOSER_MEAL_ORDER: readonly MealType[] = [
  'Lunch',
  'Dinner',
  'Other',
  'Breakfast',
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
  /** Proxy-computed unit hints (optional when coming from raw fixtures). */
  isGramBased?: boolean;
  isMlBased?: boolean;
  gramsPerUnit?: number | null;
  supportsGrams?: boolean;
}

export interface FoodDetail {
  foodId: string;
  name: string;
  brandName?: string;
  foodType: 'Generic' | 'Brand' | string;
  servings: ServingOption[];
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

/**
 * Distinguishes an authoritative diary payload (including a genuinely 0-entry day)
 * from an unverified/failed day caused by network errors or silent-empty throttling.
 */
export type DiaryDayVerificationStatus = 'verified' | 'unverified';

/**
 * Per-date status within a multi-day nutrition window so callers and UI never conflate
 * a genuinely empty day (`verified_empty`) with an unverified/failed fetch (`unverified`).
 */
export type WindowDayStatus = 'verified_logged' | 'verified_empty' | 'unverified';

export interface DiaryDay {
  /** Local calendar date in YYYY-MM-DD format (Europe/Istanbul). */
  date: string;
  /** Days since 1970-01-01 in the user's local calendar day (Europe/Istanbul). */
  epochDay: number;
  entries: DiaryEntry[];
  meals: Record<MealType, DiaryEntry[]>;
  totals: MacroTotals;
  /**
   * Verification state separating a genuinely empty day (`verified` with 0 entries)
   * from an unverified/failed fetch (`unverified`). Authoritative FatSecret/proxy
   * responses set `'verified'`.
   */
  verificationStatus?: DiaryDayVerificationStatus;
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
  measurementDescription?: string | null;
  measurement_description?: string | null;
  metricAmount?: NumericLike | null;
  metric_serving_amount?: NumericLike | null;
  metricUnit?: string | null;
  metric_serving_unit?: string | null;
  numberOfUnits?: NumericLike | null;
  number_of_units?: NumericLike | null;
  calories?: NumericLike;
  kcal?: NumericLike;
  protein?: NumericLike;
  carbs?: NumericLike;
  carbohydrate?: NumericLike;
  fat?: NumericLike;
  macros?: {
    protein?: NumericLike;
    carbs?: NumericLike;
    fat?: NumericLike;
  };
  is_gram_based?: boolean;
  is_ml_based?: boolean;
  grams_per_unit?: number | null;
  supports_grams?: boolean;
}

export interface RawFoodDetailResponse {
  foodId?: string;
  food_id?: string;
  name?: string;
  food_name?: string;
  brandName?: string | null;
  brand_name?: string | null;
  brand?: string | null;
  foodType?: string;
  food_type?: string;
  servings?: RawServing[] | { serving?: RawServing | RawServing[] | null } | null;
  food?: {
    food_id?: string;
    food_name?: string;
    brand_name?: string | null;
    food_type?: string;
    servings?: RawServing[] | { serving?: RawServing | RawServing[] | null } | null;
  } | null;
}

export interface RawFoodSearchItem {
  foodId?: string;
  food_id?: string;
  name?: string;
  food_name?: string;
  brandName?: string | null;
  brand_name?: string | null;
  brand?: string | null;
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
 * Write-path contract for `POST /log` aligned with `nutrition-proxy/src/server.ts`.
 */
export interface LogFoodRequest {
  date: string;
  meal: MealType;
  foodId: string;
  servingId: string;
  /** Preferred weight-based logging (converted server-side via authoritative serving metadata). */
  grams?: number;
  /** Volume-based logging for ml-only servings. */
  ml?: number;
  /** Count-based logging for discrete non-gram servings without gram conversion. */
  numberOfUnits?: number;
  entryName?: string;
  /** Client-generated idempotency key (UUIDv4) sent via `Idempotency-Key` header. */
  idempotencyKey?: string;
}

export interface LogFoodResponse {
  entryId: string;
  foodId: string;
  servingId: string;
  numberOfUnits: number;
  meal: MealType;
  date: string;
  epochDay: number;
}

export interface DeleteFoodEntryResponse {
  deleted: boolean;
  entryId: string;
}

export type EditFoodEntryStrategy = 'food_entry.edit' | 'create_then_delete';

/**
 * Edit-path contract for updating an existing FatSecret diary entry's amount and/or meal.
 * Uses `food_entry.edit` natively (verified working on this FatSecret tier), with a safe
 * create-first -> verify -> delete fallback if an endpoint/tier lacks `food_entry.edit`.
 */
export interface EditFoodEntryRequest {
  entryId: string;
  date: string;
  meal: MealType;
  foodId: string;
  servingId: string;
  /** Preferred weight-based edit (converted via authoritative serving metadata). */
  grams?: number;
  /** Volume-based edit for ml-only servings. */
  ml?: number;
  /** Count-based edit for discrete non-gram servings without gram conversion. */
  numberOfUnits?: number;
  entryName?: string;
}

export interface EditFoodEntryResponse {
  entryId: string;
  /** Populated when `strategy === 'create_then_delete'` replaced the original ID. */
  previousEntryId?: string;
  foodId: string;
  servingId: string;
  numberOfUnits: number;
  meal: MealType;
  date: string;
  epochDay: number;
  strategy: EditFoodEntryStrategy;
}

/**
 * Per-row mutation state for diary entries so rows never vanish optimistically
 * while FatSecret disagrees.
 */
export type EntryRowMutationStatus = 'idle' | 'siliniyor' | 'silindi' | 'hata';

export interface EntryRowMutationState {
  status: EntryRowMutationStatus;
  errorMessage?: string;
}

/**
 * Persisted favorite food record pinned by the user (max 5).
 * Stored in AsyncStorage independently of diary entries so deleting a diary entry
 * never removes a pinned favorite.
 */
export interface FavoriteFoodRecord {
  key: string;
  foodId: string;
  servingId?: string;
  name: string;
  brandName?: string;
  lastAmountLabel: string;
  /** Meal the food was last logged to, so one-tap re-log keeps the stored meal. */
  lastMeal?: MealType;
  /** Numeric last amount expressed in `lastAmountUnit` (grams, ml, or count). */
  lastAmount?: number;
  /** Unit family of `lastAmount` so replay never mistakes units for grams. */
  lastAmountUnit?: 'g' | 'ml' | 'count';
  lastUnits?: number;
  lastServingDescription?: string;
  lastCalories?: number;
  lastProtein?: number;
  lastCarbs?: number;
  lastFat?: number;
  isCustom: boolean;
  customFoodId?: string;
  pinnedAt: number;
}

/**
 * Ranked recent/frequent food item derived exclusively from the cached 14-day window
 * + AsyncStorage favorites (zero network calls) for one-tap confirm-sheet re-logging.
 */
export interface RecentFrequentFood {
  key: string;
  foodId: string;
  servingId?: string;
  name: string;
  brandName?: string;
  /** Formatted last amount used, e.g. "150 g", "200 ml", "2 adet". */
  lastAmountLabel: string;
  /** Meal this food was last logged to (used by one-tap re-log). */
  lastMeal?: MealType;
  /** Chip display label, e.g. "Tavuk Göğsü · 150 g". */
  chipLabel: string;
  /** Composer prefill string, e.g. "150 g Tavuk Göğsü". */
  composerPrefillText: string;
  /** Total times logged within the cached 14-day window. */
  frequency: number;
  /** Most recent local calendar date (`YYYY-MM-DD`) this food was logged. */
  lastDate: string;
  /** Most recent local epoch day (for recency tie-breaking). */
  lastEpochDay: number;
  /** True when matched to a local CustomBrandedFood ("Özel Kayıt"). */
  isCustom: boolean;
  customFoodId?: string;
  /** Last logged numeric amount for instant one-tap confirm sheet hydration. */
  lastUnits?: number;
  /** Last logged amount expressed in `lastAmountUnit` (grams, ml, or count). */
  lastAmount?: number;
  /** Unit family of `lastAmount`; replaying `lastUnits` as grams is forbidden. */
  lastAmountUnit?: 'g' | 'ml' | 'count';
  /** Raw serving description from the most recent log entry. */
  lastServingDescription?: string;
  /** Last logged macro values for instant confirm-sheet preview without network calls. */
  lastCalories?: number;
  lastProtein?: number;
  lastCarbs?: number;
  lastFat?: number;
  /** True when pinned as a favorite (ranks first in recents with a star). */
  isFavorite?: boolean;
  /** Epoch ms timestamp when pinned as a favorite. */
  favoritePinnedAt?: number;
}

// --- Confirm-and-Log Domain Types ---

export type ExplicitCookingState = 'cooked' | 'raw' | 'dry' | null;

/**
 * Parsed quantity range (e.g. "150-200 g tavuk" -> min: 150, max: 200, midpoint: 175).
 * Confirm sheet fills midpoint and surfaces both bounds as quick-select chips.
 */
export interface ParsedQuantityRange {
  min: number;
  max: number;
  midpoint: number;
  kind: 'grams' | 'count';
}

export interface ParsedFoodClause {
  raw: string;
  foodName: string;
  /** Diacritic-folded lowercase food clause for preference lookup & dedupe. */
  normalizedClause: string;
  grams: number | null;
  count: number | null;
  unit: string | null;
  gramsPerUnit: number | null;
  isLiquid: boolean;
  category: 'branded' | 'generic';
  matchedBrand: string | null;
  explicitState: ExplicitCookingState;
  /** Populated when user entered a range such as "150-200 g tavuk" or "2-3 yumurta". */
  quantityRange?: ParsedQuantityRange | null;
  /** Populated when a malformed numeric token (e.g. "1,2,3") was rejected. */
  invalidQuantity?: string | null;
}

export type FoodQualifierKind = 'cooked' | 'raw' | 'dry' | 'brand' | 'sauce' | 'generic';

export interface FoodQualifier {
  kind: FoodQualifierKind;
  label: string;
}

export interface ResolvedFoodCandidate {
  foodId: string;
  name: string;
  brandName?: string;
  foodType: 'Generic' | 'Brand' | string;
  serving: ServingOption;
  servings: ServingOption[];
  kcalPer100g: number | null;
  proteinPer100g: number | null;
  carbsPer100g: number | null;
  fatPer100g: number | null;
  qualifier: FoodQualifier;
  supportsGrams: boolean;
  isMlBased: boolean;
}

export type ReviewReasonCode =
  | 'VERIFY_QUANTITY'
  | 'BRAND_MISMATCH'
  | 'COOKED_RAW_AMBIGUOUS'
  | 'DRY_COOKED_AMBIGUOUS'
  | 'CALORIE_SPREAD'
  | 'HIGH_QUANTITY'
  | 'NO_MATCH';

export type ConfirmItemStatus =
  | 'resolving'
  | 'auto_accepted'
  | 'needs_review'
  | 'unresolved'
  | 'user_confirmed'
  | 'skipped_duplicate'
  | 'writing'
  | 'written'
  | 'failed'
  | 'removed';

export interface DuplicateMatchInfo {
  existingEntryId: string;
  existingName: string;
  existingUnits: number;
  existingServingDescription: string;
  meal: MealType;
}

/**
 * Human-readable assumption explaining what one discrete serving unit resolved to
 * (e.g. "1 kase = 200 g" or "1 adet = 50 g").
 */
export interface ServingAssumptionInfo {
  unitLabel: string;
  gramsPerUnit: number;
  isLiquid: boolean;
  source: 'fatsecret_serving' | 'household_default' | 'explicit_parenthetical';
  /** Human-readable Turkish label displayed next to the gram input, e.g. "1 kase = 200 g". */
  displayLabel: string;
}

export type CandidateSelectionReason =
  | 'explicit_text'
  | 'history_preference'
  | 'user_selected'
  | 'top_search_match';

/**
 * Explanation surfaced in the confirm sheet when a food has both raw/dry and cooked
 * servings or candidates, stating clearly which one was chosen and why.
 */
export interface PreparationChoiceExplanation {
  chosenKind: 'cooked' | 'raw' | 'dry';
  chosenLabel: string;
  alternativeLabels: string[];
  reasonCode: CandidateSelectionReason;
  reasonLabel: string;
  /** Full Turkish summary line, e.g. "Pişmiş seçildi · metinde belirtildi". */
  summary: string;
}

export interface ConfirmItem {
  id: string;
  idempotencyKey: string;
  clause: ParsedFoodClause;
  status: ConfirmItemStatus;
  reviewReasonCode?: ReviewReasonCode;
  reviewReasonLabel?: string;
  /** Honest Turkish UI hint surfaced when a requested brand had no FatSecret match. */
  noBrandMatchHint?: string;
  /** Whether the cooked/raw or dry/cooked energy-density delta (>25%) triggered. */
  hasDensitySpreadOver25Pct: boolean;
  /** Editable amount in grams (or ml if liquid; or count if non-convertible count serving). */
  grams: number;
  /** Count value used when selected candidate does not support gram conversion. */
  count: number;
  inputMode: 'grams' | 'count';
  candidates: ResolvedFoodCandidate[];
  selectedCandidateIndex: number;
  /** Human-readable unit assumption (e.g. "1 kase = 200 g" or "1 adet = 50 g"). */
  servingAssumption?: ServingAssumptionInfo | null;
  /** Why the currently selected candidate was chosen (for raw/cooked transparency). */
  selectionReason?: CandidateSelectionReason;
  /** Surfaced when both raw/dry and cooked options exist for this food. */
  preparationChoice?: PreparationChoiceExplanation | null;
  /** When true (e.g. one-tap re-log from recents), confirm sheet focuses & selects the amount field. */
  autoFocusAmount?: boolean;
  /** Populated when status === 'written'. */
  writtenEntryId?: string;
  /** Populated when status === 'failed'. */
  errorReason?: string;
  /** True when the write timed out or had an ambiguous network error and needs diary reconciliation before retry. */
  writeAmbiguous?: boolean;
  /** Duplicate info detected during pre-write diary check. */
  duplicateMatch?: DuplicateMatchInfo;
  /** User explicitly flipped a duplicate back to "Yine de ekle". */
  allowDuplicate?: boolean;
  /** Optional custom entry name override (e.g. from yesterday's entry). */
  entryNameOverride?: string;
}

export interface FoodPreferenceRecord {
  normalizedClause: string;
  foodId: string;
  servingId: string;
  count: number;
  updatedAt: number;
}

export interface QueuedResolvedPayload {
  id: string;
  idempotencyKey: string;
  name: string;
  request: LogFoodRequest;
  /**
   * `number_of_units` this request will produce, computed once at enqueue time via
   * `computeItemExpectedUnits`. Duplicate detection must compare this against
   * FatSecret's `numberOfUnits` — never raw grams/ml.
   */
  expectedUnits?: number;
}

export type OfflineQueueRecord =
  | {
      id: string;
      kind: 'resolved_batch';
      date: string;
      meal: MealType;
      createdAt: number;
      items: QueuedResolvedPayload[];
    }
  | {
      id: string;
      kind: 'raw_draft';
      date: string;
      meal: MealType;
      createdAt: number;
      rawText: string;
    };

export interface PersistedWriteSessionItem {
  itemId: string;
  idempotencyKey: string;
  foodId: string;
  servingId: string;
  numberOfUnits: number;
  grams?: number;
  status: 'pending' | 'in_flight' | 'written' | 'failed' | 'ambiguous' | 'skipped_duplicate';
  entryId?: string;
}

export interface PersistedWriteSession {
  sessionKey: string;
  date: string;
  meal: MealType;
  createdAt: number;
  items: Record<string, PersistedWriteSessionItem>;
}
