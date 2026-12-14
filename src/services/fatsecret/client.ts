/**
 * FatSecret client for FitHash.
 *
 * - Default path: talks directly to FatSecret's Platform API from the device,
 *   signing OAuth 1.0a HMAC-SHA1 on-device using credentials stored in
 *   `expo-secure-store` (`src/services/fatsecret/credentials.ts`).
 * - Advanced opt-in path: retains support for the legacy proxy transport behind
 *   the "Gelişmiş - proxy kullan" toggle (or explicit `baseUrl` config).
 * - Rejects HTTP 200 silent-empty diary payloads (missing `food_entries` key)
 *   as retryable throttle signals and applies bounded exponential backoff on
 *   idempotent read operations.
 */

import {
  DEFAULT_TURKISH_FOOD_ALIASES,
  FATSECRET_DEFAULT_TIMEOUT_MS,
  FATSECRET_TIMEZONE,
  FATSECRET_WRITE_TIMEOUT_MS,
} from '../../constants/fatsecret';
import {
  NutritionConnection,
  buildProxyHeaders,
  loadUseProxyMode,
  resolveNutritionConnection,
} from '../settings/nutritionConnection';
import {
  FatSecretCredentials,
  loadFatSecretCredentials,
} from './credentials';
import { pick } from '../../i18n/core';
import { dateToEpochDay, formatLocalDate, getTodayDateString } from './date';
import {
  FATSECRET_API_URL,
  FATSECRET_AUTH_INVALID_MESSAGE,
  getFatSecretAuthInvalidMessage,
  FatSecretOAuthError,
  signedPost,
} from './oauth1';
import {
  DeleteFoodEntryResponse,
  DiaryDay,
  EditFoodEntryRequest,
  EditFoodEntryResponse,
  DiaryEntry,
  FoodDetail,
  FoodSearchResult,
  LogFoodRequest,
  LogFoodResponse,
  MacroTotals,
  MEAL_ORDER,
  MealType,
  NumericLike,
  RawDiaryEntry,
  RawDiaryResponse,
  RawFoodDetailResponse,
  RawFoodSearchItem,
  RawFoodSearchResponse,
  RawServing,
  ServingOption,
} from './types';
import {
  gramToUnits,
  isGramBasedServing,
  mlToUnits,
  roundUnits,
} from './units';

export { buildProxyHeaders };

/** Bounded exponential backoff schedule (3 retry attempts: 800ms -> 1600ms -> 3200ms). */
export const DEFAULT_RETRY_BACKOFF_MS = [800, 1600, 3200] as const;

export const SILENT_EMPTY_THROTTLE_CODE = 'SILENT_EMPTY_THROTTLE';

export type FatSecretErrorCode =
  | 'CONFIG_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE';

export class FatSecretClientError extends Error {
  public readonly code: FatSecretErrorCode;
  public readonly status?: number;
  public readonly serverCode?: string;
  public readonly upstreamCode?: number;
  public readonly isRetryable: boolean;

  constructor(
    code: FatSecretErrorCode,
    message: string,
    status?: number,
    serverCode?: string,
    upstreamCode?: number
  ) {
    super(message);
    this.name = 'FatSecretClientError';
    this.code = code;
    this.status = status;
    this.serverCode = serverCode;
    this.upstreamCode = upstreamCode;
    this.isRetryable =
      code === 'NETWORK_ERROR' ||
      code === 'TIMEOUT' ||
      serverCode === SILENT_EMPTY_THROTTLE_CODE ||
      (code === 'HTTP_ERROR' &&
        status !== undefined &&
        (status === 429 || status >= 500));
  }
}

export interface FatSecretClientConfig {
  /** Optional explicit OAuth 1.0a credentials to force direct on-device mode. */
  credentials?: FatSecretCredentials;
  /** Optional dynamic credential loader (defaults to `loadFatSecretCredentials`). */
  loadCredentials?: () => Promise<FatSecretCredentials | null>;
  /** Optional proxy opt-in flag loader (defaults to `loadUseProxyMode`). */
  loadUseProxy?: () => Promise<boolean>;
  /** Optional override for the FatSecret REST API URL. */
  apiUrl?: string;
  /** Optional explicit proxy base URL (forces proxy transport). */
  baseUrl?: string;
  /** Optional Bearer API key for the proxy (`Authorization: Bearer <apiKey>`). */
  apiKey?: string;
  /**
   * Optional dynamic proxy connection resolver evaluated on every request when
   * `baseUrl` is not explicitly fixed. Defaults to `resolveNutritionConnection`.
   */
  resolveConnection?: () => Promise<Pick<NutritionConnection, 'proxyUrl' | 'apiKey'> | null>;
  /** Turkish-to-English alias map merged on top of default aliases (unless `useDefaultAliases` is false). */
  aliases?: Record<string, string>;
  /** Set to false to use ONLY the caller-provided `aliases` map. Defaults to true. */
  useDefaultAliases?: boolean;
  /** Optional fetch implementation for testing or custom wrappers. */
  fetchFn?: typeof fetch;
  /** Retry backoff schedule (ms) for retryable read failures. Defaults to `[800, 1600, 3200]`. */
  retryDelaysMs?: readonly number[];
  /** Optional injectable sleep function for deterministic retry tests. */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
  writeTimeoutMs?: number;
  timeZone?: string;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface SearchFoodsOptions extends RequestOptions {
  /** Optional per-call alias map merged over client aliases. */
  aliases?: Record<string, string>;
  maxResults?: number;
  /** Skip alias translation when the caller already normalized/resolved the query. */
  skipAlias?: boolean;
}

export interface FatSecretClient {
  readonly baseUrl: string;
  getDiary(date?: Date | string, options?: RequestOptions): Promise<DiaryDay>;
  searchFoods(query: string, options?: SearchFoodsOptions): Promise<FoodSearchResult[]>;
  getFood(foodId: string, options?: RequestOptions): Promise<FoodDetail>;
  logFood(request: LogFoodRequest, options?: RequestOptions): Promise<LogFoodResponse>;
  deleteFoodEntry(entryId: string, options?: RequestOptions): Promise<DeleteFoodEntryResponse>;
  editFoodEntry?(request: EditFoodEntryRequest, options?: RequestOptions): Promise<EditFoodEntryResponse>;
  resolveQuery(query: string, overrideAliases?: Record<string, string>): string;
}

// --- Pure normalization & parsing helpers ---

const TURKISH_FOLD_MAP: Record<string, string> = {
  ç: 'c',
  ğ: 'g',
  ı: 'i',
  i: 'i',
  ö: 'o',
  ş: 's',
  ü: 'u',
};

export function normalizeTurkish(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
}

export function foldTurkishDiacritics(value: string): string {
  return normalizeTurkish(value)
    .replace(/[\u0307]/g, '') // Strip combining dot above produced by İ -> i + \u0307
    .replace(/[çğıiöşü]/g, ch => TURKISH_FOLD_MAP[ch] ?? ch);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolves Turkish food search queries into English equivalents using the
 * supplied alias map.
 */
export function resolveSearchQuery(
  query: string,
  aliases?: Record<string, string>
): string {
  const trimmed = query.trim().replace(/\s+/g, ' ');
  if (!trimmed || !aliases) {
    return trimmed;
  }

  const normalizedQuery = normalizeTurkish(trimmed);
  const foldedQuery = foldTurkishDiacritics(trimmed);

  const exactMap = new Map<string, string>();
  const foldedMap = new Map<string, string>();
  const phraseEntries: Array<{ foldedKey: string; target: string }> = [];

  for (const [rawKey, rawTarget] of Object.entries(aliases)) {
    const key = normalizeTurkish(rawKey);
    const target = rawTarget.trim();
    if (!key || !target) continue;

    exactMap.set(key, target);
    const foldedKey = foldTurkishDiacritics(key);
    if (!foldedMap.has(foldedKey)) {
      foldedMap.set(foldedKey, target);
      phraseEntries.push({ foldedKey, target });
    }
  }

  const exactHit = exactMap.get(normalizedQuery);
  if (exactHit) return exactHit;

  const foldedHit = foldedMap.get(foldedQuery);
  if (foldedHit) return foldedHit;

  phraseEntries.sort((a, b) => b.foldedKey.length - a.foldedKey.length);
  const placeholders: string[] = [];
  let working = foldedQuery;
  let changed = false;

  for (const { foldedKey, target } of phraseEntries) {
    const boundaryRe = new RegExp(
      `(^|[^a-z0-9])${escapeRegExp(foldedKey)}(?=$|[^a-z0-9])`,
      'g'
    );
    const next = working.replace(boundaryRe, (_match, prefix: string) => {
      const idx = placeholders.length;
      placeholders.push(target);
      return `${prefix}\uE000${idx}\uE001`;
    });
    if (next !== working) {
      working = next;
      changed = true;
    }
  }

  if (!changed) {
    return trimmed;
  }

  const restored = working.replace(/\uE000(\d+)\uE001/g, (_m, idxStr: string) => {
    return placeholders[Number(idxStr)] ?? '';
  });

  return restored.trim().replace(/\s+/g, ' ');
}

function toArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function toFiniteNumber(value: NumericLike | undefined | null, fallback = 0): number {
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

function toOptionalNumber(value: NumericLike | undefined | null): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = toFiniteNumber(value, Number.NaN);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function roundMacro(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatUnitsForFatSecret(units: number): string {
  const rounded = roundUnits(units);
  return rounded.toFixed(3).replace(/\.?0+$/, '');
}

export function normalizeMealType(meal?: string): MealType {
  const normalized = (meal ?? '').trim().toLowerCase();
  if (normalized === 'breakfast' || normalized === 'kahvaltı' || normalized === 'kahvalti') {
    return 'Breakfast';
  }
  if (normalized === 'lunch' || normalized === 'öğle' || normalized === 'ogle') {
    return 'Lunch';
  }
  if (normalized === 'dinner' || normalized === 'akşam' || normalized === 'aksam') {
    return 'Dinner';
  }
  return 'Other';
}

export interface ParsedFoodDescription {
  servingDescription?: string;
  calories?: number;
  fat?: number;
  carbs?: number;
  protein?: number;
}

/**
 * Parses FatSecret's standard `food_description` summary string, e.g.:
 * `"Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g"`.
 */
export function parseFoodDescription(description: string): ParsedFoodDescription {
  if (!description) return {};

  const servingMatch = /^\s*Per\s+(.+?)\s*-\s*/i.exec(description);
  const caloriesMatch = /Calories:\s*([0-9]+(?:[.,][0-9]+)?)\s*kcal/i.exec(description);
  const fatMatch = /Fat:\s*([0-9]+(?:[.,][0-9]+)?)\s*g/i.exec(description);
  const carbsMatch = /Carbs:\s*([0-9]+(?:[.,][0-9]+)?)\s*g/i.exec(description);
  const proteinMatch = /Protein:\s*([0-9]+(?:[.,][0-9]+)?)\s*g/i.exec(description);

  return {
    servingDescription: servingMatch?.[1]?.trim(),
    calories: caloriesMatch ? toOptionalNumber(caloriesMatch[1]) : undefined,
    fat: fatMatch ? toOptionalNumber(fatMatch[1]) : undefined,
    carbs: carbsMatch ? toOptionalNumber(carbsMatch[1]) : undefined,
    protein: proteinMatch ? toOptionalNumber(proteinMatch[1]) : undefined,
  };
}

export function mapServing(raw: RawServing): ServingOption {
  const measurementDescription =
    (raw.measurementDescription ?? raw.measurement_description) || undefined;
  const metricUnit = (raw.metricUnit ?? raw.metric_serving_unit) || undefined;

  return {
    servingId: String(raw.servingId ?? raw.serving_id ?? ''),
    description: String(raw.description ?? raw.serving_description ?? '').trim(),
    measurementDescription,
    metricAmount: toOptionalNumber(raw.metricAmount ?? raw.metric_serving_amount),
    metricUnit,
    numberOfUnits: toOptionalNumber(raw.numberOfUnits ?? raw.number_of_units),
    calories: toFiniteNumber(raw.calories ?? raw.kcal),
    protein: toFiniteNumber(raw.protein ?? raw.macros?.protein),
    carbs: toFiniteNumber(raw.carbs ?? raw.carbohydrate ?? raw.macros?.carbs),
    fat: toFiniteNumber(raw.fat ?? raw.macros?.fat),
    ...(raw.is_gram_based !== undefined ? { isGramBased: raw.is_gram_based } : {}),
    ...(raw.is_ml_based !== undefined ? { isMlBased: raw.is_ml_based } : {}),
    ...(raw.grams_per_unit !== undefined ? { gramsPerUnit: raw.grams_per_unit } : {}),
    ...(raw.supports_grams !== undefined ? { supportsGrams: raw.supports_grams } : {}),
  };
}

export function mapFoodDetailResponse(raw: RawFoodDetailResponse): FoodDetail {
  const source = raw.food ?? raw;
  const rawServings = Array.isArray(source.servings)
    ? source.servings
    : toArray(source.servings?.serving);
  const servings = rawServings
    .map(mapServing)
    .filter(serving => serving.servingId.length > 0);

  const brandRaw =
    ('brandName' in source ? source.brandName : undefined) ??
    source.brand_name ??
    ('brand' in source ? source.brand : undefined);

  return {
    foodId: String(('foodId' in source ? source.foodId : undefined) ?? source.food_id ?? '').trim(),
    name:
      String(('name' in source ? source.name : undefined) ?? source.food_name ?? '').trim() ||
      'Unknown food',
    brandName: typeof brandRaw === 'string' && brandRaw.trim() ? brandRaw.trim() : undefined,
    foodType: String(
      ('foodType' in source ? source.foodType : undefined) ?? source.food_type ?? 'Generic'
    ),
    servings,
  };
}

export function mapDiaryEntry(raw: RawDiaryEntry): DiaryEntry {
  const entryId = String(raw.entryId ?? raw.food_entry_id ?? '');
  const foodId = String(raw.foodId ?? raw.food_id ?? '');
  const servingId = raw.servingId ?? raw.serving_id;
  const name = String(raw.name ?? raw.food_entry_name ?? '').trim();
  const brandName = (raw.brandName ?? raw.brand_name)?.trim() || undefined;
  const servingDescription = String(
    raw.servingDescription ?? raw.food_entry_description ?? ''
  ).trim();
  const fiber = toOptionalNumber(raw.fiber ?? raw.fibre);
  const sodium = toOptionalNumber(raw.sodium);

  return {
    entryId,
    foodId,
    servingId: servingId !== undefined && servingId !== null ? String(servingId) : undefined,
    name: name || 'Unknown food',
    brandName,
    meal: normalizeMealType(raw.meal),
    servingDescription,
    numberOfUnits: toFiniteNumber(raw.numberOfUnits ?? raw.number_of_units, 1),
    calories: toFiniteNumber(raw.calories),
    protein: toFiniteNumber(raw.protein),
    carbs: toFiniteNumber(raw.carbs ?? raw.carbohydrate),
    fat: toFiniteNumber(raw.fat),
    ...(fiber !== undefined ? { fiber } : {}),
    ...(sodium !== undefined ? { sodium } : {}),
    dateInt: toOptionalNumber(raw.dateInt ?? raw.date_int),
  };
}

function createEmptyMeals(): Record<MealType, DiaryEntry[]> {
  return {
    Breakfast: [],
    Lunch: [],
    Dinner: [],
    Other: [],
  };
}

export function computeMacroTotals(entries: readonly DiaryEntry[]): MacroTotals {
  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  for (const entry of entries) {
    calories += entry.calories;
    protein += entry.protein;
    carbs += entry.carbs;
    fat += entry.fat;
  }

  return {
    calories: Math.round(calories),
    protein: roundMacro(protein),
    carbs: roundMacro(carbs),
    fat: roundMacro(fat),
  };
}

/**
 * Returns true when an HTTP 200 diary response is a silent-empty throttle payload:
 * - non-object / null / array, OR
 * - neither a normalized proxy payload (`entries: [...]`) nor a FatSecret payload
 *   carrying the `food_entries` key (e.g. silent `{}`).
 *
 * Note: FatSecret returns `{"food_entries": null}` (with the `food_entries` key
 * explicitly present) on genuinely empty days, whereas burst throttling drops the
 * `food_entries` key completely (`{}`).
 */
export function isSilentEmptyDiaryPayload(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return true;
  }
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.entries)) {
    return false;
  }
  if (
    !Object.prototype.hasOwnProperty.call(record, 'food_entries') ||
    record.food_entries === undefined
  ) {
    return true;
  }
  return false;
}

/**
 * Maps either a normalized proxy `/diary` payload or a raw FatSecret
 * `food_entries.get` / `food_entries.get.v2` response into a canonical `DiaryDay`.
 * Rejects silent-empty throttle payloads (missing `food_entries` key) by throwing
 * a retryable `FatSecretClientError` (`SILENT_EMPTY_THROTTLE`).
 */
export function mapDiaryResponse(raw: RawDiaryResponse, fallbackDate: string): DiaryDay {
  if (isSilentEmptyDiaryPayload(raw)) {
    throw new FatSecretClientError(
      'INVALID_RESPONSE',
      pick('FatSecret boş veya eksik günlük yanıtı döndürdü (olası hız sınırı).', 'FatSecret returned an empty or incomplete diary response (possible rate limit).'),
      429,
      SILENT_EMPTY_THROTTLE_CODE
    );
  }

  const date = raw.date ? formatLocalDate(raw.date) : formatLocalDate(fallbackDate);
  const epochDay =
    typeof raw.epochDay === 'number' && Number.isInteger(raw.epochDay)
      ? raw.epochDay
      : dateToEpochDay(date);

  const rawEntries: RawDiaryEntry[] = Array.isArray(raw.entries)
    ? raw.entries
    : toArray(raw.food_entries?.food_entry);

  const entries = rawEntries.map(mapDiaryEntry);
  const meals = createEmptyMeals();

  for (const entry of entries) {
    meals[entry.meal].push(entry);
  }

  for (const meal of MEAL_ORDER) {
    if (!meals[meal]) {
      meals[meal] = [];
    }
  }

  return {
    date,
    epochDay,
    entries,
    meals,
    totals: computeMacroTotals(entries),
    verificationStatus: 'verified',
  };
}

export function mapFoodSearchItem(raw: RawFoodSearchItem): FoodSearchResult {
  const description = String(raw.description ?? raw.food_description ?? '').trim();
  const parsed = parseFoodDescription(description);

  const rawServings = Array.isArray(raw.servings)
    ? raw.servings
    : toArray(raw.servings?.serving);
  const servings = rawServings.length > 0 ? rawServings.map(mapServing) : undefined;

  const firstServing = servings?.[0];
  const rawBrand = raw.brandName ?? raw.brand_name ?? raw.brand;

  return {
    foodId: String(raw.foodId ?? raw.food_id ?? '').trim(),
    name: String(raw.name ?? raw.food_name ?? '').trim() || 'Unknown food',
    brandName: typeof rawBrand === 'string' && rawBrand.trim() ? rawBrand.trim() : undefined,
    foodType: String(raw.foodType ?? raw.food_type ?? 'Generic'),
    description,
    servingDescription:
      raw.servingDescription ?? parsed.servingDescription ?? firstServing?.description,
    calories: toOptionalNumber(raw.calories) ?? parsed.calories ?? firstServing?.calories,
    protein: toOptionalNumber(raw.protein) ?? parsed.protein ?? firstServing?.protein,
    carbs:
      toOptionalNumber(raw.carbs ?? raw.carbohydrate) ??
      parsed.carbs ??
      firstServing?.carbs,
    fat: toOptionalNumber(raw.fat) ?? parsed.fat ?? firstServing?.fat,
    servings,
    url: raw.url ?? raw.food_url,
  };
}

/**
 * Maps either a normalized proxy `/search` payload or a raw FatSecret
 * `foods.search` response into `FoodSearchResult[]`.
 */
export function mapFoodSearchResponse(raw: RawFoodSearchResponse): FoodSearchResult[] {
  if (!raw || typeof raw !== 'object') return [];

  let items: RawFoodSearchItem[] = [];
  if (Array.isArray(raw.results)) {
    items = raw.results;
  } else if (Array.isArray(raw.foods)) {
    items = raw.foods;
  } else if (raw.foods && typeof raw.foods === 'object' && 'food' in raw.foods) {
    items = toArray(raw.foods.food);
  } else if (raw.foods_search?.results?.food !== undefined) {
    items = toArray(raw.foods_search.results.food);
  }

  return items.map(mapFoodSearchItem).filter(item => item.foodId.length > 0);
}

// --- Direct & Proxy Transport Helpers ---

interface ParsedHttpError {
  message: string;
  serverCode?: string;
  upstreamCode?: number;
}

async function extractErrorDetails(response: Response): Promise<ParsedHttpError> {
  try {
    const text = await response.text();
    if (!text) return { message: `HTTP ${response.status}` };
    const parsed = JSON.parse(text) as {
      error?:
        | { code?: string; message?: string; upstreamCode?: number }
        | string;
      message?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return { message: parsed.error };
    }
    if (typeof parsed.error === 'object' && parsed.error !== null) {
      return {
        message: parsed.error.message?.trim() || `HTTP ${response.status}`,
        serverCode: parsed.error.code,
        upstreamCode: parsed.error.upstreamCode,
      };
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return { message: parsed.message };
    }
    return { message: text.slice(0, 200) };
  } catch {
    return { message: `HTTP ${response.status}` };
  }
}

function mapOAuthErrorToClientError(err: unknown): FatSecretClientError {
  if (err instanceof FatSecretClientError) {
    return err;
  }
  if (err instanceof FatSecretOAuthError) {
    switch (err.kind) {
      case 'TIMEOUT':
        return new FatSecretClientError('TIMEOUT', err.message);
      case 'NETWORK_ERROR':
        return new FatSecretClientError('NETWORK_ERROR', err.message);
      case 'INVALID_RESPONSE':
        return new FatSecretClientError('INVALID_RESPONSE', err.message, err.status);
      case 'AUTH_ERROR':
        return new FatSecretClientError(
          'HTTP_ERROR',
          getFatSecretAuthInvalidMessage(),
          401,
          'UPSTREAM_AUTH_ERROR',
          err.upstreamCode
        );
      case 'RATE_LIMITED':
        return new FatSecretClientError(
          'HTTP_ERROR',
          err.message,
          429,
          'RATE_LIMITED',
          err.upstreamCode
        );
      case 'VALIDATION_ERROR':
        return new FatSecretClientError(
          'HTTP_ERROR',
          err.message,
          400,
          'UPSTREAM_VALIDATION_ERROR',
          err.upstreamCode
        );
      case 'NOT_FOUND':
        return new FatSecretClientError(
          'HTTP_ERROR',
          err.message,
          404,
          'UPSTREAM_NOT_FOUND',
          err.upstreamCode
        );
      case 'API_ERROR':
      case 'HTTP_ERROR':
      default:
        return new FatSecretClientError(
          'HTTP_ERROR',
          err.message,
          err.status ?? 502,
          'UPSTREAM_ERROR',
          err.upstreamCode
        );
    }
  }
  const msg = err instanceof Error ? err.message : pick('FatSecret isteği başarısız oldu.', 'FatSecret request failed.');
  return new FatSecretClientError('NETWORK_ERROR', msg);
}

function extractFatSecretEntryId(raw: {
  food_entry_id?: { value?: string | number } | string | number;
}): string {
  const field = raw.food_entry_id;
  if (typeof field === 'string' || typeof field === 'number') {
    return String(field).trim();
  }
  if (field && typeof field === 'object' && 'value' in field) {
    return String(field.value ?? '').trim();
  }
  return '';
}

function extractFatSecretDeleteSuccess(raw: {
  success?: { value?: string | number } | string | number;
}): boolean {
  const field = raw.success;
  let value = '';
  if (typeof field === 'string' || typeof field === 'number') {
    value = String(field).trim().toLowerCase();
  } else if (field && typeof field === 'object' && 'value' in field) {
    value = String(field.value ?? '').trim().toLowerCase();
  }
  return value === '1' || value === 'true';
}

function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      new FatSecretClientError('TIMEOUT', pick('FatSecret isteği iptal edildi.', 'FatSecret request was cancelled.'))
    );
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new FatSecretClientError('TIMEOUT', pick('FatSecret isteği iptal edildi.', 'FatSecret request was cancelled.')));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

type ResolvedTransport =
  | { mode: 'direct'; credentials: FatSecretCredentials }
  | { mode: 'proxy'; baseUrl: string; apiKey: string };

const DIRECT_FOOD_CACHE_TTL_MS = 5 * 60 * 1000;

function isEditMethodUnsupportedError(err: unknown): boolean {
  if (!(err instanceof FatSecretClientError)) return false;
  if (err.code !== 'HTTP_ERROR') return false;
  if (err.status === 405 || err.status === 501) return true;
  if (err.status === 404 && err.serverCode === 'NOT_FOUND') return true;
  // FatSecret upstream code 10 (unknown method) or message indicating unsupported food_entry.edit
  if (err.upstreamCode === 10) return true;
  if (/unknown method|not supported|method.*not found/i.test(err.message)) return true;
  return false;
}

export function createFatSecretClient(config: FatSecretClientConfig = {}): FatSecretClient {
  const hasExplicitCredentials = config.credentials !== undefined;
  const hasExplicitBaseUrl = config.baseUrl !== undefined;
  const staticBaseUrl = hasExplicitBaseUrl
    ? config.baseUrl!.trim().replace(/\/+$/, '')
    : undefined;
  const hasExplicitApiKey = config.apiKey !== undefined;
  const staticApiKey = hasExplicitApiKey ? config.apiKey!.trim() : undefined;

  const apiUrl = (config.apiUrl ?? FATSECRET_API_URL).trim();
  const loadCredentials = config.loadCredentials ?? loadFatSecretCredentials;
  const loadUseProxy = config.loadUseProxy ?? loadUseProxyMode;
  const resolveConnection = config.resolveConnection ?? resolveNutritionConnection;
  let lastResolvedBaseUrl = hasExplicitBaseUrl ? (staticBaseUrl ?? '') : apiUrl;

  const fetchFn = config.fetchFn ?? globalThis.fetch;
  const retryDelaysMs = config.retryDelaysMs ?? DEFAULT_RETRY_BACKOFF_MS;
  const sleepFn = config.sleepFn ?? defaultAbortableSleep;
  const timeoutMs = config.timeoutMs ?? FATSECRET_DEFAULT_TIMEOUT_MS;
  const writeTimeoutMs = config.writeTimeoutMs ?? FATSECRET_WRITE_TIMEOUT_MS;
  const timeZone = config.timeZone ?? FATSECRET_TIMEZONE;
  const useDefaultAliases = config.useDefaultAliases ?? true;

  const baseAliases: Record<string, string> = useDefaultAliases
    ? { ...DEFAULT_TURKISH_FOOD_ALIASES, ...(config.aliases ?? {}) }
    : { ...(config.aliases ?? {}) };

  const directFoodCache = new Map<string, { detail: FoodDetail; expiresAt: number }>();

  async function withRetry<T>(
    operation: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    let retryIndex = 0;
    while (true) {
      try {
        return await operation();
      } catch (err: unknown) {
        const clientErr =
          err instanceof FatSecretClientError ? err : mapOAuthErrorToClientError(err);
        if (
          signal?.aborted ||
          !clientErr.isRetryable ||
          retryIndex >= retryDelaysMs.length
        ) {
          throw clientErr;
        }
        const delayMs = retryDelaysMs[retryIndex];
        retryIndex += 1;
        await sleepFn(delayMs, signal);
      }
    }
  }

  async function resolveTransport(): Promise<ResolvedTransport> {
    if (hasExplicitCredentials && config.credentials) {
      lastResolvedBaseUrl = apiUrl;
      return { mode: 'direct', credentials: config.credentials };
    }

    if (hasExplicitBaseUrl) {
      const effectiveBaseUrl = staticBaseUrl ?? '';
      if (!effectiveBaseUrl) {
        throw new FatSecretClientError('CONFIG_ERROR', pick('Beslenme bağlantısı ayarlanmadı.', 'Nutrition connection is not configured.'));
      }
      if (!/^https?:\/\//i.test(effectiveBaseUrl)) {
        throw new FatSecretClientError(
          'CONFIG_ERROR',
          pick(pick(pick('Yalnızca http:// veya https:// proxy adresleri desteklenir.', 'Only http:// or https:// proxy URLs are supported.'), 'Only http:// or https:// proxy URLs are supported.'), 'Only http:// or https:// proxy URLs are supported.')
        );
      }
      lastResolvedBaseUrl = effectiveBaseUrl;
      return { mode: 'proxy', baseUrl: effectiveBaseUrl, apiKey: staticApiKey ?? '' };
    }

    const [useProxy, credentials] = await Promise.all([
      loadUseProxy(),
      loadCredentials(),
    ]);

    if (useProxy) {
      const resolvedProxy = await resolveConnection();
      if (resolvedProxy && resolvedProxy.proxyUrl) {
        const effectiveBaseUrl = resolvedProxy.proxyUrl.trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(effectiveBaseUrl)) {
          throw new FatSecretClientError(
            'CONFIG_ERROR',
            'Yalnızca http:// veya https:// proxy adresleri desteklenir.'
          );
        }
        lastResolvedBaseUrl = effectiveBaseUrl;
        return {
          mode: 'proxy',
          baseUrl: effectiveBaseUrl,
          apiKey: hasExplicitApiKey
            ? (staticApiKey ?? '')
            : (resolvedProxy.apiKey ?? '').trim(),
        };
      }
      if (credentials) {
        lastResolvedBaseUrl = apiUrl;
        return { mode: 'direct', credentials };
      }
      lastResolvedBaseUrl = '';
      throw new FatSecretClientError('CONFIG_ERROR', pick('Beslenme bağlantısı ayarlanmadı.', 'Nutrition connection is not configured.'));
    }

    // Default on-device direct path
    if (credentials) {
      lastResolvedBaseUrl = apiUrl;
      return { mode: 'direct', credentials };
    }

    // Legacy fallback when no on-device credentials exist but proxy is configured
    const resolvedProxy = await resolveConnection();
    if (resolvedProxy && resolvedProxy.proxyUrl) {
      const effectiveBaseUrl = resolvedProxy.proxyUrl.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(effectiveBaseUrl)) {
        throw new FatSecretClientError(
          'CONFIG_ERROR',
          'Yalnızca http:// veya https:// proxy adresleri desteklenir.'
        );
      }
      lastResolvedBaseUrl = effectiveBaseUrl;
      return {
        mode: 'proxy',
        baseUrl: effectiveBaseUrl,
        apiKey: hasExplicitApiKey
          ? (staticApiKey ?? '')
          : (resolvedProxy.apiKey ?? '').trim(),
      };
    }

    lastResolvedBaseUrl = '';
    throw new FatSecretClientError(
      'CONFIG_ERROR',
      pick("FatSecret hesabı bağlı değil. Ayarlar'dan bağlanın.", 'FatSecret account is not connected. Connect in Settings.')
    );
  }

  async function directPost<T>(
    credentials: FatSecretCredentials,
    method: string,
    params: Record<string, string | number | undefined>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<T> {
    try {
      const res = await signedPost<T>(method, params, credentials, {
        apiUrl,
        fetchFn,
        timeoutMs: options.timeoutMs ?? timeoutMs,
        signal: options.signal,
      });
      return res.data;
    } catch (err: unknown) {
      throw mapOAuthErrorToClientError(err);
    }
  }

  async function directGetFoodCached(
    credentials: FatSecretCredentials,
    foodId: string,
    options?: RequestOptions
  ): Promise<FoodDetail> {
    const now = Date.now();
    const cached = directFoodCache.get(foodId);
    if (cached && cached.expiresAt > now) {
      return cached.detail;
    }
    const raw = await withRetry(
      () =>
        directPost<RawFoodDetailResponse>(
          credentials,
          'food.get.v4',
          { food_id: foodId },
          { signal: options?.signal }
        ),
      options?.signal
    );
    const detail = mapFoodDetailResponse(raw);
    directFoodCache.set(foodId, { detail, expiresAt: now + DIRECT_FOOD_CACHE_TTL_MS });
    return detail;
  }

  async function proxyRequestJson<T>(
    effectiveBaseUrl: string,
    effectiveApiKey: string,
    pathAndQuery: string,
    options: {
      method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {}
  ): Promise<T> {
    const method = options.method ?? 'GET';
    const effectiveTimeout = options.timeoutMs ?? timeoutMs;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;

    let timedOut = false;
    const onExternalAbort = () => controller?.abort();
    if (options.signal && controller) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const timer =
      controller && effectiveTimeout > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, effectiveTimeout)
        : undefined;

    const headers = buildProxyHeaders({
      apiKey: effectiveApiKey,
      hasBody: options.body !== undefined,
      extraHeaders: options.headers,
    });

    let response: Response;
    try {
      response = await fetchFn(`${effectiveBaseUrl}${pathAndQuery}`, {
        method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: controller?.signal,
      });
    } catch (err: unknown) {
      if (timer) clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
      const isAbort =
        timedOut ||
        (err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message)));
      if (isAbort) {
        throw new FatSecretClientError(
          'TIMEOUT',
          pick('FatSecret proxy isteği zaman aşımına uğradı.', 'FatSecret proxy request timed out.')
        );
      }
      const message =
        err instanceof Error ? err.message : pick('FatSecret proxy sunucusuna ulaşılamadı.', 'Could not reach FatSecret proxy server.');
      throw new FatSecretClientError('NETWORK_ERROR', message);
    } finally {
      if (timer) clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    if (!response.ok) {
      const detail = await extractErrorDetails(response);
      throw new FatSecretClientError(
        'HTTP_ERROR',
        detail.message,
        response.status,
        detail.serverCode,
        detail.upstreamCode
      );
    }

    try {
      return (await response.json()) as T;
    } catch {
      throw new FatSecretClientError(
        'INVALID_RESPONSE',
        pick('FatSecret proxy geçersiz JSON yanıtı döndürdü.', 'FatSecret proxy returned an invalid JSON response.'),
        response.status
      );
    }
  }

  function resolveQuery(query: string, overrideAliases?: Record<string, string>): string {
    const mergedAliases = overrideAliases
      ? { ...baseAliases, ...overrideAliases }
      : baseAliases;
    return resolveSearchQuery(query, mergedAliases);
  }

  const clientApi: FatSecretClient = {
    get baseUrl(): string {
      return lastResolvedBaseUrl;
    },

    resolveQuery,

    async getDiary(date?: Date | string, options?: RequestOptions): Promise<DiaryDay> {
      const localDate = date
        ? formatLocalDate(date, timeZone)
        : getTodayDateString(new Date(), timeZone);
      const transport = await resolveTransport();

      if (transport.mode === 'direct') {
        const epochDay = dateToEpochDay(localDate, timeZone);
        return withRetry(async () => {
          try {
            const raw = await directPost<RawDiaryResponse>(
              transport.credentials,
              'food_entries.get',
              { date: String(epochDay) },
              { signal: options?.signal }
            );
            return mapDiaryResponse(raw, localDate);
          } catch (err: unknown) {
            const shouldFallback =
              err instanceof FatSecretClientError &&
              err.code === 'HTTP_ERROR' &&
              !err.isRetryable &&
              err.status !== 401 &&
              err.serverCode !== 'UPSTREAM_AUTH_ERROR';
            if (!shouldFallback) {
              throw err;
            }
            const rawV2 = await directPost<RawDiaryResponse>(
              transport.credentials,
              'food_entries.get.v2',
              { date: String(epochDay) },
              { signal: options?.signal }
            );
            return mapDiaryResponse(rawV2, localDate);
          }
        }, options?.signal);
      }

      return withRetry(async () => {
        const raw = await proxyRequestJson<RawDiaryResponse>(
          transport.baseUrl,
          transport.apiKey,
          `/diary?date=${encodeURIComponent(localDate)}`,
          { signal: options?.signal }
        );
        return mapDiaryResponse(raw, localDate);
      }, options?.signal);
    },

    async searchFoods(
      query: string,
      options?: SearchFoodsOptions
    ): Promise<FoodSearchResult[]> {
      const trimmed = query.trim();
      if (!trimmed) return [];

      const resolved = options?.skipAlias
        ? trimmed
        : resolveQuery(trimmed, options?.aliases);
      const transport = await resolveTransport();

      if (transport.mode === 'direct') {
        const params: Record<string, string | number | undefined> = {
          search_expression: resolved,
        };
        if (
          typeof options?.maxResults === 'number' &&
          Number.isInteger(options.maxResults) &&
          options.maxResults > 0
        ) {
          params.max_results = String(options.maxResults);
        }
        const raw = await withRetry(
          () =>
            directPost<RawFoodSearchResponse>(
              transport.credentials,
              'foods.search',
              params,
              { signal: options?.signal }
            ),
          options?.signal
        );
        return mapFoodSearchResponse(raw);
      }

      const params = new URLSearchParams({ q: resolved });
      if (
        typeof options?.maxResults === 'number' &&
        Number.isInteger(options.maxResults) &&
        options.maxResults > 0
      ) {
        params.set('maxResults', String(options.maxResults));
      }

      const raw = await withRetry(
        () =>
          proxyRequestJson<RawFoodSearchResponse>(
            transport.baseUrl,
            transport.apiKey,
            `/search?${params.toString()}`,
            { signal: options?.signal }
          ),
        options?.signal
      );
      return mapFoodSearchResponse(raw);
    },

    async getFood(foodId: string, options?: RequestOptions): Promise<FoodDetail> {
      const trimmedId = foodId.trim();
      if (!trimmedId) {
        throw new FatSecretClientError('CONFIG_ERROR', 'foodId gereklidir.');
      }

      const transport = await resolveTransport();
      if (transport.mode === 'direct') {
        const raw = await withRetry(
          () =>
            directPost<RawFoodDetailResponse>(
              transport.credentials,
              'food.get.v4',
              { food_id: trimmedId },
              { signal: options?.signal }
            ),
          options?.signal
        );
        const detail = mapFoodDetailResponse(raw);
        directFoodCache.set(trimmedId, {
          detail,
          expiresAt: Date.now() + DIRECT_FOOD_CACHE_TTL_MS,
        });
        return detail;
      }

      const raw = await withRetry(
        () =>
          proxyRequestJson<RawFoodDetailResponse>(
            transport.baseUrl,
            transport.apiKey,
            `/food/${encodeURIComponent(trimmedId)}`,
            { signal: options?.signal }
          ),
        options?.signal
      );
      return mapFoodDetailResponse(raw);
    },

    async logFood(request: LogFoodRequest, options?: RequestOptions): Promise<LogFoodResponse> {
      const canonicalDate = formatLocalDate(request.date, timeZone);
      const transport = await resolveTransport();

      if (transport.mode === 'direct') {
        const epochDay = dateToEpochDay(canonicalDate, timeZone);
        const normalizedMeal = normalizeMealType(request.meal);
        const fatSecretMeal = normalizedMeal.toLowerCase();

        let numberOfUnits: number;
        let entryName = request.entryName?.trim() ?? '';

        if (request.grams !== undefined || request.ml !== undefined) {
          const food = await directGetFoodCached(
            transport.credentials,
            request.foodId,
            options
          );
          const serving = food.servings.find(s => s.servingId === request.servingId);
          if (!serving) {
            throw new FatSecretClientError(
              'HTTP_ERROR',
              pick('Seçili porsiyon bu besin için bulunamadı.', 'Selected serving was not found for this food.'),
              400,
              'INVALID_SERVING'
            );
          }
          try {
            numberOfUnits =
              request.grams !== undefined
                ? gramToUnits(request.grams, serving)
                : mlToUnits(request.ml!, serving);
          } catch (err: unknown) {
            throw new FatSecretClientError(
              'HTTP_ERROR',
              err instanceof Error ? err.message : pick('Geçersiz porsiyon dönüşümü.', 'Invalid serving conversion.'),
              400,
              'UNCONVERTIBLE_SERVING'
            );
          }
          if (!entryName) {
            entryName = food.name;
          }
        } else if (request.numberOfUnits !== undefined) {
          try {
            numberOfUnits = roundUnits(request.numberOfUnits);
          } catch (err: unknown) {
            throw new FatSecretClientError(
              'HTTP_ERROR',
              err instanceof Error ? err.message : pick('Geçersiz miktar.', 'Invalid amount.'),
              400,
              'UNIT_UNDERFLOW'
            );
          }
          if (!entryName) {
            const food = await directGetFoodCached(
              transport.credentials,
              request.foodId,
              options
            );
            const serving = food.servings.find(s => s.servingId === request.servingId);
            if (serving && isGramBasedServing(serving)) {
              // Ensure unit value is treated consistently
              numberOfUnits = roundUnits(request.numberOfUnits);
            }
            entryName = food.name;
          }
        } else {
          throw new FatSecretClientError(
            'HTTP_ERROR',
            pick('Kayıt için gram, ml veya adet bilgisi gereklidir.', 'Grams, ml, or unit count is required to log.'),
            400,
            'BAD_REQUEST'
          );
        }

        const safeEntryName = (entryName || 'Food')
          .replace(/[\x00-\x1f\x7f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 150);

        const raw = await directPost<{
          food_entry_id?: { value?: string | number } | string | number;
        }>(
          transport.credentials,
          'food_entry.create',
          {
            food_id: request.foodId,
            food_entry_name: safeEntryName,
            serving_id: request.servingId,
            number_of_units: formatUnitsForFatSecret(numberOfUnits),
            meal: fatSecretMeal,
            date: String(epochDay),
          },
          { timeoutMs: writeTimeoutMs, signal: options?.signal }
        );

        const entryId = extractFatSecretEntryId(raw);
        if (!entryId) {
          throw new FatSecretClientError(
            'INVALID_RESPONSE',
            pick('FatSecret food_entry.create yanıtı food_entry_id içermiyor.', 'FatSecret food_entry.create response did not include food_entry_id.')
          );
        }

        return {
          entryId,
          foodId: request.foodId,
          servingId: request.servingId,
          numberOfUnits,
          meal: normalizedMeal,
          date: canonicalDate,
          epochDay,
        };
      }

      const payload: Record<string, unknown> = {
        food_id: request.foodId,
        serving_id: request.servingId,
        meal: request.meal,
        date: canonicalDate,
      };
      if (request.grams !== undefined) {
        payload.grams = request.grams;
      } else if (request.ml !== undefined) {
        payload.ml = request.ml;
      } else if (request.numberOfUnits !== undefined) {
        payload.number_of_units = request.numberOfUnits;
      }
      if (request.entryName && request.entryName.trim()) {
        payload.food_entry_name = request.entryName.trim();
      }

      const extraHeaders: Record<string, string> = {};
      if (request.idempotencyKey && request.idempotencyKey.trim()) {
        extraHeaders['Idempotency-Key'] = request.idempotencyKey.trim();
      }

      const raw = await proxyRequestJson<{
        food_entry_id?: string;
        entryId?: string;
        food_id?: string;
        foodId?: string;
        serving_id?: string;
        servingId?: string;
        number_of_units?: number;
        numberOfUnits?: number;
        meal?: string;
        date?: string;
        epochDay?: number;
      }>(transport.baseUrl, transport.apiKey, '/log', {
        method: 'POST',
        body: payload,
        headers: extraHeaders,
        timeoutMs: writeTimeoutMs,
        signal: options?.signal,
      });

      const entryId = String(raw.food_entry_id ?? raw.entryId ?? '').trim();
      if (!entryId) {
        throw new FatSecretClientError(
          'INVALID_RESPONSE',
          pick('POST /log yanıtı food_entry_id içermiyor.', 'POST /log response did not include food_entry_id.')
        );
      }

      return {
        entryId,
        foodId: String(raw.food_id ?? raw.foodId ?? request.foodId),
        servingId: String(raw.serving_id ?? raw.servingId ?? request.servingId),
        numberOfUnits: toFiniteNumber(raw.number_of_units ?? raw.numberOfUnits, 0),
        meal: normalizeMealType(raw.meal ?? request.meal),
        date: raw.date ?? canonicalDate,
        epochDay:
          typeof raw.epochDay === 'number' && Number.isInteger(raw.epochDay)
            ? raw.epochDay
            : dateToEpochDay(canonicalDate, timeZone),
      };
    },

    async deleteFoodEntry(
      entryId: string,
      options?: RequestOptions
    ): Promise<DeleteFoodEntryResponse> {
      const trimmedId = entryId.trim();
      if (!trimmedId) {
        throw new FatSecretClientError('CONFIG_ERROR', 'entryId gereklidir.');
      }

      const transport = await resolveTransport();
      if (transport.mode === 'direct') {
        const raw = await directPost<{
          success?: { value?: string | number } | string | number;
        }>(
          transport.credentials,
          'food_entry.delete',
          { food_entry_id: trimmedId },
          { timeoutMs: writeTimeoutMs, signal: options?.signal }
        );
        if (!extractFatSecretDeleteSuccess(raw)) {
          throw new FatSecretClientError(
            'INVALID_RESPONSE',
            pick('FatSecret food_entry.delete yanıtı silme işlemini doğrulamadı.', 'FatSecret food_entry.delete response did not confirm deletion.')
          );
        }
        return {
          deleted: true,
          entryId: trimmedId,
        };
      }

      const raw = await proxyRequestJson<{ deleted?: boolean; food_entry_id?: string }>(
        transport.baseUrl,
        transport.apiKey,
        `/diary/${encodeURIComponent(trimmedId)}`,
        {
          method: 'DELETE',
          timeoutMs: writeTimeoutMs,
          signal: options?.signal,
        }
      );
      return {
        deleted: raw.deleted === true,
        entryId: String(raw.food_entry_id ?? trimmedId),
      };
    },
    /**
     * Edits an existing FatSecret diary entry's amount and/or meal.
     *
     * Live FatSecret API verification (2026-11-28, Europe/Istanbul):
     * `food_entry.edit` EXISTS and WORKS on this FatSecret Platform API tier.
     * Verified live with OAuth 1.0a HMAC-SHA1 POST (`method=food_entry.edit`):
     * returns `{"success":{"value":"1"}}` and updates `number_of_units`, `meal`,
     * `food_entry_description`, and server-side macros in-place while preserving `food_entry_id`.
     *
     * Safe fallback: if a proxy or different FatSecret tier reports `food_entry.edit`
     * unsupported (HTTP 404 NOT_FOUND / 405 / 501 or FatSecret unknown-method error),
     * falls back to create-first -> verify in `getDiary` -> delete old entry so a failure
     * NEVER loses the original entry.
     */
    async editFoodEntry(
      request: EditFoodEntryRequest,
      options?: RequestOptions
    ): Promise<EditFoodEntryResponse> {
      const trimmedEntryId = request.entryId.trim();
      if (!trimmedEntryId) {
        throw new FatSecretClientError('CONFIG_ERROR', 'entryId gereklidir.');
      }

      const canonicalDate = formatLocalDate(request.date, timeZone);
      const epochDay = dateToEpochDay(canonicalDate, timeZone);
      const normalizedMeal = normalizeMealType(request.meal);
      const transport = await resolveTransport();

      const fallbackCreateVerifyDelete = async (): Promise<EditFoodEntryResponse> => {
        // Order: create FIRST -> verify on server -> delete old entry only after verification.
        const created = await clientApi.logFood(
          {
            date: canonicalDate,
            meal: normalizedMeal,
            foodId: request.foodId,
            servingId: request.servingId,
            grams: request.grams,
            ml: request.ml,
            numberOfUnits: request.numberOfUnits,
            entryName: request.entryName,
          },
          options
        );

        const verifiedDiary = await clientApi.getDiary(canonicalDate, options);
        const foundCreated = verifiedDiary.entries.some(e => e.entryId === created.entryId);
        if (!foundCreated) {
          throw new FatSecretClientError(
            'INVALID_RESPONSE',
            'Yeni kay\u0131t g\u00fcnl\u00fckte do\u011frulanamad\u0131\u011f\u0131 i\u00e7in eski kay\u0131t korunuyor.'
          );
        }

        await clientApi.deleteFoodEntry(trimmedEntryId, options);
        return {
          entryId: created.entryId,
          previousEntryId: trimmedEntryId,
          foodId: created.foodId,
          servingId: created.servingId,
          numberOfUnits: created.numberOfUnits,
          meal: created.meal,
          date: created.date,
          epochDay: created.epochDay,
          strategy: 'create_then_delete',
        };
      };

      if (transport.mode === 'direct') {
        const fatSecretMeal = normalizedMeal.toLowerCase();
        let numberOfUnits: number;
        let entryName = request.entryName?.trim() ?? '';

        if (request.grams !== undefined || request.ml !== undefined) {
          const food = await directGetFoodCached(
            transport.credentials,
            request.foodId,
            options
          );
          const serving = food.servings.find(s => s.servingId === request.servingId);
          if (!serving) {
            throw new FatSecretClientError(
              'HTTP_ERROR',
              'Se\u00e7ili porsiyon bu besin i\u00e7in bulunamad\u0131.',
              400,
              'INVALID_SERVING'
            );
          }
          try {
            numberOfUnits =
              request.grams !== undefined
                ? gramToUnits(request.grams, serving)
                : mlToUnits(request.ml!, serving);
          } catch (err: unknown) {
            throw new FatSecretClientError(
              'HTTP_ERROR',
              err instanceof Error ? err.message : 'Ge\u00e7ersiz porsiyon d\u00f6n\u00fc\u015f\u00fcm\u00fc.',
              400,
              'UNCONVERTIBLE_SERVING'
            );
          }
          if (!entryName) {
            entryName = food.name;
          }
        } else if (request.numberOfUnits !== undefined) {
          try {
            numberOfUnits = roundUnits(request.numberOfUnits);
          } catch (err: unknown) {
            throw new FatSecretClientError(
              'HTTP_ERROR',
              err instanceof Error ? err.message : 'Ge\u00e7ersiz miktar.',
              400,
              'UNIT_UNDERFLOW'
            );
          }
          if (!entryName) {
            const food = await directGetFoodCached(
              transport.credentials,
              request.foodId,
              options
            );
            entryName = food.name;
          }
        } else {
          throw new FatSecretClientError(
            'HTTP_ERROR',
            'D\u00fczenleme i\u00e7in gram, ml veya adet bilgisi gereklidir.',
            400,
            'BAD_REQUEST'
          );
        }

        const safeEntryName = (entryName || 'Food')
          .replace(/[\x00-\x1f\x7f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 150);

        try {
          const raw = await directPost<{
            success?: { value?: string | number } | string | number;
          }>(
            transport.credentials,
            'food_entry.edit',
            {
              food_entry_id: trimmedEntryId,
              food_entry_name: safeEntryName,
              serving_id: request.servingId,
              number_of_units: formatUnitsForFatSecret(numberOfUnits),
              meal: fatSecretMeal,
            },
            { timeoutMs: writeTimeoutMs, signal: options?.signal }
          );

          if (!extractFatSecretDeleteSuccess(raw)) {
            throw new FatSecretClientError(
              'INVALID_RESPONSE',
              'FatSecret food_entry.edit yan\u0131t\u0131 g\u00fcncellemeyi do\u011frulamad\u0131.'
            );
          }

          return {
            entryId: trimmedEntryId,
            foodId: request.foodId,
            servingId: request.servingId,
            numberOfUnits,
            meal: normalizedMeal,
            date: canonicalDate,
            epochDay,
            strategy: 'food_entry.edit',
          };
        } catch (err: unknown) {
          if (isEditMethodUnsupportedError(err)) {
            return fallbackCreateVerifyDelete();
          }
          throw err;
        }
      }

      // Proxy transport: PATCH /diary/:entryId with safe create-verify-delete fallback on 404/405/501
      const payload: Record<string, unknown> = {
        food_id: request.foodId,
        serving_id: request.servingId,
        meal: normalizedMeal,
        date: canonicalDate,
      };
      if (request.grams !== undefined) {
        payload.grams = request.grams;
      } else if (request.ml !== undefined) {
        payload.ml = request.ml;
      } else if (request.numberOfUnits !== undefined) {
        payload.number_of_units = request.numberOfUnits;
      }
      if (request.entryName && request.entryName.trim()) {
        payload.food_entry_name = request.entryName.trim();
      }

      try {
        const raw = await proxyRequestJson<{
          food_entry_id?: string;
          entryId?: string;
          food_id?: string;
          foodId?: string;
          serving_id?: string;
          servingId?: string;
          number_of_units?: number;
          numberOfUnits?: number;
          meal?: string;
          date?: string;
          epochDay?: number;
        }>(
          transport.baseUrl,
          transport.apiKey,
          `/diary/${encodeURIComponent(trimmedEntryId)}`,
          {
            method: 'PATCH',
            body: payload,
            timeoutMs: writeTimeoutMs,
            signal: options?.signal,
          }
        );

        return {
          entryId: String(raw.food_entry_id ?? raw.entryId ?? trimmedEntryId),
          foodId: String(raw.food_id ?? raw.foodId ?? request.foodId),
          servingId: String(raw.serving_id ?? raw.servingId ?? request.servingId),
          numberOfUnits: toFiniteNumber(raw.number_of_units ?? raw.numberOfUnits, 0),
          meal: normalizeMealType(raw.meal ?? normalizedMeal),
          date: raw.date ?? canonicalDate,
          epochDay:
            typeof raw.epochDay === 'number' && Number.isInteger(raw.epochDay)
              ? raw.epochDay
              : epochDay,
          strategy: 'food_entry.edit',
        };
      } catch (err: unknown) {
        if (isEditMethodUnsupportedError(err)) {
          return fallbackCreateVerifyDelete();
        }
        throw err;
      }
    },
  };

  return clientApi;
}


export const fatSecretClient = createFatSecretClient();
