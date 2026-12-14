/**
 * Pure aggregation helpers + bounded-concurrency nutrition window helpers
 * backed by the unified `nutritionStore` per-day cache (one cache, not two).
 *
 * Kept UI-free so all rolling averages, macro splits, threshold states,
 * top foods, concurrency bounds, and cache rules are unit-testable without rendering.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { getActiveLocaleTag, pick } from '../../i18n/core';
import type { FatSecretClient } from './client';
import {
  dateToEpochDay,
  epochDayToDate,
  formatLocalDate,
  getEndOfLocalDayMs,
  getTodayDateString,
} from './date';
import {
  MAX_WINDOW_CONCURRENCY,
  STORE_WINDOW_CONCURRENCY,
  STORE_WINDOW_STAGGER_MS,
  createNutritionStore,
  getDayStorageKey,
  getNutritionStoreForClient,
  readPersistedDiaryEnvelope,
} from './store';
import type { DiaryDay, WindowDayStatus } from './types';

export const ANALYTICS_WINDOW_DAYS = 14;
export const ROLLING_WINDOW_DAYS = 7;
export const ANALYTICS_FETCH_CONCURRENCY = STORE_WINDOW_CONCURRENCY;
export const ANALYTICS_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const ANALYTICS_CACHE_KEY_PREFIX = '@fithash_nutrition_analytics_14d_v2';

export const DEFAULT_DAILY_KCAL_TARGET = 1600;
export const MIN_PROTEIN_G_PER_KG = 1.2;
export const FIBRE_TARGET_G = 30;
export const FIBRE_AMBER_MIN_G = 20;
export const SODIUM_TARGET_MG = 2300;
export const SODIUM_AMBER_MAX_MG = 3000;
export const TOP_FOODS_LIMIT = 5;

export type ThresholdStatus = 'green' | 'amber' | 'red' | 'none';

export interface NutritionWindowResult {
  /** End date of the window (`YYYY-MM-DD`, local Europe/Istanbul calendar day). */
  endDate: string;
  /** Requested calendar dates in chronological order (oldest -> newest). */
  dates: string[];
  /** Successfully fetched `DiaryDay` payloads in chronological order. */
  days: DiaryDay[];
  /** Calendar dates whose `GET /diary?date=` request failed / could not be verified. */
  failedDates: string[];
  /** Per-date verification status distinguishing empty days from unverified days. */
  dayStatusByDate?: Record<string, WindowDayStatus>;
  /** Epoch milliseconds when this window was fetched. */
  fetchedAt: number;
  /** True when returned from cache without network calls. */
  fromCache: boolean;
  /** Dates served from stale cache after a refresh error. */
  staleDates?: string[];
  /** True when offline fallback or failed dates occurred. */
  isOffline?: boolean;
}

export interface FetchNutritionWindowOptions {
  /** End date (`YYYY-MM-DD`). Defaults to today in `Europe/Istanbul`. */
  endDate?: string;
  /** Number of calendar days ending at `endDate` (inclusive). Defaults to 14. */
  days?: number;
  /** Maximum concurrent `GET /diary?date=` requests (capped at 2). Defaults to 2. */
  concurrency?: number;
  /** Delay (ms) staggered between network starts. Defaults to 300 ms. */
  staggerMs?: number;
  /** Cache TTL in milliseconds. Defaults to 30 minutes. */
  ttlMs?: number;
  /** Bypass cache and refetch. Defaults to false. */
  forceRefresh?: boolean;
  /** Only honored with `forceRefresh: true`: also re-fetch cached past days. */
  includePastDays?: boolean;
  /** Injectable current timestamp (ms) for deterministic TTL tests. */
  now?: number;
  /** Injectable local "today" (`YYYY-MM-DD`). */
  todayDate?: string;
  /** Already-fetched days keyed by `YYYY-MM-DD` to avoid redundant calls. */
  prefetchedDays?: Readonly<Record<string, DiaryDay>>;
  signal?: AbortSignal;
}

export interface RollingKcalPoint {
  date: string;
  /** Daily kcal if day was loaded and had logged data, otherwise `null`. */
  dailyKcal: number | null;
  /** Trailing 7-day rolling average kcal ending on `date`, or `null` if no logged days in window. */
  rollingAvgKcal: number | null;
  /** Count of logged days contributing to this rolling point. */
  sampleDays: number;
}

export interface MacroSplitSummary {
  avgProteinG: number;
  avgCarbsG: number;
  avgFatG: number;
  /** Share of energy (0..100) from protein (4 kcal/g). */
  proteinPct: number;
  /** Share of energy (0..100) from carbohydrates (4 kcal/g). */
  carbsPct: number;
  /** Share of energy (0..100) from fat (9 kcal/g). */
  fatPct: number;
  hasData: boolean;
  /** Average daily protein in g/kg when bodyweight is available, otherwise `null`. */
  proteinPerKg: number | null;
  /** True only when bodyweight is available AND average protein is below 1.2 g/kg. */
  isProteinLow: boolean;
}

export interface ThresholdMetricSummary {
  avg: number | null;
  target: number;
  unit: 'g' | 'mg';
  status: ThresholdStatus;
  sampleDays: number;
}

export interface TopFoodItem {
  key: string;
  name: string;
  /** Number of distinct calendar days the food was eaten in the window. */
  daysEaten: number;
  /** Total diary entry count across those days (tie-breaker). */
  totalEntries: number;
}

export interface NutritionAnalyticsOptions {
  /** Overridable daily calorie target (default 1600 kcal). */
  dailyKcalTarget?: number;
  /** Latest stored bodyweight in kg; if absent/invalid, protein g/kg flag is omitted. */
  bodyWeightKg?: number;
  /** Max items in "En sık yenenler" (default 5). */
  topFoodsLimit?: number;
  /** Rolling average window length in days (default 7). */
  rollingDays?: number;
  /** Overridable fibre target in g (default 30 g). */
  fibreTargetG?: number;
  /** Overridable sodium ceiling in mg (default 2300 mg). */
  sodiumTargetMg?: number;
  /** Local "today" (`YYYY-MM-DD`) used to exclude an incomplete today from 7-day averages. */
  todayDate?: string;
  /** When true (default), excludes `todayDate` from 7-day rolling averages when prior completed days exist. */
  excludeIncompleteToday?: boolean;
}

export interface NutritionAnalyticsSummary {
  endDate: string;
  totalDays: number;
  loadedDays: number;
  missingDays: number;
  loggedDaysIn14d: number;
  loggedDaysIn7d: number;
  dailyKcalTarget: number;
  /** Chronological rolling average points across the 14-day window for the sparkline. */
  trend: RollingKcalPoint[];
  /** Current 7-day rolling average kcal (rightmost completed point), or `null` if no logged days. */
  currentAvgKcal: number | null;
  /** `currentAvgKcal - dailyKcalTarget`, or `null` when `currentAvgKcal` is `null`. */
  kcalDeltaFromTarget: number | null;
  /** True when an incomplete today was excluded from the 7-day averages. */
  excludedIncompleteToday: boolean;
  macros7d: MacroSplitSummary;
  fibre7d: ThresholdMetricSummary;
  sodium7d: ThresholdMetricSummary;
  topFoods: TopFoodItem[];
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isLoggedDay(day: DiaryDay | undefined): day is DiaryDay {
  if (!day) return false;
  if (day.verificationStatus === 'unverified') return false;
  return day.entries.length > 0 || day.totals.calories > 0;
}

/**
 * Formats Turkish possessive suffix for an integer count (e.g. 1 -> "1'i", 2 -> "2'si", 3 -> "3'ü").
 */
export function formatTurkishCountPossessive(count: number): string {
  const n = Math.max(0, Math.floor(count));
  const lastDigit = n % 10;
  if (lastDigit !== 0) {
    switch (lastDigit) {
      case 1:
      case 5:
      case 8:
        return `${n}'i`;
      case 2:
      case 7:
        return `${n}'si`;
      case 3:
      case 4:
        return `${n}'ü`;
      case 6:
        return `${n}'sı`;
      case 9:
        return `${n}'u`;
      default:
        return `${n}'i`;
    }
  }
  const lastTwo = n % 100;
  if (lastTwo === 10 || lastTwo === 30) return `${n}'u`;
  if (lastTwo === 20 || lastTwo === 50) return `${n}'si`;
  if (lastTwo === 70 || lastTwo === 80) return `${n}'i`;
  return `${n}'ı`;
}

/**
 * Formats an honest localized unverified-day summary for analytics cards/modals,
 * e.g. TR: `formatUnverifiedDaysSummary(14, 2)` -> `"14 günün 2'si doğrulanamadı"`,
 * EN: `"2 of 14 days couldn't be verified"`.
 */
export function formatUnverifiedDaysSummary(
  totalDays: number,
  unverifiedDays: number
): string {
  const safeTotal = Math.max(1, Math.floor(totalDays));
  const safeUnverified = Math.max(0, Math.floor(unverifiedDays));
  if (safeUnverified <= 0) return '';
  return pick(
    `${safeTotal} günün ${formatTurkishCountPossessive(safeUnverified)} doğrulanamadı`,
    `${safeUnverified} of ${safeTotal} days couldn't be verified`
  );
}

/**
 * Selects the trailing `rollingDays` days for 7-day rolling averages, excluding an
 * incomplete `todayDate` whenever at least one completed logged day exists in the
 * completed trailing window (falls back to including today only if 0 prior completed
 * logged days exist, e.g. a brand-new user on day 1).
 */
export function selectRollingAverageDays(
  dates: readonly string[],
  daysByDate: ReadonlyMap<string, DiaryDay>,
  rollingDays: number = ROLLING_WINDOW_DAYS,
  options: { todayDate?: string; excludeIncompleteToday?: boolean } = {}
): { days: DiaryDay[]; datesUsed: string[]; excludedIncompleteToday: boolean } {
  const windowSize = Math.max(1, Math.floor(rollingDays));
  const excludeToday = options.excludeIncompleteToday !== false;
  const effectiveToday = options.todayDate
    ? formatLocalDate(options.todayDate)
    : getTodayDateString();

  const containsToday = excludeToday && dates.includes(effectiveToday);
  if (containsToday) {
    const completedDates = dates.filter(d => d !== effectiveToday);
    const trailingCompletedDates = completedDates.slice(-windowSize);
    const trailingCompletedDays: DiaryDay[] = [];
    for (const d of trailingCompletedDates) {
      const found = daysByDate.get(d);
      if (found && found.verificationStatus !== 'unverified') {
        trailingCompletedDays.push(found);
      }
    }
    if (trailingCompletedDays.some(isLoggedDay)) {
      return {
        days: trailingCompletedDays,
        datesUsed: trailingCompletedDates,
        excludedIncompleteToday: true,
      };
    }
  }

  const fallbackDates = dates.slice(-windowSize);
  const fallbackDays: DiaryDay[] = [];
  for (const d of fallbackDates) {
    const found = daysByDate.get(d);
    if (found && found.verificationStatus !== 'unverified') {
      fallbackDays.push(found);
    }
  }
  return {
    days: fallbackDays,
    datesUsed: fallbackDates,
    excludedIncompleteToday: false,
  };
}

/**
 * Generates `days` local calendar date strings (`YYYY-MM-DD`) ending on `endDate`
 * (inclusive) in ascending chronological order using pure Gregorian epoch-day math.
 */
export function getLastNDates(
  endDate: string,
  days: number = ANALYTICS_WINDOW_DAYS
): string[] {
  const safeDays = Math.max(1, Math.floor(days));
  const canonicalEnd = formatLocalDate(endDate);
  const endEpoch = dateToEpochDay(canonicalEnd);
  const dates: string[] = [];

  for (let offset = safeDays - 1; offset >= 0; offset--) {
    dates.push(epochDayToDate(endEpoch - offset));
  }

  return dates;
}

/**
 * Runs an async `worker` across `items` with a bounded worker pool so at most
 * `concurrency` operations are in-flight simultaneously, preserving input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) return;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function getAnalyticsCacheKey(
  endDate: string,
  days: number = ANALYTICS_WINDOW_DAYS
): string {
  return `${ANALYTICS_CACHE_KEY_PREFIX}:${formatLocalDate(endDate)}:${Math.max(1, Math.floor(days))}`;
}

/**
 * Reads a fresh cached N-day nutrition window from the unified per-day store
 * without making any network requests. Rejects invalidated entries, unverified days,
 * 0-entry past days, and past days synced before end of their local day.
 */
export async function readCachedNutritionWindow(
  endDate: string,
  options: { days?: number; ttlMs?: number; now?: number; todayDate?: string } = {}
): Promise<NutritionWindowResult | null> {
  const daysCount = Math.max(1, Math.floor(options.days ?? ANALYTICS_WINDOW_DAYS));
  const ttlMs = options.ttlMs ?? ANALYTICS_CACHE_TTL_MS;
  const now = options.now ?? Date.now();
  const canonicalEnd = formatLocalDate(endDate);
  const todayDate = options.todayDate
    ? formatLocalDate(options.todayDate)
    : getTodayDateString(new Date(now));
  const todayEpoch = dateToEpochDay(todayDate);
  const dates = getLastNDates(canonicalEnd, daysCount);

  const loadedDays: DiaryDay[] = [];
  const failedDates: string[] = [];
  const dayStatusByDate: Record<string, WindowDayStatus> = {};
  let latestSync = 0;

  for (const d of dates) {
    const stored = await readPersistedDiaryEnvelope(d);
    if (
      !stored ||
      stored.invalidated ||
      stored.lastSyncedAt <= 0 ||
      stored.day.verificationStatus === 'unverified'
    ) {
      failedDates.push(d);
      dayStatusByDate[d] = 'unverified';
      continue;
    }
    const isPast = dateToEpochDay(d) < todayEpoch;
    if (isPast) {
      const endOfDayMs = getEndOfLocalDayMs(d);
      if (stored.day.entries.length === 0 || stored.lastSyncedAt < endOfDayMs) {
        failedDates.push(d);
        dayStatusByDate[d] = 'unverified';
        continue;
      }
    } else {
      const age = now - stored.lastSyncedAt;
      if (age < 0 || age >= ttlMs) {
        failedDates.push(d);
        dayStatusByDate[d] = 'unverified';
        continue;
      }
    }
    loadedDays.push(stored.day);
    dayStatusByDate[d] =
      stored.day.entries.length > 0 ? 'verified_logged' : 'verified_empty';
    if (stored.lastSyncedAt > latestSync) {
      latestSync = stored.lastSyncedAt;
    }
  }

  if (loadedDays.length === 0) return null;
  if (!loadedDays.some(d => d.date === canonicalEnd)) return null;

  return {
    endDate: canonicalEnd,
    dates,
    days: loadedDays,
    failedDates,
    dayStatusByDate,
    fetchedAt: latestSync,
    fromCache: true,
    staleDates: [],
    isOffline: false,
  };
}

export async function clearCachedNutritionWindow(
  endDate: string,
  days: number = ANALYTICS_WINDOW_DAYS
): Promise<void> {
  try {
    const dates = getLastNDates(endDate, days);
    await AsyncStorage.multiRemove(dates.map(getDayStorageKey));
  } catch {
    // Ignore storage cleanup errors
  }
}

function isFullFatSecretClient(
  client: Pick<FatSecretClient, 'getDiary'>
): client is FatSecretClient {
  const candidate = client as Partial<FatSecretClient>;
  return (
    typeof candidate.getDiary === 'function' &&
    typeof candidate.searchFoods === 'function' &&
    typeof candidate.getFood === 'function' &&
    typeof candidate.logFood === 'function'
  );
}

/**
 * Fetches the last N days of diary entries through the unified per-day
 * `nutritionStore` with bounded concurrency (hard-capped at 2) and staggered
 * network starts (default 300 ms). Individual day failures never reject the batch;
 * loaded days are returned alongside `failedDates` and `dayStatusByDate`.
 */
export async function fetchNutritionWindow(
  client: Pick<FatSecretClient, 'getDiary'>,
  options: FetchNutritionWindowOptions = {}
): Promise<NutritionWindowResult> {
  const endDate = formatLocalDate(options.endDate ?? getTodayDateString());
  const days = Math.max(1, Math.floor(options.days ?? ANALYTICS_WINDOW_DAYS));
  const requestedConcurrency = Math.floor(options.concurrency ?? ANALYTICS_FETCH_CONCURRENCY) || 1;
  const concurrency = Math.max(1, Math.min(MAX_WINDOW_CONCURRENCY, requestedConcurrency));
  const staggerMs = options.staggerMs ?? STORE_WINDOW_STAGGER_MS;
  const ttlMs = options.ttlMs ?? ANALYTICS_CACHE_TTL_MS;
  const now = options.now ?? Date.now();
  const forceRefresh = options.forceRefresh ?? false;
  const includePastDays = options.includePastDays ?? false;

  const store = isFullFatSecretClient(client)
    ? getNutritionStoreForClient(client)
    : createNutritionStore({
        baseUrl: '',
        getDiary: (d, opts) => client.getDiary(d, opts),
        searchFoods: async () => [],
        getFood: async () => {
          throw new Error('Not supported');
        },
        logFood: async () => {
          throw new Error('Not supported');
        },
        deleteFoodEntry: async () => {
          throw new Error('Not supported');
        },
        resolveQuery: q => q,
      });

  const window = await store.getDaysWindow(endDate, {
    days,
    concurrency,
    staggerMs,
    forceRefresh,
    includePastDays,
    ttlMs,
    now,
    todayDate: options.todayDate,
    prefetchedDays: options.prefetchedDays,
    signal: options.signal,
  });

  return {
    endDate: window.endDate,
    dates: window.dates,
    days: window.days,
    failedDates: window.failedDates,
    dayStatusByDate: window.dayStatusByDate,
    fetchedAt: window.lastSyncedAt ?? now,
    fromCache: window.fromCache,
    staleDates: window.staleDates,
    isOffline: window.isOffline,
  };
}

/**
 * Computes the trailing `rollingDays`-day (default 7) rolling average kcal
 * for every date in `dates`. Unloaded/failed days and unlogged empty days are
 * excluded from the denominator so partial history degrades gracefully.
 *
 * When `options.excludeDateFromRolling` is provided (e.g. an incomplete today),
 * that date still reports its `dailyKcal`, while its rolling average uses the
 * trailing `rollingDays` completed days prior to it (falling back to including
 * it only if 0 completed logged days exist).
 */
export function computeRollingKcalTrend(
  dates: readonly string[],
  daysByDate: ReadonlyMap<string, DiaryDay>,
  rollingDays: number = ROLLING_WINDOW_DAYS,
  options: { excludeDateFromRolling?: string } = {}
): RollingKcalPoint[] {
  const windowSize = Math.max(1, Math.floor(rollingDays));
  const excludedDate = options.excludeDateFromRolling
    ? formatLocalDate(options.excludeDateFromRolling)
    : undefined;

  return dates.map((date, idx) => {
    const day = daysByDate.get(date);
    const dailyKcal = isLoggedDay(day) ? Math.round(day.totals.calories) : null;

    if (excludedDate && date === excludedDate) {
      // Collect up to `windowSize` completed calendar days strictly before `idx`.
      const endCompletedIdx = idx - 1;
      const startCompletedIdx = Math.max(0, endCompletedIdx - windowSize + 1);
      let completedSum = 0;
      let completedCount = 0;

      for (let j = startCompletedIdx; j <= endCompletedIdx; j++) {
        const candidate = daysByDate.get(dates[j]);
        if (isLoggedDay(candidate)) {
          completedSum += candidate.totals.calories;
          completedCount += 1;
        }
      }

      if (completedCount > 0) {
        return {
          date,
          dailyKcal,
          rollingAvgKcal: Math.round(completedSum / completedCount),
          sampleDays: completedCount,
        };
      }
      // Graceful fallback when no prior completed logged day exists (e.g. day 1)
      return {
        date,
        dailyKcal,
        rollingAvgKcal: dailyKcal,
        sampleDays: dailyKcal !== null ? 1 : 0,
      };
    }

    const startIdx = Math.max(0, idx - windowSize + 1);
    let sum = 0;
    let count = 0;

    for (let j = startIdx; j <= idx; j++) {
      const d = dates[j];
      if (excludedDate && d === excludedDate) continue;
      const candidate = daysByDate.get(d);
      if (isLoggedDay(candidate)) {
        sum += candidate.totals.calories;
        count += 1;
      }
    }

    return {
      date,
      dailyKcal,
      rollingAvgKcal: count > 0 ? Math.round(sum / count) : null,
      sampleDays: count,
    };
  });
}

/**
 * Computes the 7-day average macro split as % of energy (protein 4, carbs 4, fat 9 kcal/g).
 * Flags protein as low only when `bodyWeightKg` is provided (> 0) and average daily protein
 * is strictly below 1.2 g/kg.
 */
export function computeMacroSplit7d(
  days7d: readonly DiaryDay[],
  bodyWeightKg?: number
): MacroSplitSummary {
  const logged = days7d.filter(isLoggedDay);
  if (logged.length === 0) {
    return {
      avgProteinG: 0,
      avgCarbsG: 0,
      avgFatG: 0,
      proteinPct: 0,
      carbsPct: 0,
      fatPct: 0,
      hasData: false,
      proteinPerKg: null,
      isProteinLow: false,
    };
  }

  let totalProtein = 0;
  let totalCarbs = 0;
  let totalFat = 0;

  for (const day of logged) {
    totalProtein += Math.max(0, day.totals.protein);
    totalCarbs += Math.max(0, day.totals.carbs);
    totalFat += Math.max(0, day.totals.fat);
  }

  const rawAvgProtein = totalProtein / logged.length;
  const rawAvgCarbs = totalCarbs / logged.length;
  const rawAvgFat = totalFat / logged.length;

  const proteinKcal = rawAvgProtein * 4;
  const carbsKcal = rawAvgCarbs * 4;
  const fatKcal = rawAvgFat * 9;
  const totalMacroKcal = proteinKcal + carbsKcal + fatKcal;

  const hasValidWeight =
    typeof bodyWeightKg === 'number' && Number.isFinite(bodyWeightKg) && bodyWeightKg > 0;
  const rawProteinPerKg = hasValidWeight ? rawAvgProtein / bodyWeightKg : null;

  if (totalMacroKcal <= 0) {
    return {
      avgProteinG: round1(rawAvgProtein),
      avgCarbsG: round1(rawAvgCarbs),
      avgFatG: round1(rawAvgFat),
      proteinPct: 0,
      carbsPct: 0,
      fatPct: 0,
      hasData: false,
      proteinPerKg: rawProteinPerKg !== null ? round2(rawProteinPerKg) : null,
      isProteinLow: rawProteinPerKg !== null ? rawProteinPerKg < MIN_PROTEIN_G_PER_KG : false,
    };
  }

  return {
    avgProteinG: round1(rawAvgProtein),
    avgCarbsG: round1(rawAvgCarbs),
    avgFatG: round1(rawAvgFat),
    proteinPct: round1((proteinKcal / totalMacroKcal) * 100),
    carbsPct: round1((carbsKcal / totalMacroKcal) * 100),
    fatPct: round1((fatKcal / totalMacroKcal) * 100),
    hasData: true,
    proteinPerKg: rawProteinPerKg !== null ? round2(rawProteinPerKg) : null,
    isProteinLow: rawProteinPerKg !== null ? rawProteinPerKg < MIN_PROTEIN_G_PER_KG : false,
  };
}

/**
 * Evaluates 7-day average dietary fibre against target (default 30 g; higher is better).
 * - green: >= 30 g (100% of target)
 * - amber: >= 20 g and < 30 g (>= 2/3 of target)
 * - red:   < 20 g
 * - none:  no fibre data available
 */
export function evaluateFibreStatus(
  avgGrams: number | null,
  target: number = FIBRE_TARGET_G
): ThresholdStatus {
  if (avgGrams === null || !Number.isFinite(avgGrams) || avgGrams < 0) {
    return 'none';
  }
  const safeTarget = target > 0 ? target : FIBRE_TARGET_G;
  const amberMin = safeTarget === FIBRE_TARGET_G ? FIBRE_AMBER_MIN_G : (safeTarget * 2) / 3;
  if (avgGrams >= safeTarget) return 'green';
  if (avgGrams >= amberMin) return 'amber';
  return 'red';
}

/**
 * Evaluates 7-day average sodium intake against upper target (default 2300 mg; lower is better).
 * - green: <= 2300 mg
 * - amber: > 2300 mg and <= 3000 mg
 * - red:   > 3000 mg
 * - none:  no sodium data available
 */
export function evaluateSodiumStatus(
  avgMg: number | null,
  target: number = SODIUM_TARGET_MG
): ThresholdStatus {
  if (avgMg === null || !Number.isFinite(avgMg) || avgMg < 0) {
    return 'none';
  }
  const safeTarget = target > 0 ? target : SODIUM_TARGET_MG;
  const amberMax =
    safeTarget === SODIUM_TARGET_MG
      ? SODIUM_AMBER_MAX_MG
      : Math.round(safeTarget * (SODIUM_AMBER_MAX_MG / SODIUM_TARGET_MG));
  if (avgMg <= safeTarget) return 'green';
  if (avgMg <= amberMax) return 'amber';
  return 'red';
}

/**
 * Computes 7-day averages and threshold states for fibre (g) and sodium (mg)
 * across days that actually report those micronutrients.
 */
export function computeMicronutrientThresholds7d(
  days7d: readonly DiaryDay[],
  options: { fibreTargetG?: number; sodiumTargetMg?: number } = {}
): { fibre7d: ThresholdMetricSummary; sodium7d: ThresholdMetricSummary } {
  const fibreTarget = options.fibreTargetG ?? FIBRE_TARGET_G;
  const sodiumTarget = options.sodiumTargetMg ?? SODIUM_TARGET_MG;

  let fibreSum = 0;
  let fibreDays = 0;
  let sodiumSum = 0;
  let sodiumDays = 0;

  for (const day of days7d) {
    if (day.verificationStatus === 'unverified') continue;
    let dayFibre = 0;
    let hasFibre = false;
    let daySodium = 0;
    let hasSodium = false;

    for (const entry of day.entries) {
      if (typeof entry.fiber === 'number' && Number.isFinite(entry.fiber)) {
        dayFibre += Math.max(0, entry.fiber);
        hasFibre = true;
      }
      if (typeof entry.sodium === 'number' && Number.isFinite(entry.sodium)) {
        daySodium += Math.max(0, entry.sodium);
        hasSodium = true;
      }
    }

    if (hasFibre) {
      fibreSum += dayFibre;
      fibreDays += 1;
    }
    if (hasSodium) {
      sodiumSum += daySodium;
      sodiumDays += 1;
    }
  }

  const avgFibre = fibreDays > 0 ? round1(fibreSum / fibreDays) : null;
  const avgSodium = sodiumDays > 0 ? Math.round(sodiumSum / sodiumDays) : null;

  return {
    fibre7d: {
      avg: avgFibre,
      target: fibreTarget,
      unit: 'g',
      status: evaluateFibreStatus(avgFibre, fibreTarget),
      sampleDays: fibreDays,
    },
    sodium7d: {
      avg: avgSodium,
      target: sodiumTarget,
      unit: 'mg',
      status: evaluateSodiumStatus(avgSodium, sodiumTarget),
      sampleDays: sodiumDays,
    },
  };
}

/**
 * Returns the top `limit` (default 5) foods ranked by number of distinct calendar
 * days eaten across the supplied diary days. Multiple servings of the same food
 * on the same day count as 1 day (total entry count is used only as a tie-breaker).
 */
export function computeTopFoods(
  days: readonly DiaryDay[],
  limit: number = TOP_FOODS_LIMIT
): TopFoodItem[] {
  const maxItems = Math.max(0, Math.floor(limit));
  if (maxItems === 0 || days.length === 0) return [];

  const acc = new Map<
    string,
    {
      name: string;
      dates: Set<string>;
      totalEntries: number;
    }
  >();

  for (const day of days) {
    if (day.verificationStatus === 'unverified') continue;
    for (const entry of day.entries) {
      const cleanName = entry.name.trim();
      if (!cleanName) continue;

      const foodId = entry.foodId?.trim();
      const key = foodId
        ? `id:${foodId}`
        : `name:${cleanName.toLocaleLowerCase('tr-TR')}`;

      const existing = acc.get(key);
      if (existing) {
        existing.dates.add(day.date);
        existing.totalEntries += 1;
      } else {
        acc.set(key, {
          name: cleanName,
          dates: new Set([day.date]),
          totalEntries: 1,
        });
      }
    }
  }

  const localeTag = getActiveLocaleTag();
  return Array.from(acc.entries())
    .map(([key, item]) => ({
      key,
      name: item.name,
      daysEaten: item.dates.size,
      totalEntries: item.totalEntries,
    }))
    .sort((a, b) => {
      if (b.daysEaten !== a.daysEaten) return b.daysEaten - a.daysEaten;
      if (b.totalEntries !== a.totalEntries) return b.totalEntries - a.totalEntries;
      return a.name.localeCompare(b.name, localeTag);
    })
    .slice(0, maxItems);
}

/**
 * Aggregates an N-day `NutritionWindowResult` into the complete analytics summary
 * displayed inside the Beslenme tab's collapsible card.
 *
 * Excludes an incomplete today from 7-day rolling averages (kcal, macros, fibre, sodium)
 * whenever prior completed logged days exist, and never averages over unverified days.
 */
export function computeNutritionAnalytics(
  window: Pick<NutritionWindowResult, 'endDate' | 'dates' | 'days' | 'failedDates'>,
  options: NutritionAnalyticsOptions = {}
): NutritionAnalyticsSummary {
  const dailyKcalTarget =
    typeof options.dailyKcalTarget === 'number' &&
    Number.isFinite(options.dailyKcalTarget) &&
    options.dailyKcalTarget > 0
      ? Math.round(options.dailyKcalTarget)
      : DEFAULT_DAILY_KCAL_TARGET;
  const rollingDays = Math.max(1, Math.floor(options.rollingDays ?? ROLLING_WINDOW_DAYS));
  const topFoodsLimit = options.topFoodsLimit ?? TOP_FOODS_LIMIT;
  const excludeToday = options.excludeIncompleteToday !== false;
  const effectiveToday = options.todayDate
    ? formatLocalDate(options.todayDate)
    : getTodayDateString();

  const daysByDate = new Map<string, DiaryDay>();
  for (const day of window.days) {
    if (day.verificationStatus !== 'unverified') {
      daysByDate.set(day.date, day);
    }
  }

  const dates = window.dates.length > 0 ? window.dates : getLastNDates(window.endDate);
  const { days: days7d, excludedIncompleteToday } = selectRollingAverageDays(
    dates,
    daysByDate,
    rollingDays,
    {
      todayDate: effectiveToday,
      excludeIncompleteToday: excludeToday,
    }
  );

  const trend = computeRollingKcalTrend(dates, daysByDate, rollingDays, {
    excludeDateFromRolling: excludeToday ? effectiveToday : undefined,
  });
  const currentAvgKcal = trend.length > 0 ? trend[trend.length - 1].rollingAvgKcal : null;
  const kcalDeltaFromTarget =
    currentAvgKcal !== null ? Math.round(currentAvgKcal - dailyKcalTarget) : null;

  const macros7d = computeMacroSplit7d(days7d, options.bodyWeightKg);
  const { fibre7d, sodium7d } = computeMicronutrientThresholds7d(days7d, {
    fibreTargetG: options.fibreTargetG,
    sodiumTargetMg: options.sodiumTargetMg,
  });
  const topFoods = computeTopFoods(window.days, topFoodsLimit);

  const loggedDaysIn14d = window.days.filter(isLoggedDay).length;
  const loggedDaysIn7d = days7d.filter(isLoggedDay).length;

  return {
    endDate: window.endDate,
    totalDays: dates.length,
    loadedDays: window.days.length,
    missingDays: window.failedDates.length,
    loggedDaysIn14d,
    loggedDaysIn7d,
    dailyKcalTarget,
    trend,
    currentAvgKcal,
    kcalDeltaFromTarget,
    excludedIncompleteToday,
    macros7d,
    fibre7d,
    sodium7d,
    topFoods,
  };
}
