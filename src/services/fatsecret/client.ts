/**
 * Thin read-only HTTP client for the FitHash FatSecret proxy.
 *
 * - Uses standard `fetch` (no extra native or JS networking dependencies).
 * - Reads proxy base URL from constants (`src/constants/fatsecret.ts`).
 * - Carries NO FatSecret consumer secrets or OAuth tokens.
 * - Accepts a Turkish-to-English alias map because Turkish queries search poorly
 *   against FatSecret's predominantly English food index.
 */

import {
  DEFAULT_TURKISH_FOOD_ALIASES,
  FATSECRET_DEFAULT_TIMEOUT_MS,
  FATSECRET_PROXY_BASE_URL,
  FATSECRET_TIMEZONE,
} from '../../constants/fatsecret';
import { dateToEpochDay, formatLocalDate, getTodayDateString } from './date';
import {
  DiaryDay,
  DiaryEntry,
  FoodSearchResult,
  MacroTotals,
  MEAL_ORDER,
  MealType,
  NumericLike,
  RawDiaryEntry,
  RawDiaryResponse,
  RawFoodSearchItem,
  RawFoodSearchResponse,
  RawServing,
  ServingOption,
} from './types';

export type FatSecretErrorCode =
  | 'CONFIG_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE';

export class FatSecretClientError extends Error {
  public readonly code: FatSecretErrorCode;
  public readonly status?: number;

  constructor(code: FatSecretErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'FatSecretClientError';
    this.code = code;
    this.status = status;
  }
}

export interface FatSecretClientConfig {
  baseUrl?: string;
  /** Turkish-to-English alias map merged on top of default aliases (unless `useDefaultAliases` is false). */
  aliases?: Record<string, string>;
  /** Set to false to use ONLY the caller-provided `aliases` map. Defaults to true. */
  useDefaultAliases?: boolean;
  /** Optional fetch implementation for testing or custom wrappers. */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  timeZone?: string;
}

export interface SearchFoodsOptions {
  /** Optional per-call alias map merged over client aliases. */
  aliases?: Record<string, string>;
  maxResults?: number;
}

export interface FatSecretClient {
  readonly baseUrl: string;
  getDiary(date?: Date | string): Promise<DiaryDay>;
  searchFoods(query: string, options?: SearchFoodsOptions): Promise<FoodSearchResult[]>;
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

function normalizeTurkish(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
}

function foldTurkishDiacritics(value: string): string {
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
 *
 * Matching order:
 * 1. Exact Turkish-lowercase match (e.g. "Tavuk Göğsü" -> "chicken breast").
 * 2. Exact diacritic-folded match (e.g. "tavuk gogsu" -> "chicken breast").
 * 3. Whole-word/phrase replacement from longest key to shortest so phrases like
 *    "haşlanmış yumurta" or "200g tavuk göğsü" map cleanly without corrupting
 *    unrelated words (e.g. "süt" will never match inside "sütlaç").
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

  // Whole-phrase substitution (longest phrases first) on diacritic-folded text
  phraseEntries.sort((a, b) => b.foldedKey.length - a.foldedKey.length);
  let replaced = foldedQuery;
  let changed = false;

  for (const { foldedKey, target } of phraseEntries) {
    const boundaryRe = new RegExp(
      `(^|[^a-z0-9])${escapeRegExp(foldedKey)}(?=$|[^a-z0-9])`,
      'g'
    );
    const next = replaced.replace(boundaryRe, `$1${target}`);
    if (next !== replaced) {
      replaced = next;
      changed = true;
    }
  }

  return changed ? replaced.trim().replace(/\s+/g, ' ') : trimmed;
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

function mapServing(raw: RawServing): ServingOption {
  return {
    servingId: String(raw.servingId ?? raw.serving_id ?? ''),
    description: String(raw.description ?? raw.serving_description ?? '').trim(),
    measurementDescription: raw.measurementDescription ?? raw.measurement_description,
    metricAmount: toOptionalNumber(raw.metricAmount ?? raw.metric_serving_amount),
    metricUnit: raw.metricUnit ?? raw.metric_serving_unit,
    numberOfUnits: toOptionalNumber(raw.numberOfUnits ?? raw.number_of_units),
    calories: toFiniteNumber(raw.calories),
    protein: toFiniteNumber(raw.protein),
    carbs: toFiniteNumber(raw.carbs ?? raw.carbohydrate),
    fat: toFiniteNumber(raw.fat),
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
    servingId: servingId !== undefined ? String(servingId) : undefined,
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
 * Maps either a normalized proxy `/diary` payload or a raw FatSecret
 * `food_entries.get` response into a canonical `DiaryDay`.
 */
export function mapDiaryResponse(raw: RawDiaryResponse, fallbackDate: string): DiaryDay {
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

  // Ensure every meal key exists in canonical order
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

  return {
    foodId: String(raw.foodId ?? raw.food_id ?? ''),
    name: String(raw.name ?? raw.food_name ?? '').trim() || 'Unknown food',
    brandName: (raw.brandName ?? raw.brand_name)?.trim() || undefined,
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

  return items.map(mapFoodSearchItem).filter(item => item.foodId.length > 0 || item.name.length > 0);
}

// --- HTTP Client Factory ---

async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status}`;
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error;
    if (typeof parsed.error === 'object' && parsed.error?.message) return parsed.error.message;
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message;
    return text.slice(0, 200);
  } catch {
    return `HTTP ${response.status}`;
  }
}

export function createFatSecretClient(config: FatSecretClientConfig = {}): FatSecretClient {
  const baseUrl = (config.baseUrl ?? FATSECRET_PROXY_BASE_URL).trim().replace(/\/+$/, '');
  const fetchFn = config.fetchFn ?? globalThis.fetch;
  const timeoutMs = config.timeoutMs ?? FATSECRET_DEFAULT_TIMEOUT_MS;
  const timeZone = config.timeZone ?? FATSECRET_TIMEZONE;
  const useDefaultAliases = config.useDefaultAliases ?? true;

  const baseAliases: Record<string, string> = useDefaultAliases
    ? { ...DEFAULT_TURKISH_FOOD_ALIASES, ...(config.aliases ?? {}) }
    : { ...(config.aliases ?? {}) };

  async function requestJson<T>(pathAndQuery: string): Promise<T> {
    if (!baseUrl) {
      throw new FatSecretClientError(
        'CONFIG_ERROR',
        'FatSecret proxy URL yapılandırılmamış (EXPO_PUBLIC_FATSECRET_PROXY_URL).'
      );
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timer =
      controller && timeoutMs > 0
        ? setTimeout(() => controller.abort(), timeoutMs)
        : undefined;

    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${pathAndQuery}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal: controller?.signal,
      });
    } catch (err: unknown) {
      if (timer) clearTimeout(timer);
      const isAbort =
        err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
      if (isAbort) {
        throw new FatSecretClientError(
          'TIMEOUT',
          'FatSecret proxy isteği zaman aşımına uğradı.'
        );
      }
      const message =
        err instanceof Error ? err.message : 'FatSecret proxy sunucusuna ulaşılamadı.';
      throw new FatSecretClientError('NETWORK_ERROR', message);
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (!response.ok) {
      const detail = await extractErrorMessage(response);
      throw new FatSecretClientError('HTTP_ERROR', detail, response.status);
    }

    try {
      return (await response.json()) as T;
    } catch {
      throw new FatSecretClientError(
        'INVALID_RESPONSE',
        'FatSecret proxy geçersiz JSON yanıtı döndürdü.',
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

  return {
    baseUrl,

    resolveQuery,

    async getDiary(date?: Date | string): Promise<DiaryDay> {
      const localDate = date ? formatLocalDate(date, timeZone) : getTodayDateString(new Date(), timeZone);
      const raw = await requestJson<RawDiaryResponse>(
        `/diary?date=${encodeURIComponent(localDate)}`
      );
      return mapDiaryResponse(raw, localDate);
    },

    async searchFoods(
      query: string,
      options?: SearchFoodsOptions
    ): Promise<FoodSearchResult[]> {
      const trimmed = query.trim();
      if (!trimmed) return [];

      const resolved = resolveQuery(trimmed, options?.aliases);
      const params = new URLSearchParams({ q: resolved });
      if (
        typeof options?.maxResults === 'number' &&
        Number.isInteger(options.maxResults) &&
        options.maxResults > 0
      ) {
        params.set('maxResults', String(options.maxResults));
      }

      const raw = await requestJson<RawFoodSearchResponse>(`/search?${params.toString()}`);
      return mapFoodSearchResponse(raw);
    },
  };
}

export const fatSecretClient = createFatSecretClient();
