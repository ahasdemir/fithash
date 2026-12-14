/**
 * Recent, frequent, and pinned-favorite foods selector derived exclusively from
 * the cached 14-day diary window in `nutritionStore` + local AsyncStorage records.
 *
 * Hard invariants:
 * - Zero network calls: reads only from `store.readCachedWindow` + AsyncStorage custom/favorite foods.
 * - Pinned favorites (up to 5) always rank first with a star and persist independently of diary entries;
 *   deleting a diary entry NEVER removes a pinned favorite.
 * - Remaining recents are ranked by frequency (descending), then recency (most recent date & entry order).
 * - Shows food name + last amount used (e.g. "Tavuk Göğsü · 150 g").
 * - One-tap re-log hydrates a `ConfirmItem` straight for the confirm sheet with prior amount filled & focused.
 * - Custom foods ("Özel Kayıt") rank cleanly with `isCustom: true` and their own badge.
 * - Always reflects deletes/edits immediately because unverified & invalidated days are skipped.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { getActiveLocaleTag, pick } from '../../i18n/core';
import { foldTurkishDiacritics } from './client';
import { dateToEpochDay } from './date';
import {
  formatAmountModelLabel,
  resolveDiaryEntryAmountModel,
} from './entryAmount';
import { buildConfirmItemsFromDiaryEntries } from './resolver';
import { CUSTOM_FOOD_TYPE, CustomBrandedFood, loadCustomFoods } from './searchCustomFoods';
import { NutritionStore } from './store';
import {
  ConfirmItem,
  DiaryDay,
  DiaryEntry,
  FavoriteFoodRecord,
  FoodDetail,
  MEAL_ORDER,
  MealType,
  RecentFrequentFood,
} from './types';

export const RECENT_FOODS_LIMIT = 8;
export const RECENT_FOODS_WINDOW_DAYS = 14;
export const MAX_FAVORITE_FOODS = 5;
export const FAVORITE_FOODS_STORAGE_KEY = '@fithash/fatsecret_favorite_foods_v1';

export const FAVORITE_LIMIT_MESSAGE = `En fazla ${MAX_FAVORITE_FOODS} favori besin sabitleyebilirsin.`;

export function getFavoriteLimitMessage(): string {
  return pick(
    FAVORITE_LIMIT_MESSAGE,
    `You can pin up to ${MAX_FAVORITE_FOODS} favorite foods.`
  );
}

/**
 * Extracts a clean localized amount string for a logged `DiaryEntry`,
 * e.g. `"150 g"`, `"200 ml"`, `"2 adet"`, `"1 dilim"`, `"1 porsiyon"`.
 *
 * The amount is rebuilt from the entry's serving lineage: with authoritative
 * `foodDetail` metadata the stored `numberOfUnits` is multiplied by the serving's
 * gram weight. Without it, a leading `"5 g"` description is treated as the size of
 * one serving, so `numberOfUnits = 30` becomes `150 g` instead of `30 g`.
 * Designed to round-trip cleanly through `parseMealInput`.
 */
export function formatEntryAmountLabel(entry: DiaryEntry, foodDetail?: FoodDetail | null): string {
  const model = resolveDiaryEntryAmountModel(entry, foodDetail);
  return formatAmountModelLabel(entry, model);
}

// --- AsyncStorage Favorites Persistence (max 5, decoupled from diary deletions) ---

function normalizeFavoriteRecord(raw: unknown): FavoriteFoodRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const key = typeof obj.key === 'string' ? obj.key.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const foodId = typeof obj.foodId === 'string' ? obj.foodId.trim() : '';
  if (!key || !name) return null;

  const numOrUndef = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;

  return {
    key,
    foodId,
    servingId: typeof obj.servingId === 'string' && obj.servingId.trim() ? obj.servingId.trim() : undefined,
    name,
    brandName: typeof obj.brandName === 'string' && obj.brandName.trim() ? obj.brandName.trim() : undefined,
    lastAmountLabel:
      typeof obj.lastAmountLabel === 'string' && obj.lastAmountLabel.trim()
        ? obj.lastAmountLabel.trim()
        : '100 g',
    lastMeal:
      typeof obj.lastMeal === 'string' && (MEAL_ORDER as readonly string[]).includes(obj.lastMeal)
        ? (obj.lastMeal as MealType)
        : undefined,
    lastUnits: numOrUndef(obj.lastUnits),
    lastAmount: numOrUndef(obj.lastAmount),
    lastAmountUnit:
      obj.lastAmountUnit === 'g' || obj.lastAmountUnit === 'ml' || obj.lastAmountUnit === 'count'
        ? obj.lastAmountUnit
        : undefined,
    lastServingDescription:
      typeof obj.lastServingDescription === 'string' && obj.lastServingDescription.trim()
        ? obj.lastServingDescription.trim()
        : undefined,
    lastCalories: numOrUndef(obj.lastCalories),
    lastProtein: numOrUndef(obj.lastProtein),
    lastCarbs: numOrUndef(obj.lastCarbs),
    lastFat: numOrUndef(obj.lastFat),
    isCustom: Boolean(obj.isCustom),
    customFoodId:
      typeof obj.customFoodId === 'string' && obj.customFoodId.trim()
        ? obj.customFoodId.trim()
        : undefined,
    pinnedAt: typeof obj.pinnedAt === 'number' && Number.isFinite(obj.pinnedAt) ? obj.pinnedAt : 0,
  };
}

export async function loadFavoriteFoods(): Promise<FavoriteFoodRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(FAVORITE_FOODS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const valid: FavoriteFoodRecord[] = [];
    for (const item of parsed) {
      const normalized = normalizeFavoriteRecord(item);
      if (!normalized || seen.has(normalized.key)) continue;
      seen.add(normalized.key);
      valid.push(normalized);
    }
    valid.sort((a, b) => a.pinnedAt - b.pinnedAt);
    return valid.slice(0, MAX_FAVORITE_FOODS);
  } catch {
    return [];
  }
}

export async function saveFavoriteFoods(favorites: readonly FavoriteFoodRecord[]): Promise<void> {
  const capped = favorites
    .slice()
    .sort((a, b) => a.pinnedAt - b.pinnedAt)
    .slice(0, MAX_FAVORITE_FOODS);
  await AsyncStorage.setItem(FAVORITE_FOODS_STORAGE_KEY, JSON.stringify(capped));
}

export async function clearFavoriteFoods(): Promise<void> {
  await AsyncStorage.removeItem(FAVORITE_FOODS_STORAGE_KEY);
}

export function toFavoriteFoodRecord(
  food: RecentFrequentFood | FavoriteFoodRecord,
  pinnedAt = Date.now()
): FavoriteFoodRecord {
  return {
    key: food.key,
    foodId: food.foodId,
    servingId: food.servingId,
    name: food.name,
    brandName: food.brandName,
    lastAmountLabel: food.lastAmountLabel,
    lastMeal: food.lastMeal,
    lastUnits: food.lastUnits,
    lastAmount: 'lastAmount' in food ? food.lastAmount : undefined,
    lastAmountUnit: 'lastAmountUnit' in food ? food.lastAmountUnit : undefined,
    lastServingDescription: food.lastServingDescription,
    lastCalories: food.lastCalories,
    lastProtein: food.lastProtein,
    lastCarbs: food.lastCarbs,
    lastFat: food.lastFat,
    isCustom: food.isCustom,
    customFoodId: food.customFoodId,
    pinnedAt: 'pinnedAt' in food && Number.isFinite(food.pinnedAt) ? food.pinnedAt : pinnedAt,
  };
}

function isSameFavorite(a: { key: string; foodId: string; name: string }, b: { key: string; foodId: string; name: string }): boolean {
  if (a.key === b.key) return true;
  if (a.foodId && b.foodId && a.foodId === b.foodId) {
    return foldTurkishDiacritics(a.name) === foldTurkishDiacritics(b.name);
  }
  return false;
}

export interface PinFavoriteResult {
  favorites: FavoriteFoodRecord[];
  added: boolean;
  limitReached: boolean;
  message?: string;
}

/**
 * Pins a food to favorites in AsyncStorage (max 5).
 * If already pinned, refreshes its last-used amount metadata without changing pin order.
 * If 5 favorites are already pinned, returns `limitReached: true` without evicting existing pins.
 */
export async function pinFavoriteFood(
  food: RecentFrequentFood | FavoriteFoodRecord,
  options: { now?: number } = {}
): Promise<PinFavoriteResult> {
  const existing = await loadFavoriteFoods();
  const matchIdx = existing.findIndex(f => isSameFavorite(f, food));

  if (matchIdx >= 0) {
    const updated = existing.map((item, idx) =>
      idx === matchIdx
        ? {
            ...toFavoriteFoodRecord(food, item.pinnedAt),
            key: item.key,
            pinnedAt: item.pinnedAt,
          }
        : item
    );
    await saveFavoriteFoods(updated);
    return { favorites: updated, added: false, limitReached: false };
  }

  if (existing.length >= MAX_FAVORITE_FOODS) {
    return {
      favorites: existing,
      added: false,
      limitReached: true,
      message: getFavoriteLimitMessage(),
    };
  }

  const nextRecord = toFavoriteFoodRecord(food, options.now ?? Date.now());
  const next = [...existing, nextRecord];
  await saveFavoriteFoods(next);
  return { favorites: next, added: true, limitReached: false };
}

export interface UnpinFavoriteResult {
  favorites: FavoriteFoodRecord[];
  removed: boolean;
}

export async function unpinFavoriteFood(keyOrFoodId: string): Promise<UnpinFavoriteResult> {
  const existing = await loadFavoriteFoods();
  const next = existing.filter(f => f.key !== keyOrFoodId && f.foodId !== keyOrFoodId);
  const removed = next.length !== existing.length;
  if (removed) {
    await saveFavoriteFoods(next);
  }
  return { favorites: next, removed };
}

export interface ToggleFavoriteResult {
  favorites: FavoriteFoodRecord[];
  isFavorite: boolean;
  limitReached: boolean;
  message?: string;
}

export async function toggleFavoriteFood(
  food: RecentFrequentFood,
  options: { now?: number } = {}
): Promise<ToggleFavoriteResult> {
  const existing = await loadFavoriteFoods();
  const match = existing.find(f => isSameFavorite(f, food));
  if (match) {
    const res = await unpinFavoriteFood(match.key);
    return {
      favorites: res.favorites,
      isFavorite: false,
      limitReached: false,
    };
  }
  const res = await pinFavoriteFood(food, options);
  return {
    favorites: res.favorites,
    isFavorite: !res.limitReached,
    limitReached: res.limitReached,
    message: res.message,
  };
}

// --- Recent & Frequent Foods Aggregation ---

function matchCustomFoodForEntry(
  entry: DiaryEntry,
  customFoods: readonly CustomBrandedFood[]
): CustomBrandedFood | null {
  if (customFoods.length === 0) return null;
  const foldedEntryName = foldTurkishDiacritics(entry.name);
  if (!foldedEntryName) return null;

  for (const cf of customFoods) {
    const foldedDisplay = foldTurkishDiacritics(cf.displayName);
    const sameBoundId = Boolean(entry.foodId && entry.foodId === cf.boundFoodId);

    if (sameBoundId && (foldedEntryName === foldedDisplay || foldedEntryName === cf.normalizedKey)) {
      return cf;
    }
    if (foldedEntryName === foldedDisplay || foldedEntryName === cf.normalizedKey) {
      return cf;
    }
    if (
      sameBoundId &&
      cf.aliases?.some(alias => foldTurkishDiacritics(alias) === foldedEntryName)
    ) {
      return cf;
    }
  }
  return null;
}

/**
 * Pure aggregation over cached `DiaryDay[]` (typically the last 14 days), local
 * `CustomBrandedFood[]`, and persisted `FavoriteFoodRecord[]`.
 *
 * Ranking rules:
 * 1. Pinned favorites ALWAYS rank first (ordered by `pinnedAt` ascending), even if
 *    all matching diary entries were deleted or fell out of the 14-day window.
 * 2. Non-favorite recents rank by frequency (descending), then recency
 *    (most recent calendar day, then most recent entry order).
 */
export function computeRecentFrequentFoods(
  days: readonly DiaryDay[],
  customFoods: readonly CustomBrandedFood[] = [],
  options: {
    limit?: number;
    favorites?: readonly FavoriteFoodRecord[];
    /** Permanent-cache `getFood` metadata keyed by foodId for unit-exact labels. */
    foodDetails?: ReadonlyMap<string, FoodDetail>;
  } = {}
): RecentFrequentFood[] {
  const limit = Math.max(1, Math.floor(options.limit ?? RECENT_FOODS_LIMIT));
  const favorites = (options.favorites ?? []).slice(0, MAX_FAVORITE_FOODS);

  // Ignore unverified days and sort chronologically oldest -> newest so the last
  // entry processed for any food is guaranteed to be its most recent usage.
  const verifiedDays = days
    .filter(day => day && day.verificationStatus !== 'unverified')
    .slice()
    .sort((a, b) => {
      const epochA = Number.isFinite(a.epochDay) ? a.epochDay : dateToEpochDay(a.date);
      const epochB = Number.isFinite(b.epochDay) ? b.epochDay : dateToEpochDay(b.date);
      return epochA - epochB;
    });

  interface Accumulator {
    key: string;
    foodId: string;
    servingId?: string;
    name: string;
    brandName?: string;
    lastAmountLabel: string;
    lastMeal?: MealType;
    lastUnits?: number;
    lastAmount?: number;
    lastAmountUnit?: 'g' | 'ml' | 'count';
    lastServingDescription?: string;
    lastCalories?: number;
    lastProtein?: number;
    lastCarbs?: number;
    lastFat?: number;
    frequency: number;
    lastDate: string;
    lastEpochDay: number;
    lastOrder: number;
    isCustom: boolean;
    customFoodId?: string;
    isFavorite: boolean;
    favoritePinnedAt?: number;
  }

  const byKey = new Map<string, Accumulator>();
  let orderCounter = 0;

  for (const day of verifiedDays) {
    const dayEpoch = Number.isFinite(day.epochDay) ? day.epochDay : dateToEpochDay(day.date);

    for (const entry of day.entries) {
      const name = (entry.name ?? '').trim();
      if (!name) continue;
      orderCounter += 1;

      const customMatch = matchCustomFoodForEntry(entry, customFoods);
      const foldedName = foldTurkishDiacritics(name);
      const key = customMatch
        ? `custom:${customMatch.id}`
        : entry.foodId
          ? `food:${entry.foodId}:${foldedName}`
          : `name:${foldedName}`;

      const displayName = customMatch ? customMatch.displayName : name;
      const foodDetail = entry.foodId ? options.foodDetails?.get(entry.foodId) ?? null : null;
      const amountModel = resolveDiaryEntryAmountModel(entry, foodDetail);
      const lastAmountLabel = formatAmountModelLabel(entry, amountModel);
      const existing = byKey.get(key);

      if (existing) {
        existing.frequency += 1;
        existing.lastDate = day.date;
        existing.lastEpochDay = dayEpoch;
        existing.lastOrder = orderCounter;
        existing.lastAmountLabel = lastAmountLabel;
        existing.lastMeal = entry.meal;
        existing.lastUnits = entry.numberOfUnits;
        existing.lastAmount = amountModel.amount;
        existing.lastAmountUnit = amountModel.unit;
        existing.lastServingDescription = entry.servingDescription;
        existing.lastCalories = entry.calories;
        existing.lastProtein = entry.protein;
        existing.lastCarbs = entry.carbs;
        existing.lastFat = entry.fat;
        existing.servingId = entry.servingId ?? existing.servingId;
        existing.brandName = customMatch?.brandName ?? entry.brandName ?? existing.brandName;
      } else {
        byKey.set(key, {
          key,
          foodId: customMatch ? customMatch.boundFoodId : entry.foodId,
          servingId: entry.servingId ?? customMatch?.boundServingId,
          name: displayName,
          brandName: customMatch?.brandName ?? entry.brandName,
          lastAmountLabel,
          lastMeal: entry.meal,
          lastUnits: entry.numberOfUnits,
          lastAmount: amountModel.amount,
          lastAmountUnit: amountModel.unit,
          lastServingDescription: entry.servingDescription,
          lastCalories: entry.calories,
          lastProtein: entry.protein,
          lastCarbs: entry.carbs,
          lastFat: entry.fat,
          frequency: 1,
          lastDate: day.date,
          lastEpochDay: dayEpoch,
          lastOrder: orderCounter,
          isCustom: Boolean(customMatch),
          customFoodId: customMatch?.id,
          isFavorite: false,
        });
      }
    }
  }

  // Overlay persisted favorites so pinned items ALWAYS appear and rank first,
  // even after deleting a diary entry or when the 14-day window has no entries for them.
  for (const fav of favorites) {
    let matched: Accumulator | undefined = byKey.get(fav.key);
    if (!matched) {
      for (const acc of byKey.values()) {
        if (isSameFavorite(acc, fav)) {
          matched = acc;
          break;
        }
      }
    }

    if (matched) {
      matched.isFavorite = true;
      matched.favoritePinnedAt = fav.pinnedAt;
    } else {
      byKey.set(fav.key, {
        key: fav.key,
        foodId: fav.foodId,
        servingId: fav.servingId,
        name: fav.name,
        brandName: fav.brandName,
        lastAmountLabel: fav.lastAmountLabel,
        lastMeal: fav.lastMeal,
        lastUnits: fav.lastUnits,
        lastAmount: fav.lastAmount,
        lastAmountUnit: fav.lastAmountUnit,
        lastServingDescription: fav.lastServingDescription,
        lastCalories: fav.lastCalories,
        lastProtein: fav.lastProtein,
        lastCarbs: fav.lastCarbs,
        lastFat: fav.lastFat,
        frequency: 0,
        lastDate: '',
        lastEpochDay: 0,
        lastOrder: 0,
        isCustom: fav.isCustom,
        customFoodId: fav.customFoodId,
        isFavorite: true,
        favoritePinnedAt: fav.pinnedAt,
      });
    }
  }

  const localeTag = getActiveLocaleTag();
  const ranked = [...byKey.values()].sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) {
      return a.isFavorite ? -1 : 1;
    }
    if (a.isFavorite && b.isFavorite) {
      const pinA = a.favoritePinnedAt ?? 0;
      const pinB = b.favoritePinnedAt ?? 0;
      if (pinA !== pinB) return pinA - pinB;
    }
    if (b.frequency !== a.frequency) return b.frequency - a.frequency;
    if (b.lastEpochDay !== a.lastEpochDay) return b.lastEpochDay - a.lastEpochDay;
    if (b.lastOrder !== a.lastOrder) return b.lastOrder - a.lastOrder;
    return a.name.localeCompare(b.name, localeTag);
  });

  return ranked.slice(0, limit).map(item => ({
    key: item.key,
    foodId: item.foodId,
    servingId: item.servingId,
    name: item.name,
    brandName: item.brandName,
    lastAmountLabel: item.lastAmountLabel,
    chipLabel: `${item.name} · ${item.lastAmountLabel}`,
    composerPrefillText: `${item.lastAmountLabel} ${item.name}`,
    ...(item.lastMeal ? { lastMeal: item.lastMeal } : {}),
    frequency: item.frequency,
    lastDate: item.lastDate,
    lastEpochDay: item.lastEpochDay,
    isCustom: item.isCustom,
    ...(item.customFoodId ? { customFoodId: item.customFoodId } : {}),
    ...(item.lastUnits !== undefined ? { lastUnits: item.lastUnits } : {}),
    ...(item.lastAmount !== undefined ? { lastAmount: item.lastAmount } : {}),
    ...(item.lastAmountUnit !== undefined ? { lastAmountUnit: item.lastAmountUnit } : {}),
    ...(item.lastServingDescription !== undefined
      ? { lastServingDescription: item.lastServingDescription }
      : {}),
    ...(item.lastCalories !== undefined ? { lastCalories: item.lastCalories } : {}),
    ...(item.lastProtein !== undefined ? { lastProtein: item.lastProtein } : {}),
    ...(item.lastCarbs !== undefined ? { lastCarbs: item.lastCarbs } : {}),
    ...(item.lastFat !== undefined ? { lastFat: item.lastFat } : {}),
    isFavorite: item.isFavorite,
    ...(item.favoritePinnedAt !== undefined ? { favoritePinnedAt: item.favoritePinnedAt } : {}),
  }));
}

/**
 * Reads the cached 14-day window from `nutritionStore` + AsyncStorage favorites
 * (ZERO network calls) and computes ranked recent, frequent & favorite food chips.
 */
export async function readRecentFrequentFoodsFromCache(
  store: NutritionStore,
  endDate: string,
  options: {
    days?: number;
    limit?: number;
    customFoods?: readonly CustomBrandedFood[];
    favorites?: readonly FavoriteFoodRecord[];
    now?: number;
    todayDate?: string;
  } = {}
): Promise<RecentFrequentFood[]> {
  const [cachedWindow, customFoods, favorites] = await Promise.all([
    store.readCachedWindow(endDate, {
      days: options.days ?? RECENT_FOODS_WINDOW_DAYS,
      now: options.now,
      todayDate: options.todayDate,
    }),
    options.customFoods ? Promise.resolve(options.customFoods) : loadCustomFoods(),
    options.favorites ? Promise.resolve(options.favorites) : loadFavoriteFoods(),
  ]);

  const days = cachedWindow?.days ?? [];
  if (days.length === 0 && favorites.length === 0) {
    return [];
  }

  // Unit-exact amount labels: read authoritative serving metadata from the
  // permanent food cache only (never the network).
  const foodDetails = new Map<string, FoodDetail>();
  if (store.peekCachedFood) {
    const ids: string[] = [];
    for (const day of days) {
      for (const entry of day.entries) {
        const id = (entry.foodId ?? '').trim();
        if (id && entry.servingId && !ids.includes(id)) ids.push(id);
        if (ids.length >= 24) break;
      }
      if (ids.length >= 24) break;
    }
    await Promise.all(
      ids.map(async id => {
        try {
          const detail = await store.peekCachedFood(id);
          if (detail && detail.servings.length > 0) foodDetails.set(id, detail);
        } catch {
          // Ignore cache read failure; labels fall back to description parsing.
        }
      })
    );
  }

  return computeRecentFrequentFoods(days, customFoods, {
    limit: options.limit ?? RECENT_FOODS_LIMIT,
    favorites,
    foodDetails,
  });
}

// --- One-Tap Re-Log Straight to Confirm Sheet ---

function parseAmountLabelFallback(label: string): { units: number; servingDescription: string } {
  const trimmed = label.trim();
  const match = /^(\d+(?:[.,]\d+)?)\s*(.*)$/.exec(trimmed);
  if (match) {
    const parsedNum = Number(match[1].replace(',', '.'));
    const units = Number.isFinite(parsedNum) && parsedNum > 0 ? parsedNum : 100;
    const unitPart = match[2].trim();
    return {
      units,
      servingDescription: unitPart ? `${units} ${unitPart}` : `${units} g`,
    };
  }
  return { units: 100, servingDescription: trimmed || '100 g' };
}

/**
 * Converts a tapped `RecentFrequentFood` chip straight into a ready-to-confirm
 * `ConfirmItem` with the prior amount filled AND `autoFocusAmount: true` so
 * the confirm sheet opens immediately with the amount field focused (one tap
 * fewer than going through the text composer).
 *
 * Hard invariant: ZERO network calls and NEVER performs a silent write.
 */
export function buildConfirmItemFromRecentFood(
  item: RecentFrequentFood,
  meal: MealType,
  options: { foodDetail?: FoodDetail | null } = {}
): ConfirmItem {
  const fallback = parseAmountLabelFallback(item.lastAmountLabel);
  const storedUnits =
    typeof item.lastUnits === 'number' && Number.isFinite(item.lastUnits) && item.lastUnits > 0
      ? item.lastUnits
      : fallback.units;
  const numericLastAmount =
    typeof item.lastAmount === 'number' && Number.isFinite(item.lastAmount) && item.lastAmount > 0
      ? item.lastAmount
      : null;

  // With authoritative metadata the raw stored units are replayed and the serving
  // math rebuilds grams. Without metadata, replay the resolved amount in its own
  // unit family so it is never mistaken for grams.
  const numberOfUnits = options.foodDetail
    ? storedUnits
    : numericLastAmount !== null && item.lastAmountUnit
      ? numericLastAmount
      : storedUnits;

  const servingDescription =
    item.lastServingDescription && item.lastServingDescription.trim().length > 0
      ? item.lastServingDescription.trim()
      : numericLastAmount !== null && item.lastAmountUnit && item.lastAmountUnit !== 'count'
        ? `${numericLastAmount} ${item.lastAmountUnit}`
        : fallback.servingDescription;

  const syntheticEntry: DiaryEntry = {
    entryId: `recent:${item.key}`,
    foodId: item.foodId,
    servingId: item.servingId,
    name: item.name,
    brandName: item.brandName,
    meal,
    servingDescription,
    numberOfUnits,
    calories: item.lastCalories ?? 0,
    protein: item.lastProtein ?? 0,
    carbs: item.lastCarbs ?? 0,
    fat: item.lastFat ?? 0,
  };

  const foodDetails = new Map<string, FoodDetail>();
  if (options.foodDetail) {
    foodDetails.set(item.foodId, options.foodDetail);
  }

  const [confirmItem] = buildConfirmItemsFromDiaryEntries([syntheticEntry], meal, {
    foodDetails,
  });
  const candidates = item.isCustom
    ? confirmItem.candidates.map(cand => ({
        ...cand,
        foodType: CUSTOM_FOOD_TYPE,
      }))
    : confirmItem.candidates;

  return {
    ...confirmItem,
    candidates,
    autoFocusAmount: true,
    selectionReason: 'history_preference',
    entryNameOverride: item.name,
  };
}

export interface QuickRelogConfirmSession {
  phase: 'REVIEWING';
  meal: MealType;
  rawText: string;
  items: ConfirmItem[];
  autoFocusFirstAmount: true;
}

/**
 * Builds a complete confirm-sheet session directly from a recent/favorite food chip
 * without routing through the text composer or making a network search call.
 */
export function buildQuickRelogConfirmSession(
  item: RecentFrequentFood,
  meal: MealType,
  options: { foodDetail?: FoodDetail | null } = {}
): QuickRelogConfirmSession {
  return {
    phase: 'REVIEWING',
    meal,
    rawText: item.composerPrefillText,
    items: [buildConfirmItemFromRecentFood(item, meal, options)],
    autoFocusFirstAmount: true,
  };
}

export interface QuickRelogFoodSource {
  /** Non-network permanent-cache read (preferred). */
  peekCachedFood?: (foodId: string) => Promise<FoodDetail | null>;
  /** Network-capable read; may throw when the food was deleted or the device is offline. */
  getFood?: (foodId: string) => Promise<FoodDetail>;
}

export type QuickRelogResolution =
  | {
      kind: 'confirm';
      meal: MealType;
      session: QuickRelogConfirmSession;
    }
  | {
      kind: 'composer_fallback';
      meal: MealType;
      /** Localized notice shown to the user after the composer prefill fallback. */
      message: string;
      composerPrefillText: string;
    };

/** Localized copy for a chip whose stored food can no longer be resolved. */
export function formatQuickRelogUnavailableMessage(foodName: string): string {
  return pick(
    `${foodName} FatSecret'te bulunamadı; miktarı yazı alanına eklendi.`,
    `${foodName} wasn't found in FatSecret; its amount was added to the input.`
  );
}

/**
 * Resolves a tapped recent/favorite chip into a ready confirm-sheet session using the
 * stored `foodId`/`servingId`/amount — never by re-parsing free text.
 *
 * Reads the permanent food cache first, then the network. When the food cannot be
 * resolved (deleted from FatSecret, or offline with no cache) it returns an explicit
 * `composer_fallback` outcome so the caller can prefill the text composer with a
 * localized message instead of opening an empty sheet or crashing.
 *
 * This function performs reads only: it NEVER logs food and NEVER mutates the diary.
 */
export async function resolveQuickRelogFromRecentFood(
  item: RecentFrequentFood,
  fallbackMeal: MealType,
  source: QuickRelogFoodSource
): Promise<QuickRelogResolution> {
  const meal = item.lastMeal ?? fallbackMeal;
  const foodId = (item.foodId ?? '').trim();

  const fallback = (): QuickRelogResolution => ({
    kind: 'composer_fallback',
    meal,
    message: formatQuickRelogUnavailableMessage(item.name),
    composerPrefillText: item.composerPrefillText,
  });

  if (!foodId) return fallback();

  let foodDetail: FoodDetail | null = null;
  if (source.peekCachedFood) {
    try {
      foodDetail = await source.peekCachedFood(foodId);
    } catch {
      foodDetail = null;
    }
  }
  if ((!foodDetail || foodDetail.servings.length === 0) && source.getFood) {
    try {
      foodDetail = await source.getFood(foodId);
    } catch {
      foodDetail = null;
    }
  }
  if (!foodDetail || foodDetail.servings.length === 0) return fallback();

  return {
    kind: 'confirm',
    meal,
    session: buildQuickRelogConfirmSession(item, meal, { foodDetail }),
  };
}

/**
 * Prefills (or appends to) the composer text when a caller explicitly wants text insertion.
 * Kept for backwards compatibility; one-tap re-log flows should prefer `buildQuickRelogConfirmSession`.
 * Never triggers a silent write — the user still confirms through the confirm sheet.
 */
export function buildComposerTextWithRecentFood(
  currentText: string,
  item: RecentFrequentFood
): string {
  const trimmed = currentText.trim();
  if (!trimmed) {
    return item.composerPrefillText;
  }
  const cleanCurrent = trimmed.replace(/[,\s]+$/, '');
  return `${cleanCurrent}, ${item.composerPrefillText}`;
}
