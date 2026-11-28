/**
 * Unified local data layer (`nutritionStore`) for FitHash's FatSecret module.
 *
 * Single source of truth cache backed by an in-memory Map + AsyncStorage:
 * - Diary days keyed by local calendar date (`YYYY-MM-DD`, Europe/Istanbul):
 *   - Today: refreshed if older than 5 minutes or on explicit pull-to-refresh.
 *   - Past days: only treated as fresh/immutable when:
 *     (a) not invalidated,
 *     (b) verified (never `verificationStatus === 'unverified'`),
 *     (c) `entries.length > 0` (0-entry past days are NEVER persisted as final), and
 *     (d) `lastSyncedAt >= getEndOfLocalDayMs(date, timeZone)` (synced after the
 *         local day actually ended, preventing mid-day partial cache poisoning).
 *   - Explicit pull-to-refresh with `includePastDays: true` re-fetches past days.
 *   - Window fetches are paced: max 2 concurrent network requests with 300 ms
 *     staggered starts to avoid FatSecret burst throttling.
 * - Search cache: keyed by normalized query + limit, TTL 24 hours in AsyncStorage.
 * - Food servings (`GET /food/:id`): cached permanently in memory + AsyncStorage.
 * - Write-through: after `POST /log` succeeds, NEVER inserts an optimistic copy;
 *   invalidates the day, fetches authoritative `GET /diary`, and stores it fresh.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  FatSecretClient,
  FatSecretClientError,
  RequestOptions,
  SearchFoodsOptions,
  fatSecretClient,
  foldTurkishDiacritics,
} from './client';
import {
  dateToEpochDay,
  epochDayToDate,
  formatLocalDate,
  getEndOfLocalDayMs,
  getTodayDateString,
} from './date';
import { FATSECRET_TIMEZONE } from '../../constants/fatsecret';
import type {
  DeleteFoodEntryResponse,
  DiaryDay,
  EditFoodEntryRequest,
  EditFoodEntryResponse,
  FoodDetail,
  FoodSearchResult,
  LogFoodRequest,
  LogFoodResponse,
  WindowDayStatus,
} from './types';

export const TODAY_REFRESH_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const STORE_WINDOW_CONCURRENCY = 2;
export const MAX_WINDOW_CONCURRENCY = 2;
export const STORE_WINDOW_STAGGER_MS = 300; // 250-400 ms paced start stagger

export const NUTRITION_DAY_STORAGE_PREFIX = '@fithash/nutrition_diary_';
export const NUTRITION_SEARCH_STORAGE_PREFIX = '@fithash/nutrition_search_v1:';
export const NUTRITION_FOOD_STORAGE_PREFIX = '@fithash/nutrition_food_v1:';
export const NUTRITION_ANALYTICS_WINDOW_PREFIX = '@fithash_nutrition_analytics_14d_v2';

interface PersistedDayEnvelope {
  schemaVersion: 2;
  day: DiaryDay;
  lastSyncedAt: number;
  invalidated?: boolean;
}

interface PersistedSearchEnvelope {
  schemaVersion: 1;
  results: FoodSearchResult[];
  cachedAt: number;
}

export interface StoredDiaryDay {
  day: DiaryDay;
  lastSyncedAt: number;
  invalidated?: boolean;
}

export interface GetDayOptions {
  /** Explicitly bypass freshness / past-day immutability (pull-to-refresh). */
  forceRefresh?: boolean;
  signal?: AbortSignal;
  /** Override current timestamp (ms) for deterministic testing. */
  now?: number;
  /** Override local "today" (`YYYY-MM-DD`) for deterministic testing. */
  todayDate?: string;
  /** Optional custom freshness TTL for non-past days (defaults to 5 minutes). */
  ttlMs?: number;
}

export interface GetDayResult {
  day: DiaryDay;
  lastSyncedAt: number;
  fromCache: boolean;
  /** True when a refresh was attempted, failed, and stale cached data was served. */
  stale: boolean;
  /** Underlying error when `stale` is true. */
  error?: unknown;
}

export interface GetDaysWindowOptions {
  /** Number of calendar days ending at `endDate` (inclusive). Defaults to 14. */
  days?: number;
  /** Max concurrent `GET /diary` fetches (capped at 2). Defaults to 2. */
  concurrency?: number;
  /** Delay (ms) staggered between network fetch starts. Defaults to 300 ms. */
  staggerMs?: number;
  /**
   * When true, refreshes today (and retries any missing/uncached days) while
   * keeping fresh past days cached unless `includePastDays` is also true.
   */
  forceRefresh?: boolean;
  /** Only honored with `forceRefresh: true`: also re-fetch cached past days. */
  includePastDays?: boolean;
  /** Optional TTL override for non-past days (defaults to 5 minutes). */
  ttlMs?: number;
  /** Injectable current timestamp (ms). */
  now?: number;
  /** Injectable local "today" (`YYYY-MM-DD`). */
  todayDate?: string;
  /** Already-fetched days keyed by `YYYY-MM-DD` to seed into the store without network calls. */
  prefetchedDays?: Readonly<Record<string, DiaryDay>>;
  signal?: AbortSignal;
}

export interface DaysWindowResult {
  endDate: string;
  dates: string[];
  days: DiaryDay[];
  failedDates: string[];
  /** Per-date distinction between verified logged, verified empty, and unverified/failed days. */
  dayStatusByDate: Record<string, WindowDayStatus>;
  /** Dates for which stale cached data was served after a failed refresh. */
  staleDates: string[];
  /** Per-date `lastSyncedAt` (epoch ms) for every loaded day. */
  syncedAtByDate: Record<string, number>;
  /** Most recent sync timestamp across loaded days, or `null` if no days loaded. */
  lastSyncedAt: number | null;
  /** True if every loaded day came from cache without hitting the network. */
  fromCache: boolean;
  /** True if any refresh failed (serving stale cache or missing days). */
  isOffline: boolean;
}

export interface StoreSearchOptions extends SearchFoodsOptions {
  forceRefresh?: boolean;
  now?: number;
}

export interface StoreFoodOptions extends RequestOptions {
  forceRefresh?: boolean;
}

export interface StoreLogFoodResult {
  log: LogFoodResponse;
  /** Authoritative post-write diary returned by `GET /diary`. */
  day: DiaryDay;
  lastSyncedAt: number;
}

export interface StoreDeleteEntryResult {
  deleted: DeleteFoodEntryResponse;
  day: DiaryDay;
  lastSyncedAt: number;
}

export interface StoreEditEntryResult {
  edit: EditFoodEntryResponse;
  day: DiaryDay;
  lastSyncedAt: number;
}

export interface NutritionStoreOptions {
  todayTtlMs?: number;
  searchTtlMs?: number;
  windowStaggerMs?: number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeZone?: string;
  now?: () => number;
}

export interface NutritionStore {
  /** Primary UI read path: returns cached day, refreshing from GET /diary only when needed. */
  getDay(date: Date | string, options?: GetDayOptions): Promise<GetDayResult>;
  /** Non-network read of a cached day from memory or AsyncStorage. */
  peekCachedDay(date: Date | string): Promise<StoredDiaryDay | null>;
  /** Returns the latest known `lastSyncedAt` epoch ms for `date`, or `null` if uncached. */
  getLastSyncedAt(date: Date | string): Promise<number | null>;
  /** Reads an N-day calendar window ending at `endDate` using the single per-day store. */
  getDaysWindow(endDate?: Date | string, options?: GetDaysWindowOptions): Promise<DaysWindowResult>;
  /** Non-network warm read of cached days within an N-day window ending at `endDate`. */
  readCachedWindow(
    endDate: Date | string,
    options?: { days?: number; now?: number; todayDate?: string; ttlMs?: number; requireEndDate?: boolean }
  ): Promise<DaysWindowResult | null>;
  /** Stores an authoritative `GET /diary` response and marks it fresh. */
  storeDiaryTruth(day: DiaryDay, now?: number, todayDate?: string): Promise<StoredDiaryDay>;
  /** Marks a cached day as invalidated AND invalidates any cached analytics windows. */
  invalidateDay(date: Date | string): Promise<void>;
  /** Clears any persisted analytics window snapshots and bumps invalidation version. */
  invalidateAnalyticsWindows(): Promise<void>;
  /** Monotonic counter incremented whenever a day or analytics window is invalidated. */
  getAnalyticsCacheVersion(): number;
  /** Write-through log: `POST /log` -> invalidate -> authoritative `GET /diary` -> cache fresh. */
  logFood(request: LogFoodRequest, options?: RequestOptions & { now?: number }): Promise<StoreLogFoodResult>;
  /** Write-through delete: `DELETE /diary/:id` -> invalidate -> authoritative `GET /diary` -> cache fresh. */
  deleteFoodEntry(
    entryId: string,
    date: Date | string,
    options?: RequestOptions & { now?: number }
  ): Promise<StoreDeleteEntryResult>;
  /** Write-through edit: `food_entry.edit` (or safe create-verify-delete) -> invalidate -> authoritative `GET /diary` -> cache fresh. */
  editFoodEntry(
    request: EditFoodEntryRequest,
    options?: RequestOptions & { now?: number }
  ): Promise<StoreEditEntryResult>;
  /** Search foods with 24h AsyncStorage cache keyed by normalized query + limit. */
  searchFoods(query: string, options?: StoreSearchOptions): Promise<FoodSearchResult[]>;
  /** Get food detail & servings with permanent memory + AsyncStorage cache. */
  getFood(foodId: string, options?: StoreFoodOptions): Promise<FoodDetail>;
  /** Non-network read of cached food detail (memory or AsyncStorage), or `null`. */
  peekCachedFood(foodId: string): Promise<FoodDetail | null>;
  /** Returns a `FatSecretClient`-compatible adapter whose `searchFoods` and `getFood` read through this store. */
  asCachedClient(): FatSecretClient;
  /** Clears only in-memory maps (AsyncStorage remains intact; useful for cold-start tests). */
  clearMemoryCache(): void;
}

// --- Pure Key & Envelope Helpers ---

export function getDayStorageKey(date: string): string {
  return `${NUTRITION_DAY_STORAGE_PREFIX}${formatLocalDate(date)}`;
}

export function normalizeSearchCacheKey(
  query: string,
  limit?: number,
  skipAlias?: boolean
): string {
  const normalizedQuery = foldTurkishDiacritics(query).trim();
  const limitPart =
    typeof limit === 'number' && Number.isInteger(limit) && limit > 0
      ? String(limit)
      : 'default';
  const aliasPart = skipAlias ? ':raw' : '';
  return `${NUTRITION_SEARCH_STORAGE_PREFIX}${normalizedQuery}::${limitPart}${aliasPart}`;
}

export function getFoodStorageKey(foodId: string): string {
  return `${NUTRITION_FOOD_STORAGE_PREFIX}${foodId.trim()}`;
}

function isValidDiaryDay(value: unknown, expectedDate: string): value is DiaryDay {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<DiaryDay>;
  return (
    candidate.date === expectedDate &&
    Array.isArray(candidate.entries) &&
    candidate.totals !== undefined &&
    typeof candidate.totals === 'object'
  );
}

function parseDayEnvelope(raw: string | null, expectedDate: string): StoredDiaryDay | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDayEnvelope> & Partial<DiaryDay>;
    if (!parsed || typeof parsed !== 'object') return null;

    // Schema v2 envelope
    if (
      parsed.schemaVersion === 2 &&
      isValidDiaryDay(parsed.day, expectedDate) &&
      typeof parsed.lastSyncedAt === 'number' &&
      Number.isFinite(parsed.lastSyncedAt)
    ) {
      return {
        day: parsed.day,
        lastSyncedAt: parsed.lastSyncedAt,
        ...(parsed.invalidated ? { invalidated: true } : {}),
      };
    }

    // Legacy raw `DiaryDay` written before nutritionStore v2
    if (isValidDiaryDay(parsed, expectedDate)) {
      return {
        day: parsed,
        lastSyncedAt: 0,
      };
    }

    return null;
  } catch {
    return null;
  }
}

function parseSearchEnvelope(raw: string | null): { results: FoodSearchResult[]; cachedAt: number } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSearchEnvelope>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.results) ||
      typeof parsed.cachedAt !== 'number' ||
      !Number.isFinite(parsed.cachedAt)
    ) {
      return null;
    }
    return {
      results: parsed.results,
      cachedAt: parsed.cachedAt,
    };
  } catch {
    return null;
  }
}

function parseFoodDetail(raw: string | null, expectedFoodId: string): FoodDetail | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FoodDetail>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.foodId !== expectedFoodId ||
      !Array.isArray(parsed.servings)
    ) {
      return null;
    }
    return parsed as FoodDetail;
  } catch {
    return null;
  }
}

function getWindowDates(endDate: string, days: number): string[] {
  const safeDays = Math.max(1, Math.floor(days));
  const canonicalEnd = formatLocalDate(endDate);
  const endEpoch = dateToEpochDay(canonicalEnd);
  const dates: string[] = [];
  for (let offset = safeDays - 1; offset >= 0; offset--) {
    dates.push(epochDayToDate(endEpoch - offset));
  }
  return dates;
}

function defaultStoreSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      new FatSecretClientError('TIMEOUT', 'FatSecret isteği iptal edildi.')
    );
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new FatSecretClientError('TIMEOUT', 'FatSecret isteği iptal edildi.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function loop(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => loop()));
  return results;
}

/**
 * Low-level AsyncStorage readers/writers shared with `logQueue.ts` so there is
 * strictly ONE persisted diary cache format across the entire app.
 */
export async function readPersistedDiaryEnvelope(date: string): Promise<StoredDiaryDay | null> {
  const canonical = formatLocalDate(date);
  try {
    const raw = await AsyncStorage.getItem(getDayStorageKey(canonical));
    return parseDayEnvelope(raw, canonical);
  } catch {
    return null;
  }
}

export async function writePersistedDiaryEnvelope(
  day: DiaryDay,
  lastSyncedAt: number = Date.now(),
  invalidated = false
): Promise<StoredDiaryDay> {
  const canonical = formatLocalDate(day.date);
  const normalizedDay: DiaryDay = day.date === canonical ? day : { ...day, date: canonical };
  const envelope: PersistedDayEnvelope = {
    schemaVersion: 2,
    day: normalizedDay,
    lastSyncedAt,
    ...(invalidated ? { invalidated: true } : {}),
  };
  try {
    await AsyncStorage.setItem(getDayStorageKey(canonical), JSON.stringify(envelope));
  } catch {
    // Non-fatal persistence error; in-memory store still holds truth.
  }
  return {
    day: normalizedDay,
    lastSyncedAt,
    ...(invalidated ? { invalidated: true } : {}),
  };
}

// --- Store Factory ---

export function createNutritionStore(
  client: FatSecretClient,
  options: NutritionStoreOptions = {}
): NutritionStore {
  const defaultTodayTtlMs = options.todayTtlMs ?? TODAY_REFRESH_TTL_MS;
  const searchTtlMs = options.searchTtlMs ?? SEARCH_CACHE_TTL_MS;
  const defaultWindowStaggerMs = options.windowStaggerMs ?? STORE_WINDOW_STAGGER_MS;
  const sleepFn = options.sleepFn ?? defaultStoreSleep;
  const timeZone = options.timeZone ?? FATSECRET_TIMEZONE;
  const clock = options.now ?? (() => Date.now());

  const dayMap = new Map<string, StoredDiaryDay>();
  const inFlightDayRequests = new Map<string, Promise<GetDayResult>>();
  const searchMap = new Map<string, { results: FoodSearchResult[]; cachedAt: number }>();
  const foodMap = new Map<string, FoodDetail>();
  let analyticsCacheVersion = 0;

  function resolveNow(override?: number): number {
    return override !== undefined && Number.isFinite(override) ? override : clock();
  }

  function resolveToday(nowMs: number, override?: string): string {
    return override
      ? formatLocalDate(override, timeZone)
      : getTodayDateString(new Date(nowMs), timeZone);
  }

  function isPastCalendarDay(canonicalDate: string, todayDate: string): boolean {
    return dateToEpochDay(canonicalDate, timeZone) < dateToEpochDay(todayDate, timeZone);
  }

  async function peekCachedDay(date: Date | string): Promise<StoredDiaryDay | null> {
    const canonical = formatLocalDate(date, timeZone);
    const inMemory = dayMap.get(canonical);
    if (inMemory) return inMemory;

    const persisted = await readPersistedDiaryEnvelope(canonical);
    if (persisted) {
      dayMap.set(canonical, persisted);
    }
    return persisted;
  }

  async function storeDiaryTruth(
    day: DiaryDay,
    nowOverride?: number,
    todayOverride?: string
  ): Promise<StoredDiaryDay> {
    const nowMs = resolveNow(nowOverride);
    const todayDate = resolveToday(nowMs, todayOverride);
    const canonical = formatLocalDate(day.date, timeZone);
    const normalizedDay: DiaryDay = {
      ...day,
      date: canonical,
      verificationStatus: day.verificationStatus ?? 'verified',
    };

    // Never persist an unverified day into cache.
    if (normalizedDay.verificationStatus === 'unverified') {
      return {
        day: normalizedDay,
        lastSyncedAt: 0,
      };
    }

    // Never persist a 0-entry past day as final (prevents empty-day cache poisoning).
    if (isPastCalendarDay(canonical, todayDate) && normalizedDay.entries.length === 0) {
      dayMap.delete(canonical);
      try {
        await AsyncStorage.removeItem(getDayStorageKey(canonical));
      } catch {
        // Non-fatal cleanup error.
      }
      return {
        day: normalizedDay,
        lastSyncedAt: nowMs,
      };
    }

    const stored = await writePersistedDiaryEnvelope(normalizedDay, nowMs, false);
    dayMap.set(stored.day.date, stored);
    return stored;
  }

  async function invalidateAnalyticsWindows(): Promise<void> {
    analyticsCacheVersion += 1;
    try {
      const allKeys = await AsyncStorage.getAllKeys();
      const analyticsKeys = allKeys.filter(k =>
        k.startsWith(NUTRITION_ANALYTICS_WINDOW_PREFIX)
      );
      if (analyticsKeys.length > 0) {
        await AsyncStorage.multiRemove(analyticsKeys);
      }
    } catch {
      // Non-fatal cleanup error.
    }
  }

  function getAnalyticsCacheVersion(): number {
    return analyticsCacheVersion;
  }

  async function invalidateDay(date: Date | string): Promise<void> {
    const canonical = formatLocalDate(date, timeZone);
    await invalidateAnalyticsWindows();
    const existing = await peekCachedDay(canonical);
    if (!existing) return;
    const invalidatedRecord: StoredDiaryDay = {
      day: existing.day,
      lastSyncedAt: existing.lastSyncedAt,
      invalidated: true,
    };
    dayMap.set(canonical, invalidatedRecord);
    await writePersistedDiaryEnvelope(existing.day, existing.lastSyncedAt, true);
  }

  /**
   * Returns true ONLY when a cached day can be trusted without re-fetching:
   * - Never invalidated, never unverified, and `lastSyncedAt > 0`.
   * - Past days: must have > 0 entries AND `lastSyncedAt >= endOfLocalDayMs(date)`.
   *   A past day synced mid-day (before local midnight) or with 0 entries is NEVER
   *   treated as final/fresh.
   * - Today / future days: within `ttlMs` (default 5 minutes).
   */
  function isCachedDayFresh(
    cached: StoredDiaryDay,
    canonicalDate: string,
    todayDate: string,
    nowMs: number,
    ttlMs: number
  ): boolean {
    if (cached.invalidated) return false;
    if (cached.lastSyncedAt <= 0) return false;
    if (cached.day.verificationStatus === 'unverified') return false;

    if (isPastCalendarDay(canonicalDate, todayDate)) {
      if (cached.day.entries.length === 0) {
        return false;
      }
      const endOfDayMs = getEndOfLocalDayMs(canonicalDate, timeZone);
      return cached.lastSyncedAt >= endOfDayMs;
    }

    const age = nowMs - cached.lastSyncedAt;
    return age >= 0 && age < ttlMs;
  }

  function isUsableStaleFallback(
    cached: StoredDiaryDay | null,
    canonicalDate: string,
    todayDate: string
  ): cached is StoredDiaryDay {
    if (!cached) return false;
    if (cached.day.verificationStatus === 'unverified') return false;
    // Never mask a failed fetch with a poisoned 0-entry past-day cache record.
    if (isPastCalendarDay(canonicalDate, todayDate) && cached.day.entries.length === 0) {
      return false;
    }
    return true;
  }

  async function getDay(date: Date | string, reqOptions: GetDayOptions = {}): Promise<GetDayResult> {
    const canonical = formatLocalDate(date, timeZone);
    const nowMs = resolveNow(reqOptions.now);
    const todayDate = resolveToday(nowMs, reqOptions.todayDate);
    const ttlMs = reqOptions.ttlMs ?? defaultTodayTtlMs;
    const forceRefresh = reqOptions.forceRefresh === true;

    const cached = await peekCachedDay(canonical);

    if (!forceRefresh && cached && isCachedDayFresh(cached, canonical, todayDate, nowMs, ttlMs)) {
      return {
        day: cached.day,
        lastSyncedAt: cached.lastSyncedAt,
        fromCache: true,
        stale: false,
      };
    }

    const inFlightKey = `${canonical}:${forceRefresh ? 'force' : 'normal'}`;
    const existingPromise = inFlightDayRequests.get(inFlightKey);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async (): Promise<GetDayResult> => {
      try {
        const freshDay = await client.getDiary(canonical, { signal: reqOptions.signal });
        const stored = await storeDiaryTruth(freshDay, nowMs, todayDate);
        return {
          day: stored.day,
          lastSyncedAt: stored.lastSyncedAt,
          fromCache: false,
          stale: false,
        };
      } catch (err) {
        if (isUsableStaleFallback(cached, canonical, todayDate)) {
          return {
            day: cached.day,
            lastSyncedAt: cached.lastSyncedAt,
            fromCache: true,
            stale: true,
            error: err,
          };
        }
        throw err;
      } finally {
        inFlightDayRequests.delete(inFlightKey);
      }
    })();

    inFlightDayRequests.set(inFlightKey, promise);
    return promise;
  }

  async function getLastSyncedAt(date: Date | string): Promise<number | null> {
    const cached = await peekCachedDay(date);
    if (!cached || cached.lastSyncedAt <= 0) return null;
    return cached.lastSyncedAt;
  }

  async function readCachedWindow(
    endDate: Date | string,
    opts: {
      days?: number;
      now?: number;
      todayDate?: string;
      ttlMs?: number;
      requireEndDate?: boolean;
    } = {}
  ): Promise<DaysWindowResult | null> {
    const canonicalEnd = formatLocalDate(endDate, timeZone);
    const daysCount = Math.max(1, Math.floor(opts.days ?? 14));
    const nowMs = resolveNow(opts.now);
    const todayDate = resolveToday(nowMs, opts.todayDate);
    const ttlMs = opts.ttlMs;
    const dates = getWindowDates(canonicalEnd, daysCount);

    const days: DiaryDay[] = [];
    const failedDates: string[] = [];
    const dayStatusByDate: Record<string, WindowDayStatus> = {};
    const syncedAtByDate: Record<string, number> = {};
    let latestSync: number | null = null;

    for (const d of dates) {
      const cached = await peekCachedDay(d);
      if (!cached || cached.invalidated || cached.day.verificationStatus === 'unverified') {
        failedDates.push(d);
        dayStatusByDate[d] = 'unverified';
        continue;
      }
      if (isPastCalendarDay(d, todayDate)) {
        const endOfDayMs = getEndOfLocalDayMs(d, timeZone);
        if (cached.day.entries.length === 0 || cached.lastSyncedAt < endOfDayMs) {
          failedDates.push(d);
          dayStatusByDate[d] = 'unverified';
          continue;
        }
      }
      if (ttlMs !== undefined && !isCachedDayFresh(cached, d, todayDate, nowMs, ttlMs)) {
        failedDates.push(d);
        dayStatusByDate[d] = 'unverified';
        continue;
      }
      days.push(cached.day);
      dayStatusByDate[d] =
        cached.day.entries.length > 0 ? 'verified_logged' : 'verified_empty';
      if (cached.lastSyncedAt > 0) {
        syncedAtByDate[d] = cached.lastSyncedAt;
        if (latestSync === null || cached.lastSyncedAt > latestSync) {
          latestSync = cached.lastSyncedAt;
        }
      }
    }

    if (days.length === 0) return null;
    if (opts.requireEndDate && !days.some(d => d.date === canonicalEnd)) {
      return null;
    }

    return {
      endDate: canonicalEnd,
      dates,
      days,
      failedDates,
      dayStatusByDate,
      staleDates: [],
      syncedAtByDate,
      lastSyncedAt: latestSync,
      fromCache: true,
      isOffline: false,
    };
  }

  async function getDaysWindow(
    endDateInput?: Date | string,
    opts: GetDaysWindowOptions = {}
  ): Promise<DaysWindowResult> {
    const nowMs = resolveNow(opts.now);
    const todayDate = resolveToday(nowMs, opts.todayDate);
    const canonicalEnd = endDateInput ? formatLocalDate(endDateInput, timeZone) : todayDate;
    const daysCount = Math.max(1, Math.floor(opts.days ?? 14));
    const requestedConcurrency = Math.floor(opts.concurrency ?? STORE_WINDOW_CONCURRENCY) || 1;
    const concurrency = Math.max(1, Math.min(MAX_WINDOW_CONCURRENCY, requestedConcurrency));
    const staggerMs = Math.max(0, opts.staggerMs ?? defaultWindowStaggerMs);
    const ttlMs = opts.ttlMs ?? defaultTodayTtlMs;
    const forceRefresh = opts.forceRefresh === true;
    const includePastDays = opts.includePastDays === true;
    const prefetched = opts.prefetchedDays;

    const dates = getWindowDates(canonicalEnd, daysCount);

    let networkSlotCount = 0;
    let lastNetworkLaunchWallMs = 0;

    async function paceNetworkLaunch(): Promise<void> {
      if (staggerMs <= 0) return;
      const slotIndex = networkSlotCount++;
      if (slotIndex === 0) {
        lastNetworkLaunchWallMs = Date.now();
        return;
      }
      const wallNow = Date.now();
      const targetWallMs = Math.max(wallNow, lastNetworkLaunchWallMs + staggerMs);
      lastNetworkLaunchWallMs = targetWallMs;
      const waitMs = targetWallMs - wallNow;
      if (waitMs > 0) {
        await sleepFn(waitMs, opts.signal);
      }
    }

    type Outcome =
      | { ok: true; date: string; result: GetDayResult }
      | { ok: false; date: string };

    const outcomes = await runWithConcurrency<string, Outcome>(dates, concurrency, async d => {
      if (prefetched && prefetched[d]) {
        const stored = await storeDiaryTruth(prefetched[d], nowMs, todayDate);
        return {
          ok: true,
          date: d,
          result: {
            day: stored.day,
            lastSyncedAt: stored.lastSyncedAt,
            fromCache: false,
            stale: false,
          },
        };
      }

      const isPast = isPastCalendarDay(d, todayDate);
      // Past days stay cached on routine refresh unless `includePastDays` is explicitly true.
      // Missing, invalidated, 0-entry, or pre-end-of-day past days are NOT fresh and are fetched.
      const shouldForceThisDay = forceRefresh && (!isPast || includePastDays);

      const cached = await peekCachedDay(d);
      const isWarmHit =
        !shouldForceThisDay &&
        cached !== null &&
        isCachedDayFresh(cached, d, todayDate, nowMs, ttlMs);

      if (isWarmHit && cached) {
        return {
          ok: true,
          date: d,
          result: {
            day: cached.day,
            lastSyncedAt: cached.lastSyncedAt,
            fromCache: true,
            stale: false,
          },
        };
      }

      try {
        await paceNetworkLaunch();
        const result = await getDay(d, {
          forceRefresh: shouldForceThisDay,
          now: nowMs,
          todayDate,
          ttlMs,
          signal: opts.signal,
        });
        return { ok: true, date: d, result };
      } catch {
        return { ok: false, date: d };
      }
    });

    const loadedDays: DiaryDay[] = [];
    const failedDates: string[] = [];
    const staleDates: string[] = [];
    const dayStatusByDate: Record<string, WindowDayStatus> = {};
    const syncedAtByDate: Record<string, number> = {};
    let latestSync: number | null = null;
    let anyNetworkFetch = false;

    for (const outcome of outcomes) {
      if (outcome.ok) {
        loadedDays.push(outcome.result.day);
        dayStatusByDate[outcome.date] =
          outcome.result.day.entries.length > 0 ? 'verified_logged' : 'verified_empty';
        if (!outcome.result.fromCache) {
          anyNetworkFetch = true;
        }
        if (outcome.result.stale) {
          staleDates.push(outcome.date);
        }
        if (outcome.result.lastSyncedAt > 0) {
          syncedAtByDate[outcome.date] = outcome.result.lastSyncedAt;
          if (latestSync === null || outcome.result.lastSyncedAt > latestSync) {
            latestSync = outcome.result.lastSyncedAt;
          }
        }
      } else {
        failedDates.push(outcome.date);
        dayStatusByDate[outcome.date] = 'unverified';
      }
    }

    const allFromCache = loadedDays.length > 0 && !anyNetworkFetch;

    return {
      endDate: canonicalEnd,
      dates,
      days: loadedDays,
      failedDates,
      dayStatusByDate,
      staleDates,
      syncedAtByDate,
      lastSyncedAt: latestSync,
      fromCache: allFromCache,
      isOffline: staleDates.length > 0 || failedDates.length > 0,
    };
  }

  async function logFood(
    request: LogFoodRequest,
    reqOptions: RequestOptions & { now?: number } = {}
  ): Promise<StoreLogFoodResult> {
    const canonicalDate = formatLocalDate(request.date, timeZone);
    // 1. Write to FatSecret. Never insert an optimistic copy into the cache.
    const log = await client.logFood(
      { ...request, date: canonicalDate },
      { signal: reqOptions.signal }
    );

    // 2. Invalidate cached day immediately so even if follow-up GET /diary fails,
    //    subsequent reads will not trust pre-write data.
    await invalidateDay(canonicalDate);

    // 3. Re-read authoritative GET /diary and store it as fresh truth.
    const freshDay = await client.getDiary(canonicalDate, { signal: reqOptions.signal });
    const stored = await storeDiaryTruth(freshDay, reqOptions.now);

    return {
      log,
      day: stored.day,
      lastSyncedAt: stored.lastSyncedAt,
    };
  }

  async function deleteFoodEntry(
    entryId: string,
    date: Date | string,
    reqOptions: RequestOptions & { now?: number } = {}
  ): Promise<StoreDeleteEntryResult> {
    const canonicalDate = formatLocalDate(date, timeZone);
    const deleted = await client.deleteFoodEntry(entryId, { signal: reqOptions.signal });
    await invalidateDay(canonicalDate);
    const freshDay = await client.getDiary(canonicalDate, { signal: reqOptions.signal });
    const stored = await storeDiaryTruth(freshDay, reqOptions.now);
    return {
      deleted,
      day: stored.day,
      lastSyncedAt: stored.lastSyncedAt,
    };
  }

  async function editFoodEntry(
    request: EditFoodEntryRequest,
    reqOptions: RequestOptions & { now?: number } = {}
  ): Promise<StoreEditEntryResult> {
    const canonicalDate = formatLocalDate(request.date, timeZone);
    const canonicalRequest: EditFoodEntryRequest = {
      ...request,
      date: canonicalDate,
    };

    let edit: EditFoodEntryResponse;
    if (typeof client.editFoodEntry === 'function') {
      edit = await client.editFoodEntry(canonicalRequest, { signal: reqOptions.signal });
    } else {
      // Safe fallback when a custom client omits editFoodEntry: create -> verify -> delete
      const created = await client.logFood(
        {
          date: canonicalDate,
          meal: canonicalRequest.meal,
          foodId: canonicalRequest.foodId,
          servingId: canonicalRequest.servingId,
          grams: canonicalRequest.grams,
          ml: canonicalRequest.ml,
          numberOfUnits: canonicalRequest.numberOfUnits,
          entryName: canonicalRequest.entryName,
        },
        { signal: reqOptions.signal }
      );
      const verified = await client.getDiary(canonicalDate, { signal: reqOptions.signal });
      if (!verified.entries.some(e => e.entryId === created.entryId)) {
        throw new FatSecretClientError(
          'INVALID_RESPONSE',
          'Yeni kay\u0131t g\u00fcnl\u00fckte do\u011frulanamad\u0131\u011f\u0131 i\u00e7in eski kay\u0131t korunuyor.'
        );
      }
      await client.deleteFoodEntry(canonicalRequest.entryId, { signal: reqOptions.signal });
      edit = {
        ...created,
        previousEntryId: canonicalRequest.entryId,
        strategy: 'create_then_delete',
      };
    }

    await invalidateDay(canonicalDate);
    const freshDay = await client.getDiary(canonicalDate, { signal: reqOptions.signal });
    const stored = await storeDiaryTruth(freshDay, reqOptions.now);
    return {
      edit,
      day: stored.day,
      lastSyncedAt: stored.lastSyncedAt,
    };
  }

  async function searchFoods(
    query: string,
    searchOptions: StoreSearchOptions = {}
  ): Promise<FoodSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const nowMs = resolveNow(searchOptions.now);
    const cacheKey = normalizeSearchCacheKey(
      trimmed,
      searchOptions.maxResults,
      searchOptions.skipAlias
    );

    if (!searchOptions.forceRefresh) {
      let cached = searchMap.get(cacheKey);
      if (!cached) {
        try {
          const raw = await AsyncStorage.getItem(cacheKey);
          const parsed = parseSearchEnvelope(raw);
          if (parsed) {
            cached = parsed;
            searchMap.set(cacheKey, parsed);
          }
        } catch {
          // Ignore AsyncStorage read failure
        }
      }

      if (cached) {
        const age = nowMs - cached.cachedAt;
        if (age >= 0 && age < searchTtlMs) {
          return cached.results;
        }
      }
    }

    const results = await client.searchFoods(trimmed, searchOptions);
    const entry = { results, cachedAt: nowMs };
    searchMap.set(cacheKey, entry);

    const envelope: PersistedSearchEnvelope = {
      schemaVersion: 1,
      results,
      cachedAt: nowMs,
    };
    try {
      await AsyncStorage.setItem(cacheKey, JSON.stringify(envelope));
    } catch {
      // Non-fatal persistence error
    }

    return results;
  }

  async function getFood(
    foodId: string,
    foodOptions: StoreFoodOptions = {}
  ): Promise<FoodDetail> {
    const trimmedId = foodId.trim();
    if (!trimmedId) {
      return client.getFood(foodId, foodOptions);
    }

    if (!foodOptions.forceRefresh) {
      const inMemory = foodMap.get(trimmedId);
      if (inMemory) return inMemory;

      try {
        const raw = await AsyncStorage.getItem(getFoodStorageKey(trimmedId));
        const parsed = parseFoodDetail(raw, trimmedId);
        if (parsed) {
          foodMap.set(trimmedId, parsed);
          return parsed;
        }
      } catch {
        // Ignore AsyncStorage read failure
      }
    }

    const detail = await client.getFood(trimmedId, foodOptions);
    foodMap.set(trimmedId, detail);

    try {
      await AsyncStorage.setItem(getFoodStorageKey(trimmedId), JSON.stringify(detail));
    } catch {
      // Non-fatal persistence error
    }

    return detail;
  }

  async function peekCachedFood(foodId: string): Promise<FoodDetail | null> {
    const trimmedId = (foodId ?? '').trim();
    if (!trimmedId) return null;

    const inMemory = foodMap.get(trimmedId);
    if (inMemory) return inMemory;

    try {
      const raw = await AsyncStorage.getItem(getFoodStorageKey(trimmedId));
      const parsed = parseFoodDetail(raw, trimmedId);
      if (parsed) {
        foodMap.set(trimmedId, parsed);
        return parsed;
      }
    } catch {
      // Ignore AsyncStorage read failure
    }
    return null;
  }

  function asCachedClient(): FatSecretClient {
    return {
      baseUrl: client.baseUrl,
      resolveQuery: (q, overrideAliases) => client.resolveQuery(q, overrideAliases),
      getDiary: async (d, opts) => {
        const res = await getDay(d ?? resolveToday(clock()), { signal: opts?.signal });
        return res.day;
      },
      searchFoods: (q, opts) => searchFoods(q, opts),
      getFood: (id, opts) => getFood(id, opts),
      logFood: (req, opts) => client.logFood(req, opts),
      deleteFoodEntry: (entryId, opts) => client.deleteFoodEntry(entryId, opts),
      ...(client.editFoodEntry ? { editFoodEntry: (req, opts) => client.editFoodEntry!(req, opts) } : {}),
    };
  }

  function clearMemoryCache(): void {
    dayMap.clear();
    inFlightDayRequests.clear();
    searchMap.clear();
    foodMap.clear();
  }

  return {
    getDay,
    peekCachedDay,
    getLastSyncedAt,
    getDaysWindow,
    readCachedWindow,
    storeDiaryTruth,
    invalidateDay,
    invalidateAnalyticsWindows,
    getAnalyticsCacheVersion,
    logFood,
    deleteFoodEntry,
    editFoodEntry,
    searchFoods,
    getFood,
    peekCachedFood,
    asCachedClient,
    clearMemoryCache,
  };
}

export const nutritionStore: NutritionStore = createNutritionStore(fatSecretClient);

const storeByClient = new WeakMap<FatSecretClient, NutritionStore>();
storeByClient.set(fatSecretClient, nutritionStore);

/**
 * Returns the canonical `NutritionStore` bound to `client` (reusing the default
 * singleton when `client === fatSecretClient`).
 */
export function getNutritionStoreForClient(client: FatSecretClient): NutritionStore {
  const existing = storeByClient.get(client);
  if (existing) return existing;
  const created = createNutritionStore(client);
  storeByClient.set(client, created);
  return created;
}
