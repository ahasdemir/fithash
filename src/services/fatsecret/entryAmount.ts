/**
 * Unit-aware amount resolution for logged FatSecret diary entries.
 *
 * A diary entry stores `numberOfUnits` **relative to its serving definition** —
 * not necessarily in raw grams. Replaying a stored entry by copying
 * `numberOfUnits` straight into `grams` therefore under/over-logs every food whose
 * serving is not 1 g (e.g. a "1 porsiyon (5 g)" serving logged as 2 units is 10 g,
 * not 2 g).
 *
 * This module is the single source of truth for converting a `DiaryEntry` back into
 * an editable amount + authoritative serving, used by:
 * - `buildConfirmItemsFromDiaryEntries` ("Dünün aynısı")
 * - recent/favorite one-tap re-log chips
 * - `deriveEntryEditModel` (edit sheet)
 *
 * Invariants:
 * - Authoritative `getFood` serving metadata always wins when available.
 * - `numberOfUnits * gramsPerUnit` mirrors FatSecret's own serving math (`units.ts`).
 * - A missing `servingId` is NEVER fabricated as `'default'`; it is reported through
 *   `needsReviewReason` so the confirm sheet can ask the user instead of sending a
 *   request FatSecret rejects with HTTP 400.
 */

import {
  DiaryEntry,
  FoodDetail,
  ServingOption,
} from './types';
import {
  getServingGramsPerUnit,
  isGramBasedServing,
  isMlBasedServing,
} from './units';

export type EntryAmountUnit = 'g' | 'ml' | 'count';

export interface DiaryEntryAmountModel {
  /** Serving definition to use for display, conversion and logging. */
  serving: ServingOption;
  /** Authoritative FatSecret serving id, or `null` when unknown. */
  servingId: string | null;
  /** True when `serving` came from cached `getFood` metadata. */
  isAuthoritativeServing: boolean;
  inputMode: 'grams' | 'count';
  /** Amount in the active mode: grams, millilitres, or serving count. */
  amount: number;
  /** Unit family of `amount`. */
  unit: EntryAmountUnit;
  /** Unit label shown in the UI (`g`, `ml`, or the serving unit). */
  unitLabel: string;
  /** Total weight of this entry in grams when derivable. */
  totalGrams: number | null;
  /** Non-null when the entry cannot be replayed safely without user review. */
  needsReviewReason: 'SERVING_METADATA_MISSING' | null;
}

const LEADING_METRIC_RE =
  /^\s*(\d+(?:[.,]\d+)?)\s*(g|gr|grams?|ml|milliliters?|millilitres?)(?:\s|$|\(|\))/i;

function roundAmount(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Parses a leading metric token such as `"150 g"` or `"5 ml Ayran"`.
 */
export function parseLeadingMetricDescription(
  description: string
): { value: number; unit: 'g' | 'ml' } | null {
  const match = LEADING_METRIC_RE.exec((description ?? '').trim());
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return null;
  const token = match[2].toLowerCase();
  const unit: 'g' | 'ml' = token.startsWith('g') ? 'g' : 'ml';
  return { value, unit };
}

/**
 * Builds a synthetic serving that represents the WHOLE logged entry (its calories
 * are the entry total), so `computeMacrosForAmount` scales it at ratio 1.
 */
function buildWholeEntryServing(
  entry: DiaryEntry,
  params: {
    description: string;
    metricUnit: 'g' | 'ml' | null;
    totalAmount: number;
    baseUnits: number;
  }
): ServingOption {
  const { description, metricUnit, totalAmount, baseUnits } = params;
  return {
    servingId: entry.servingId ?? '',
    description: description || (metricUnit ? `${totalAmount} ${metricUnit}` : '1 porsiyon'),
    measurementDescription: metricUnit ?? undefined,
    metricAmount: metricUnit ? totalAmount : undefined,
    metricUnit: metricUnit ?? undefined,
    // `numberOfUnits` defines the base the entry's macros belong to. For metric
    // servings that base is the total amount (grams/ml == number_of_units);
    // for count servings it is the stored unit count.
    numberOfUnits: metricUnit ? totalAmount : baseUnits,
    calories: entry.calories,
    protein: entry.protein,
    carbs: entry.carbs,
    fat: entry.fat,
    isGramBased: metricUnit === 'g',
    isMlBased: metricUnit === 'ml',
    supportsGrams: metricUnit === 'g',
  };
}

function fromAuthoritativeServing(
  entry: DiaryEntry,
  serving: ServingOption,
  units: number
): DiaryEntryAmountModel {
  const servingId = serving.servingId || entry.servingId || null;

  if (isGramBasedServing(serving)) {
    const grams = roundAmount(units);
    return {
      serving,
      servingId,
      isAuthoritativeServing: true,
      inputMode: 'grams',
      amount: grams,
      unit: 'g',
      unitLabel: 'g',
      totalGrams: grams,
      needsReviewReason: servingId ? null : 'SERVING_METADATA_MISSING',
    };
  }

  if (isMlBasedServing(serving) && !isGramBasedServing(serving)) {
    const ml = roundAmount(units);
    return {
      serving,
      servingId,
      isAuthoritativeServing: true,
      inputMode: 'grams',
      amount: ml,
      unit: 'ml',
      unitLabel: 'ml',
      totalGrams: null,
      needsReviewReason: servingId ? null : 'SERVING_METADATA_MISSING',
    };
  }

  const gramsPerUnit = getServingGramsPerUnit(serving);
  if (gramsPerUnit !== null && gramsPerUnit > 0) {
    const grams = roundAmount(units * gramsPerUnit);
    return {
      serving,
      servingId,
      isAuthoritativeServing: true,
      inputMode: 'grams',
      amount: grams,
      unit: 'g',
      unitLabel: 'g',
      totalGrams: grams,
      needsReviewReason: servingId ? null : 'SERVING_METADATA_MISSING',
    };
  }

  const count = Math.round(units * 100) / 100;
  return {
    serving,
    servingId,
    isAuthoritativeServing: true,
    inputMode: 'count',
    amount: count,
    unit: 'count',
    unitLabel: serving.measurementDescription || 'porsiyon',
    totalGrams: null,
    needsReviewReason: servingId ? null : 'SERVING_METADATA_MISSING',
  };
}

/**
 * Fallback used when `getFood` metadata is unavailable (offline / permanent cache
 * miss). Extracts the metric amount from the entry's own serving description,
 * e.g. `"5 g"` + `numberOfUnits = 30` -> 150 g, without ever equating
 * `numberOfUnits` to grams unless the description proves it.
 */
function fromServingDescription(entry: DiaryEntry, units: number): DiaryEntryAmountModel {
  const description = (entry.servingDescription ?? '').trim();
  const metric = parseLeadingMetricDescription(description);
  const servingId = entry.servingId?.trim() ? entry.servingId : null;

  if (metric) {
    const sameAsUnits = Math.abs(metric.value - units) <= 0.01;
    // Description already describes this entry's total ("150 g" with 150 units),
    // otherwise each stored unit is one description-sized serving ("5 g" x 30).
    const totalAmount = roundAmount(sameAsUnits ? units : metric.value * units);
    const serving = buildWholeEntryServing(entry, {
      description,
      metricUnit: metric.unit,
      totalAmount,
      baseUnits: units,
    });
    return {
      serving,
      servingId,
      isAuthoritativeServing: false,
      inputMode: 'grams',
      amount: totalAmount,
      unit: metric.unit,
      unitLabel: metric.unit,
      totalGrams: metric.unit === 'g' ? totalAmount : null,
      needsReviewReason: servingId ? null : 'SERVING_METADATA_MISSING',
    };
  }

  // Pure count serving ("2 bar", "1 large", "3 dilim").
  const serving = buildWholeEntryServing(entry, {
    description,
    metricUnit: null,
    totalAmount: units,
    baseUnits: units,
  });
  return {
    serving,
    servingId,
    isAuthoritativeServing: false,
    inputMode: 'count',
    amount: Math.round(units * 100) / 100,
    unit: 'count',
    unitLabel: serving.measurementDescription || 'porsiyon',
    totalGrams: null,
    needsReviewReason: servingId ? null : 'SERVING_METADATA_MISSING',
  };
}

/**
 * Resolves the authoritative amount + serving for a diary entry.
 */
export function resolveDiaryEntryAmountModel(
  entry: DiaryEntry,
  foodDetail?: FoodDetail | null
): DiaryEntryAmountModel {
  const units = entry.numberOfUnits > 0 ? entry.numberOfUnits : 1;
  const authoritative =
    foodDetail && entry.servingId
      ? foodDetail.servings.find(s => s.servingId === entry.servingId)
      : undefined;

  if (authoritative) {
    return fromAuthoritativeServing(entry, authoritative, units);
  }
  return fromServingDescription(entry, units);
}

/** Source capable of hydrating authoritative serving metadata for a food id. */
export interface FoodDetailSource {
  /** Non-network permanent-cache read (preferred). */
  peekCachedFood?: (foodId: string) => Promise<FoodDetail | null>;
  /** Network-capable read; may throw when offline. */
  getFood?: (foodId: string) => Promise<FoodDetail>;
}

/**
 * Hydrates `foodId -> FoodDetail` for a list of diary entries using the permanent
 * cache first and a network read second. Never throws; missing entries are skipped
 * so the caller falls back to description-based parsing.
 */
export async function hydrateFoodDetailsForEntries(
  entries: readonly DiaryEntry[],
  source: FoodDetailSource,
  options: { limit?: number } = {}
): Promise<Map<string, FoodDetail>> {
  const limit = Math.max(1, options.limit ?? 16);
  const ids: string[] = [];
  for (const entry of entries) {
    const id = (entry.foodId ?? '').trim();
    if (!id || !entry.servingId) continue;
    if (!ids.includes(id)) ids.push(id);
    if (ids.length >= limit) break;
  }

  const details = new Map<string, FoodDetail>();
  await Promise.all(
    ids.map(async id => {
      if (source.peekCachedFood) {
        try {
          const cached = await source.peekCachedFood(id);
          if (cached && cached.servings.length > 0) {
            details.set(id, cached);
            return;
          }
        } catch {
          // Fall through to the network read.
        }
      }
      if (source.getFood) {
        try {
          const fetched = await source.getFood(id);
          if (fetched && fetched.servings.length > 0) {
            details.set(id, fetched);
          }
        } catch {
          // Offline: keep the description-based fallback.
        }
      }
    })
  );
  return details;
}

function formatAmountNumber(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 1;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

const COUNT_UNIT_RE =
  /^\s*\d+(?:[.,]\d+)?\s*(cups?|bardak|slices?|dilim|pieces?|adet|tane|large|medium|small|extra\s+large|whole|scoops?|ölçek|olcek|tbsp|tablespoons?|tsp|teaspoons?|bowls?|kase|packs?|paket|cans?|kutu|bottles?|şişe|sise|bars?|servings?|porsiyon)\b/i;

function formatCountUnit(description: string): string {
  const match = COUNT_UNIT_RE.exec((description ?? '').trim());
  if (!match) return 'porsiyon';
  const rawUnit = match[1].toLowerCase().replace(/\s+/g, ' ');
  if (rawUnit.startsWith('cup') || rawUnit === 'bardak') return 'bardak';
  if (rawUnit.startsWith('slice') || rawUnit === 'dilim') return 'dilim';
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
    return 'adet';
  }
  if (rawUnit.startsWith('scoop') || rawUnit === 'ölçek' || rawUnit === 'olcek') return 'ölçek';
  if (rawUnit === 'tbsp' || rawUnit.startsWith('tablespoon')) return 'yemek kaşığı';
  if (rawUnit === 'tsp' || rawUnit.startsWith('teaspoon')) return 'çay kaşığı';
  if (rawUnit.startsWith('bowl') || rawUnit === 'kase') return 'kase';
  if (rawUnit.startsWith('pack') || rawUnit === 'paket') return 'paket';
  if (rawUnit.startsWith('can') || rawUnit === 'kutu') return 'kutu';
  if (rawUnit.startsWith('bottle') || rawUnit === 'şişe' || rawUnit === 'sise') return 'şişe';
  if (rawUnit.startsWith('bar')) return 'bar';
  return 'porsiyon';
}

/**
 * Formats a resolved entry amount as a Turkish label, e.g. `"150 g"`, `"200 ml"`,
 * `"2 bar"`. Never prints a raw `numberOfUnits` as grams.
 */
export function formatAmountModelLabel(
  entry: DiaryEntry,
  model: DiaryEntryAmountModel
): string {
  const number = formatAmountNumber(model.amount);
  if (model.unit === 'g') return `${number} g`;
  if (model.unit === 'ml') return `${number} ml`;
  return `${number} ${formatCountUnit(entry.servingDescription)}`;
}
