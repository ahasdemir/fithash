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

import { isTurkishLanguage, pick } from '../../i18n/core';
import { unitDisplayLabel } from './parser';
import {
  ConfirmItem,
  DiaryEntry,
  FoodDetail,
  ResolvedFoodCandidate,
  ServingOption,
} from './types';
import {
  getServingGramsPerUnit,
  gramToUnits,
  isGramBasedServing,
  isMlBasedServing,
  mlToUnits,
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

const UNIT_LABEL_TR_TO_EN: Readonly<Record<string, string>> = {
  'yemek kaşığı': 'tbsp',
  'tatlı kaşığı': 'dessert spoon',
  'çay kaşığı': 'tsp',
  'su bardağı': 'glass',
  'çay bardağı': 'tea glass',
  fincan: 'cup',
  bardak: 'cup',
  kase: 'bowl',
  dilim: 'slice',
  adet: 'piece',
  porsiyon: 'serving',
  avuç: 'handful',
  kepçe: 'ladle',
  tabak: 'plate',
  ölçek: 'scoop',
  paket: 'pack',
  kutu: 'can',
  şişe: 'bottle',
  bar: 'bar',
  yarım: 'half',
};

const LEADING_TR_SERVING_UNIT_RE =
  /^(\s*\d+(?:[.,]\d+)?\s+)(yemek\s+kaşığı|yemek\s+kasigi|yemek\s+kaşık|yemek\s+kasik|tatlı\s+kaşığı|tatli\s+kasigi|tatlı\s+kaşık|tatli\s+kasik|çay\s+kaşığı|cay\s+kasigi|çay\s+kaşık|cay\s+kasik|su\s+bardağı|su\s+bardagi|çay\s+bardağı|cay\s+bardagi|kahve\s+fincanı|kahve\s+fincani|porsiyon|bardak|fincan|dilim|ölçek|olcek|kaşık|kasik|paket|kepçe|kepce|tabak|avuç|avuc|kase|adet|tane|kutu|şişe|sise)\b(.*)$/i;

function localizeUnitDisplay(label: string | null | undefined): string | null {
  if (!label) return null;
  if (isTurkishLanguage()) return label;
  return UNIT_LABEL_TR_TO_EN[label] ?? label;
}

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
    description:
      description || (metricUnit ? `${totalAmount} ${metricUnit}` : pick('1 porsiyon', '1 serving')),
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

function resolveNonMetricUnitLabel(
  rawUnit: string | null | undefined,
  fallbackDescription?: string | null
): string {
  const direct = unitDisplayLabel(rawUnit);
  if (direct && direct !== 'g' && direct !== 'ml') {
    return localizeUnitDisplay(direct) ?? direct;
  }
  if (fallbackDescription) {
    return formatCountUnit(fallbackDescription);
  }
  return pick('porsiyon', 'serving');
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
    unitLabel: resolveNonMetricUnitLabel(
      serving.measurementDescription,
      serving.description || entry.servingDescription
    ),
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
    unitLabel: resolveNonMetricUnitLabel(serving.measurementDescription, description),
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
  if (!match) return pick('porsiyon', 'serving');
  const rawUnit = match[1].toLowerCase().replace(/\s+/g, ' ');
  const trLabel = unitDisplayLabel(rawUnit) ?? 'porsiyon';
  return localizeUnitDisplay(trLabel) ?? pick('porsiyon', 'serving');
}

/**
 * Formats a resolved entry amount as a localized label, e.g. `"150 g"`, `"200 ml"`,
 * `"2 bar"`. Never prints a raw `numberOfUnits` as grams.
 */
export function formatAmountModelLabel(
  entry: DiaryEntry,
  model: DiaryEntryAmountModel
): string {
  const number = formatAmountNumber(model.amount);
  if (model.unit === 'g') return `${number} g`;
  if (model.unit === 'ml') return `${number} ml`;
  const unit = resolveNonMetricUnitLabel(model.unitLabel, entry.servingDescription);
  return `${number} ${unit}`;
}

/**
 * Returns the localized unit label for a confirm sheet item.
 * Guarantees that a serving/count item (`inputMode === 'count'`) NEVER returns `'g'` or `'ml'`,
 * and that ml-based liquids return `'ml'` instead of `'g'`.
 */
export function resolveConfirmItemUnitLabel(
  item: Pick<ConfirmItem, 'inputMode' | 'clause' | 'candidates' | 'selectedCandidateIndex'>,
  candidateOverride?: ResolvedFoodCandidate | null
): string {
  const candidate =
    candidateOverride !== undefined
      ? candidateOverride
      : item.candidates[item.selectedCandidateIndex];

  if (item.inputMode === 'grams') {
    if (candidate?.isMlBased && !candidate.supportsGrams) {
      return 'ml';
    }
    return 'g';
  }

  const fromMeasurement = unitDisplayLabel(candidate?.serving.measurementDescription);
  if (fromMeasurement && fromMeasurement !== 'g' && fromMeasurement !== 'ml') {
    return localizeUnitDisplay(fromMeasurement) ?? fromMeasurement;
  }

  const fromClause = unitDisplayLabel(item.clause?.unit);
  if (fromClause && fromClause !== 'g' && fromClause !== 'ml') {
    return localizeUnitDisplay(fromClause) ?? fromClause;
  }

  if (candidate?.serving.description) {
    return formatCountUnit(candidate.serving.description);
  }

  return pick('porsiyon', 'serving');
}

/**
 * Formats a confirm item's numeric amount together with its explicit localized unit family
 * (e.g. `"150 g"`, `"250 ml"`, `"2 porsiyon"`, `"1.5 dilim"`).
 * Never omits the unit and never renders a serving-based item as bare grams.
 */
export function formatConfirmItemAmount(
  item: Pick<
    ConfirmItem,
    'inputMode' | 'grams' | 'count' | 'clause' | 'candidates' | 'selectedCandidateIndex'
  >,
  candidateOverride?: ResolvedFoodCandidate | null
): string {
  const unit = resolveConfirmItemUnitLabel(item, candidateOverride);
  const raw = item.inputMode === 'count' ? item.count : item.grams;
  const formattedNumber = formatAmountNumber(raw);
  return `${formattedNumber} ${unit}`;
}

/**
 * Computes an approximate serving conversion hint for weight/volume inputs
 * (e.g. `"≈ 1.5 ölçek"` or `"≈ 1 bardak"`), supporting both gram-based and ml-based foods.
 */
export function formatConfirmItemConversionHint(
  item: Pick<ConfirmItem, 'inputMode' | 'grams' | 'candidates' | 'selectedCandidateIndex'>,
  candidateOverride?: ResolvedFoodCandidate | null
): string | null {
  const candidate =
    candidateOverride !== undefined
      ? candidateOverride
      : item.candidates[item.selectedCandidateIndex];
  if (!candidate || item.inputMode !== 'grams' || !Number.isFinite(item.grams) || item.grams <= 0) {
    return null;
  }
  const serving = candidate.serving;
  if (isGramBasedServing(serving)) return null;

  try {
    if (candidate.isMlBased && !candidate.supportsGrams) {
      if (isMlBasedServing(serving) && (serving.metricAmount ?? 0) <= 1.01) {
        return null;
      }
      const units = mlToUnits(item.grams, serving);
      const unitDesc = resolveNonMetricUnitLabel(
        serving.measurementDescription,
        serving.description
      );
      return `≈ ${formatAmountNumber(units)} ${unitDesc}`;
    }

    const units = gramToUnits(item.grams, serving);
    const unitDesc = resolveNonMetricUnitLabel(
      serving.measurementDescription,
      serving.description
    );
    return `≈ ${formatAmountNumber(units)} ${unitDesc}`;
  } catch {
    return null;
  }
}

const LEADING_SERVING_UNIT_RE =
  /^(\s*\d+(?:[.,]\d+)?\s+)(extra\s+large|tablespoons?|teaspoons?|milliliters?|millilitres?|servings?|portions?|packages?|bottles?|handfuls?|slices?|pieces?|scoops?|plates?|ladles?|bowls?|packs?|grams?|cups?|cans?|bars?|mugs?|tbsp|tsp|small|medium|large|whole|unit|units|box|boxes|kasik|olcek|avuc|kepce|sise|yemek\s+kasigi|tatli\s+kasigi|cay\s+kasigi|su\s+bardagi|cay\s+bardagi)\b(.*)$/i;

/**
 * Localizes FatSecret serving descriptions into the active language while preserving
 * trailing parenthetical weights (e.g. TR: `"1 serving (30 g)"` -> `"1 porsiyon (30 g)"`,
 * `"2 slices"` -> `"2 dilim"`, `"100 g"` -> `"100 g"`; EN preserves English descriptions
 * and translates Turkish serving units like `"1 porsiyon (30 g)"` -> `"1 serving (30 g)"`).
 */
export function localizeServingDescription(description: string | null | undefined): string {
  const trimmed = (description ?? '').trim();
  if (!trimmed) return '';

  if (isTurkishLanguage()) {
    const match = LEADING_SERVING_UNIT_RE.exec(trimmed);
    if (!match) {
      // Check standalone single-token unit (e.g. "serving" or "kasik")
      const mapped = unitDisplayLabel(trimmed);
      return mapped ?? trimmed;
    }
    const prefix = match[1];
    const unitToken = match[2];
    const rest = match[3] ?? '';
    const localized = unitDisplayLabel(unitToken) ?? unitToken;
    return `${prefix}${localized}${rest}`;
  }

  // English mode: translate Turkish serving unit tokens to English, preserve native English tokens.
  const trMatch = LEADING_TR_SERVING_UNIT_RE.exec(trimmed);
  if (trMatch) {
    const prefix = trMatch[1];
    const unitToken = trMatch[2];
    const rest = trMatch[3] ?? '';
    const trCanonical = unitDisplayLabel(unitToken);
    const localized = (trCanonical && UNIT_LABEL_TR_TO_EN[trCanonical]) || unitToken;
    return `${prefix}${localized}${rest}`;
  }
  const standaloneTr = unitDisplayLabel(trimmed);
  if (standaloneTr && UNIT_LABEL_TR_TO_EN[standaloneTr] && standaloneTr !== trimmed) {
    return UNIT_LABEL_TR_TO_EN[standaloneTr];
  }
  if (UNIT_LABEL_TR_TO_EN[trimmed.toLowerCase()]) {
    return UNIT_LABEL_TR_TO_EN[trimmed.toLowerCase()];
  }
  return trimmed;
}

export interface CandidateChipDensityDisplay {
  /** Compact visible density label, always including the unit denominator. */
  kcalLabel: string;
  /** Compact visible protein label, or empty string when unknown. */
  proteinLabel: string;
  /** Accessible localized phrase describing energy & unit family accurately. */
  accessibilityDensity: string;
}

/**
 * Formats candidate chip calorie/protein density so serving-only items are never
 * presented as bare kcal or falsely described as "100 gramda".
 */
export function formatCandidateChipDensity(
  candidate: ResolvedFoodCandidate
): CandidateChipDensityDisplay {
  if (candidate.kcalPer100g !== null) {
    const kcal = Math.round(candidate.kcalPer100g);
    const isMl = Boolean(candidate.isMlBased && !candidate.supportsGrams);
    const unitDenom = isMl ? '100 ml' : '100 g';
    const unitPhrase = isMl
      ? pick('100 mililitrede', 'per 100 ml')
      : pick('100 gramda', 'per 100 g');
    const proteinLabel =
      candidate.proteinPer100g !== null ? `P ${Math.round(candidate.proteinPer100g)} g` : '';
    const proteinA11y =
      candidate.proteinPer100g !== null
        ? pick(
            `, ${Math.round(candidate.proteinPer100g)} gram protein`,
            `, ${Math.round(candidate.proteinPer100g)} g protein`
          )
        : '';
    return {
      kcalLabel: `${kcal} kcal/${unitDenom}`,
      proteinLabel,
      accessibilityDensity: pick(
        `${unitPhrase} ${kcal} kalori${proteinA11y}`,
        `${kcal} calories ${unitPhrase}${proteinA11y}`
      ),
    };
  }

  const kcal = Math.round(candidate.serving.calories);
  const localizedServing =
    localizeServingDescription(candidate.serving.description) || pick('1 porsiyon', '1 serving');
  const proteinLabel =
    Number.isFinite(candidate.serving.protein) && candidate.serving.protein > 0
      ? `P ${formatAmountNumber(candidate.serving.protein)} g`
      : '';
  const proteinA11y =
    Number.isFinite(candidate.serving.protein) && candidate.serving.protein > 0
      ? pick(
          `, ${formatAmountNumber(candidate.serving.protein)} gram protein`,
          `, ${formatAmountNumber(candidate.serving.protein)} g protein`
        )
      : '';
  return {
    kcalLabel: `${kcal} kcal / ${localizedServing}`,
    proteinLabel,
    accessibilityDensity: pick(
      `${localizedServing} için ${kcal} kalori${proteinA11y}`,
      `${kcal} calories for ${localizedServing}${proteinA11y}`
    ),
  };
}
