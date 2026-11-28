/**
 * Recent & frequent foods selector derived exclusively from the cached 14-day
 * diary window in `nutritionStore` + local `CustomBrandedFood` records.
 *
 * Hard invariants:
 * - Zero network calls: reads only from `store.readCachedWindow` + AsyncStorage custom foods.
 * - Ranked by frequency (descending), then recency (most recent date & entry order).
 * - Shows food name + last amount used (e.g. "Tavuk Göğsü · 150 g").
 * - Custom foods ("Özel Kayıt") rank cleanly with `isCustom: true` and their own badge.
 * - Always reflects deletes/edits immediately because unverified & invalidated days are skipped.
 */

import { foldTurkishDiacritics } from './client';
import { dateToEpochDay } from './date';
import { CustomBrandedFood, loadCustomFoods } from './searchCustomFoods';
import { NutritionStore } from './store';
import { DiaryDay, DiaryEntry, RecentFrequentFood } from './types';

export const RECENT_FOODS_LIMIT = 8;
export const RECENT_FOODS_WINDOW_DAYS = 14;

function formatAmountNumber(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 1;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

/**
 * Extracts a clean Turkish amount string for a logged `DiaryEntry`,
 * e.g. `"150 g"`, `"200 ml"`, `"2 adet"`, `"1 dilim"`, `"1 porsiyon"`.
 * Designed to round-trip cleanly through `parseMealInput`.
 */
export function formatEntryAmountLabel(entry: DiaryEntry): string {
  const units = entry.numberOfUnits > 0 ? entry.numberOfUnits : 1;
  const numStr = formatAmountNumber(units);
  const desc = (entry.servingDescription ?? '').trim();

  // Pure or leading gram description: "150 g", "150 g Tavuk Göğsü", "100 gr ..."
  const gramMatch = /^\s*(\d+(?:[.,]\d+)?)\s*(g|gr|gram|grams)\b/i.exec(desc);
  if (gramMatch || desc.toLowerCase() === 'g') {
    return `${numStr} g`;
  }

  // Pure or leading ml description: "200 ml", "200 ml Süt"
  const mlMatch = /^\s*(\d+(?:[.,]\d+)?)\s*(ml|milliliters?|millilitres?)\b/i.exec(desc);
  if (mlMatch || desc.toLowerCase() === 'ml') {
    return `${numStr} ml`;
  }

  // Leading oz description
  const ozMatch = /^\s*(\d+(?:[.,]\d+)?)\s*(oz|ounces?)\b/i.exec(desc);
  if (ozMatch) {
    return `${numStr} oz`;
  }

  // Known count units at start of description (e.g. "2 large Egg", "1 cup Rice", "2 slices Bread")
  const countUnitMatch =
    /^\s*\d+(?:[.,]\d+)?\s*(cups?|bardak|slices?|dilim|pieces?|adet|tane|large|medium|small|extra\s+large|whole|scoops?|ölçek|olcek|tbsp|tablespoons?|tsp|teaspoons?|bowls?|kase|packs?|paket|cans?|kutu|bottles?|şişe|sise|bars?|servings?|porsiyon)\b/i.exec(
      desc
    );

  if (countUnitMatch) {
    const rawUnit = countUnitMatch[1].toLowerCase().replace(/\s+/g, ' ');
    if (rawUnit.startsWith('cup') || rawUnit === 'bardak') return `${numStr} bardak`;
    if (rawUnit.startsWith('slice') || rawUnit === 'dilim') return `${numStr} dilim`;
    if (
      rawUnit.startsWith('piece') ||
      rawUnit === 'adet' ||
      rawUnit === 'tane' ||
      rawUnit === 'large' ||
      rawUnit === 'medium' ||
      rawUnit === 'small' ||
      rawUnit === 'extra large' ||
      rawUnit === 'whole'
    ) {
      return `${numStr} adet`;
    }
    if (rawUnit.startsWith('scoop') || rawUnit === 'ölçek' || rawUnit === 'olcek') {
      return `${numStr} ölçek`;
    }
    if (rawUnit === 'tbsp' || rawUnit.startsWith('tablespoon')) {
      return `${numStr} yemek kaşığı`;
    }
    if (rawUnit === 'tsp' || rawUnit.startsWith('teaspoon')) {
      return `${numStr} çay kaşığı`;
    }
    if (rawUnit.startsWith('bowl') || rawUnit === 'kase') return `${numStr} kase`;
    if (rawUnit.startsWith('pack') || rawUnit === 'paket') return `${numStr} paket`;
    if (rawUnit.startsWith('can') || rawUnit === 'kutu') return `${numStr} kutu`;
    if (rawUnit.startsWith('bottle') || rawUnit === 'şişe' || rawUnit === 'sise') {
      return `${numStr} şişe`;
    }
    if (rawUnit.startsWith('bar')) return `${numStr} bar`;
    return `${numStr} porsiyon`;
  }

  // Fallback: if description mentions "(150 g)" or "150 g" inside, prefer gram units only if
  // measurement itself is gram-based; otherwise default to "porsiyon" or "adet".
  return `${numStr} porsiyon`;
}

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
 * Pure aggregation over cached `DiaryDay[]` (typically the last 14 days) and local
 * `CustomBrandedFood[]`. Ranks foods by frequency (descending), then recency
 * (most recent calendar day, then most recent entry order).
 */
export function computeRecentFrequentFoods(
  days: readonly DiaryDay[],
  customFoods: readonly CustomBrandedFood[] = [],
  options: { limit?: number } = {}
): RecentFrequentFood[] {
  const limit = Math.max(1, Math.floor(options.limit ?? RECENT_FOODS_LIMIT));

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
    frequency: number;
    lastDate: string;
    lastEpochDay: number;
    lastOrder: number;
    isCustom: boolean;
    customFoodId?: string;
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
      const lastAmountLabel = formatEntryAmountLabel(entry);
      const existing = byKey.get(key);

      if (existing) {
        existing.frequency += 1;
        existing.lastDate = day.date;
        existing.lastEpochDay = dayEpoch;
        existing.lastOrder = orderCounter;
        existing.lastAmountLabel = lastAmountLabel;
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
          frequency: 1,
          lastDate: day.date,
          lastEpochDay: dayEpoch,
          lastOrder: orderCounter,
          isCustom: Boolean(customMatch),
          customFoodId: customMatch?.id,
        });
      }
    }
  }

  const ranked = [...byKey.values()].sort((a, b) => {
    if (b.frequency !== a.frequency) return b.frequency - a.frequency;
    if (b.lastEpochDay !== a.lastEpochDay) return b.lastEpochDay - a.lastEpochDay;
    if (b.lastOrder !== a.lastOrder) return b.lastOrder - a.lastOrder;
    return a.name.localeCompare(b.name, 'tr-TR');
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
    frequency: item.frequency,
    lastDate: item.lastDate,
    lastEpochDay: item.lastEpochDay,
    isCustom: item.isCustom,
    ...(item.customFoodId ? { customFoodId: item.customFoodId } : {}),
  }));
}

/**
 * Reads the cached 14-day window from `nutritionStore` (ZERO network calls) and
 * computes up to 8 ranked recent & frequent food chips.
 */
export async function readRecentFrequentFoodsFromCache(
  store: NutritionStore,
  endDate: string,
  options: {
    days?: number;
    limit?: number;
    customFoods?: readonly CustomBrandedFood[];
    now?: number;
    todayDate?: string;
  } = {}
): Promise<RecentFrequentFood[]> {
  const [cachedWindow, customFoods] = await Promise.all([
    store.readCachedWindow(endDate, {
      days: options.days ?? RECENT_FOODS_WINDOW_DAYS,
      now: options.now,
      todayDate: options.todayDate,
    }),
    options.customFoods ? Promise.resolve(options.customFoods) : loadCustomFoods(),
  ]);

  if (!cachedWindow || cachedWindow.days.length === 0) {
    return [];
  }

  return computeRecentFrequentFoods(cachedWindow.days, customFoods, {
    limit: options.limit ?? RECENT_FOODS_LIMIT,
  });
}

/**
 * Prefills (or appends to) the composer text when the user taps a recent-food chip.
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
