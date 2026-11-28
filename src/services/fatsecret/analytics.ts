/**
 * Pure aggregation helpers + bounded-concurrency 14-day fetcher with
 * AsyncStorage TTL caching for the FitHash Beslenme (Nutrition) analytics card.
 *
 * Kept UI-free so all rolling averages, macro splits, threshold states,
 * top foods, concurrency bounds, and cache TTL rules are unit-testable without rendering.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { FatSecretClient } from './client';
import { dateToEpochDay, epochDayToDate, formatLocalDate, getTodayDateString } from './date';
import type { DiaryDay } from './types';

export const ANALYTICS_WINDOW_DAYS = 14;
export const ROLLING_WINDOW_DAYS = 7;
export const ANALYTICS_FETCH_CONCURRENCY = 3;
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
  /** Calendar dates whose `GET /diary?date=` request failed. */
  failedDates: string[];
  /** Epoch milliseconds when this window was fetched. */
  fetchedAt: number;
  /** True when returned from AsyncStorage within the TTL. */
  fromCache: boolean;
}

export interface FetchNutritionWindowOptions {
  /** End date (`YYYY-MM-DD`). Defaults to today in `Europe/Istanbul`. */
  endDate?: string;
  /** Number of calendar days ending at `endDate` (inclusive). Defaults to 14. */
  days?: number;
  /** Maximum concurrent `GET /diary?date=` requests. Defaults to 3. */
  concurrency?: number;
  /** Cache TTL in milliseconds. Defaults to 30 minutes. */
  ttlMs?: number;
  /** Bypass cache and refetch from proxy. Defaults to false. */
  forceRefresh?: boolean;
  /** Injectable current timestamp (ms) for deterministic TTL tests. */
  now?: number;
  /** Already-fetched days keyed by `YYYY-MM-DD` to avoid redundant proxy calls. */
  prefetchedDays?: Readonly<Record<string, DiaryDay>>;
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
  /** Current 7-day rolling average kcal (rightmost point), or `null` if no logged days. */
  currentAvgKcal: number | null;
  /** `currentAvgKcal - dailyKcalTarget`, or `null` when `currentAvgKcal` is `null`. */
  kcalDeltaFromTarget: number | null;
  macros7d: MacroSplitSummary;
  fibre7d: ThresholdMetricSummary;
  sodium7d: ThresholdMetricSummary;
  topFoods: TopFoodItem[];
}

interface CachedNutritionPayload {
  endDate: string;
  dates: string[];
  days: DiaryDay[];
  failedDates: string[];
  fetchedAt: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isLoggedDay(day: DiaryDay | undefined): day is DiaryDay {
  if (!day) return false;
  return day.entries.length > 0 || day.totals.calories > 0;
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

function parseCachedPayload(raw: string | null, expectedEndDate: string): CachedNutritionPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedNutritionPayload>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.endDate !== expectedEndDate ||
      typeof parsed.fetchedAt !== 'number' ||
      !Number.isFinite(parsed.fetchedAt) ||
      !Array.isArray(parsed.dates) ||
      !Array.isArray(parsed.days) ||
      !Array.isArray(parsed.failedDates)
    ) {
      return null;
    }
    return parsed as CachedNutritionPayload;
  } catch {
    return null;
  }
}

/**
 * Reads a fresh cached 14-day nutrition window from AsyncStorage without making
 * any network requests. Returns `null` on cache miss, invalid data, or expiry.
 */
export async function readCachedNutritionWindow(
  endDate: string,
  options: { days?: number; ttlMs?: number; now?: number } = {}
): Promise<NutritionWindowResult | null> {
  const days = Math.max(1, Math.floor(options.days ?? ANALYTICS_WINDOW_DAYS));
  const ttlMs = options.ttlMs ?? ANALYTICS_CACHE_TTL_MS;
  const now = options.now ?? Date.now();
  const canonicalEnd = formatLocalDate(endDate);
  const cacheKey = getAnalyticsCacheKey(canonicalEnd, days);

  try {
    const raw = await AsyncStorage.getItem(cacheKey);
    const cached = parseCachedPayload(raw, canonicalEnd);
    if (!cached) return null;

    const age = now - cached.fetchedAt;
    if (age < 0 || age >= ttlMs) {
      return null;
    }

    return {
      ...cached,
      fromCache: true,
    };
  } catch {
    return null;
  }
}

export async function clearCachedNutritionWindow(
  endDate: string,
  days: number = ANALYTICS_WINDOW_DAYS
): Promise<void> {
  try {
    await AsyncStorage.removeItem(getAnalyticsCacheKey(endDate, days));
  } catch {
    // Ignore storage cleanup errors
  }
}

/**
 * Fetches the last N days of diary entries from the FatSecret proxy via
 * `GET /diary?date=` with bounded concurrency (default 3) and 30-minute
 * AsyncStorage caching. Individual day failures never reject the batch;
 * loaded days are returned alongside `failedDates`.
 */
export async function fetchNutritionWindow(
  client: Pick<FatSecretClient, 'getDiary'>,
  options: FetchNutritionWindowOptions = {}
): Promise<NutritionWindowResult> {
  const endDate = formatLocalDate(options.endDate ?? getTodayDateString());
  const days = Math.max(1, Math.floor(options.days ?? ANALYTICS_WINDOW_DAYS));
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? ANALYTICS_FETCH_CONCURRENCY));
  const ttlMs = options.ttlMs ?? ANALYTICS_CACHE_TTL_MS;
  const now = options.now ?? Date.now();
  const forceRefresh = options.forceRefresh ?? false;

  if (!forceRefresh) {
    const cached = await readCachedNutritionWindow(endDate, { days, ttlMs, now });
    if (cached) {
      return cached;
    }
  }

  const dates = getLastNDates(endDate, days);
  const prefetched = options.prefetchedDays;

  type DayOutcome =
    | { ok: true; date: string; day: DiaryDay }
    | { ok: false; date: string };

  const outcomes = await mapWithConcurrency<string, DayOutcome>(
    dates,
    concurrency,
    async date => {
      if (prefetched && prefetched[date]) {
        return { ok: true, date, day: prefetched[date] };
      }
      try {
        const day = await client.getDiary(date);
        return { ok: true, date, day };
      } catch {
        return { ok: false, date };
      }
    }
  );

  const loadedDays: DiaryDay[] = [];
  const failedDates: string[] = [];

  for (const outcome of outcomes) {
    if (outcome.ok) {
      loadedDays.push(outcome.day);
    } else {
      failedDates.push(outcome.date);
    }
  }

  const payload: CachedNutritionPayload = {
    endDate,
    dates,
    days: loadedDays,
    failedDates,
    fetchedAt: now,
  };

  // Only cache when at least one day succeeded so total outages can be retried immediately.
  if (loadedDays.length > 0) {
    try {
      await AsyncStorage.setItem(getAnalyticsCacheKey(endDate, days), JSON.stringify(payload));
    } catch {
      // Ignore AsyncStorage write failures
    }
  }

  return {
    ...payload,
    fromCache: false,
  };
}

/**
 * Computes the trailing `rollingDays`-day (default 7) rolling average kcal
 * for every date in `dates`. Unloaded/failed days and unlogged empty days are
 * excluded from the denominator so partial history degrades gracefully.
 */
export function computeRollingKcalTrend(
  dates: readonly string[],
  daysByDate: ReadonlyMap<string, DiaryDay>,
  rollingDays: number = ROLLING_WINDOW_DAYS
): RollingKcalPoint[] {
  const windowSize = Math.max(1, Math.floor(rollingDays));

  return dates.map((date, idx) => {
    const day = daysByDate.get(date);
    const dailyKcal = isLoggedDay(day) ? Math.round(day.totals.calories) : null;

    const startIdx = Math.max(0, idx - windowSize + 1);
    let sum = 0;
    let count = 0;

    for (let j = startIdx; j <= idx; j++) {
      const candidate = daysByDate.get(dates[j]);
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
      return a.name.localeCompare(b.name, 'tr');
    })
    .slice(0, maxItems);
}

/**
 * Aggregates a 14-day `NutritionWindowResult` into the complete analytics summary
 * displayed inside the Beslenme tab's collapsible card.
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

  const daysByDate = new Map<string, DiaryDay>();
  for (const day of window.days) {
    daysByDate.set(day.date, day);
  }

  const dates = window.dates.length > 0 ? window.dates : getLastNDates(window.endDate);
  const last7Dates = dates.slice(-rollingDays);
  const days7d: DiaryDay[] = [];
  for (const date of last7Dates) {
    const found = daysByDate.get(date);
    if (found) days7d.push(found);
  }

  const trend = computeRollingKcalTrend(dates, daysByDate, rollingDays);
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
    macros7d,
    fibre7d,
    sodium7d,
    topFoods,
  };
}
