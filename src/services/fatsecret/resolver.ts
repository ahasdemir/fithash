/**
 * Food resolution pipeline & 6-gate confidence classifier.
 *
 * For each parsed Turkish clause:
 * 1. Normalises Turkish text, checks local custom branded foods, and runs augmented
 *    dual-query search (normalised English + raw Turkish + brand-stripped fallback)
 *    with search-layer negative caching and local token-overlap + brand re-ranking.
 * 2. Hydrates top 3 unique candidates via `GET /food/:id` for authoritative servings.
 * 3. Derives cooked/raw/dry/brand/sauce qualifiers and kcal/100g density.
 * 4. Runs the 6 confidence gates from `docs/nutrition-logging-ui.md` so risky items
 *    (e.g. cooked vs raw chicken breast, dry vs cooked pasta, >25% kcal/100g spread)
 *    surface explicitly for one-tap human confirmation.
 */

import { FatSecretClient, foldTurkishDiacritics } from './client';
import { generateIdempotencyKey } from './logQueue';
import { parseMealInput } from './parser';
import type { NegativeSearchCache } from './searchCache';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  CustomBrandedFood,
} from './searchCustomFoods';
import { searchFoodsAugmented } from './searchEngine';
import {
  foldTurkishSearchText,
  stripTurkishSuffixes,
} from './searchNormalization';
import {
  ConfirmItem,
  ConfirmItemStatus,
  DiaryEntry,
  FoodDetail,
  FoodPreferenceRecord,
  FoodQualifier,
  FoodSearchResult,
  MealType,
  ParsedFoodClause,
  ResolvedFoodCandidate,
  ReviewReasonCode,
  ServingOption,
} from './types';
import {
  computeDensityPer100,
  computeMacrosForAmount,
  isMlBasedServing,
  selectDefaultServing,
  supportsGramConversion,
} from './units';

export * from './searchNormalization';
export * from './searchCache';
export * from './searchCustomFoods';
export * from './searchEngine';

const MAX_CONCURRENCY = 3;
const MAX_HYDRATED_CANDIDATES = 3;
const DEFAULT_FALLBACK_GRAMS = 100;

/**
 * High-variance staples where cooked vs raw or dry vs cooked swings kcal/100g dramatically.
 */
const MEAT_STAPLES = [
  'tavuk',
  'pilic',
  'chicken',
  'hindi',
  'turkey',
  'dana',
  'kiyma',
  'beef',
  'steak',
  'biftek',
  'kuzu',
  'lamb',
  'somon',
  'salmon',
  'balik',
  'fish',
  'meat',
];

const DRY_GRAIN_STAPLES = [
  'makarna',
  'pasta',
  'spaghetti',
  'penne',
  'pirinc',
  'pilav',
  'rice',
  'bulgur',
  'mercimek',
  'lentil',
  'nohut',
  'chickpea',
  'fasulye',
  'bean',
  'yulaf',
  'oat',
  'patates',
  'potato',
  'kinoa',
  'quinoa',
];

const SAUCE_KEYWORDS = [
  'sriracha',
  'sauce',
  'sos',
  'ketchup',
  'ketcap',
  'mayo',
  'mayonez',
  'mustard',
  'hardal',
  'vinegar',
  'sirke',
  'soy sauce',
  'soya sosu',
  'hot sauce',
  'barbecue',
  'bbq',
  'dressing',
  'spice',
  'baharat',
  'tuz',
  'salt',
  'pepper',
  'karabiber',
];

/** Plausible kcal/100g bands for common Turkish staples (Gate 4 sanity check). */
const DENSITY_PLAUSIBILITY_BANDS: ReadonlyArray<{
  keywords: readonly string[];
  min: number;
  max: number;
}> = [
  { keywords: ['yogurt', 'süzme yoğurt', 'suzme yogurt'], min: 35, max: 180 },
  { keywords: ['chicken breast', 'tavuk gogsu', 'pilic gogsu'], min: 95, max: 230 },
  { keywords: ['pasta', 'makarna'], min: 100, max: 410 },
  { keywords: ['rice', 'pirinc', 'pilav'], min: 95, max: 390 },
  { keywords: ['egg', 'yumurta'], min: 45, max: 230 },
  { keywords: ['milk', 'sut'], min: 25, max: 100 },
  { keywords: ['oats', 'yulaf'], min: 55, max: 430 },
  { keywords: ['banana', 'muz'], min: 70, max: 120 },
  { keywords: ['olive oil', 'zeytinyagi'], min: 750, max: 920 },
  { keywords: ['butter', 'tereyagi'], min: 650, max: 820 },
];

function containsAnyKeyword(foldedText: string, keywords: readonly string[]): boolean {
  return keywords.some(kw => {
    const foldedKw = foldTurkishDiacritics(kw);
    return foldedText.includes(foldedKw);
  });
}

function isDryGrainFood(foldedText: string): boolean {
  return containsAnyKeyword(foldedText, DRY_GRAIN_STAPLES);
}

function isHighVarianceStaple(foldedText: string): { isHighVariance: boolean; isDryGrain: boolean } {
  if (isDryGrainFood(foldedText)) {
    return { isHighVariance: true, isDryGrain: true };
  }
  if (containsAnyKeyword(foldedText, MEAT_STAPLES)) {
    return { isHighVariance: true, isDryGrain: false };
  }
  return { isHighVariance: false, isDryGrain: false };
}

/**
 * Derives a short Turkish qualifier pill (`Pişmiş`, `Çiğ`, `Kuru`, `Sos`, `Marka`, `Genel`,
 * or `Özel · <Marka>` for local custom-bound foods) from food metadata.
 */
export function deriveFoodQualifier(input: {
  name: string;
  description?: string;
  kcalPer100g: number | null;
  foodType?: string;
  brandName?: string;
}): FoodQualifier {
  if (input.foodType === CUSTOM_FOOD_TYPE) {
    return {
      kind: 'brand',
      label: input.brandName
        ? `Özel · ${input.brandName}`
        : CUSTOM_FOOD_UI_COPY.badgeLabel,
    };
  }

  const combined = foldTurkishDiacritics(`${input.name} ${input.description ?? ''}`);

  if (/\b(raw|uncooked|cig)\b/.test(combined)) {
    if (isDryGrainFood(combined)) {
      return { kind: 'dry', label: 'Kuru' };
    }
    return { kind: 'raw', label: 'Çiğ' };
  }

  if (/\b(dry|dry weight|kuru)\b/.test(combined)) {
    return { kind: 'dry', label: 'Kuru' };
  }

  if (
    /\b(cooked|grilled|baked|roasted|boiled|fried|steamed|broiled|braised|stewed|rotisserie|pismis|haslanmis|izgara)\b/.test(
      combined
    )
  ) {
    return { kind: 'cooked', label: 'Pişmiş' };
  }

  if (containsAnyKeyword(combined, SAUCE_KEYWORDS)) {
    return { kind: 'sauce', label: 'Sos' };
  }

  // Density heuristics for high-variance staples when text omits preparation state
  if (input.kcalPer100g !== null) {
    if (
      containsAnyKeyword(combined, ['chicken breast', 'turkey breast', 'tavuk gogsu', 'hindi gogsu'])
    ) {
      if (input.kcalPer100g < 130) return { kind: 'raw', label: 'Çiğ' };
      if (input.kcalPer100g >= 145) return { kind: 'cooked', label: 'Pişmiş' };
    } else if (isDryGrainFood(combined)) {
      if (input.kcalPer100g > 280) return { kind: 'dry', label: 'Kuru' };
      if (input.kcalPer100g < 180) return { kind: 'cooked', label: 'Pişmiş' };
    }
  }

  if (input.foodType === 'Brand' || input.brandName) {
    return { kind: 'brand', label: input.brandName || 'Marka' };
  }

  return { kind: 'generic', label: 'Genel' };
}

function buildCandidateFromDetail(
  detail: FoodDetail,
  preferMl: boolean,
  fallbackDescription?: string
): ResolvedFoodCandidate | null {
  const serving = selectDefaultServing(detail.servings, preferMl);
  if (!serving) return null;

  const density = computeDensityPer100(serving);
  const qualifier = deriveFoodQualifier({
    name: detail.name,
    description: `${serving.description} ${fallbackDescription ?? ''}`,
    kcalPer100g: density.kcalPer100,
    foodType: detail.foodType,
    brandName: detail.brandName,
  });

  return {
    foodId: detail.foodId,
    name: detail.name,
    brandName: detail.brandName,
    foodType: detail.foodType,
    serving,
    servings: detail.servings,
    kcalPer100g: density.kcalPer100,
    proteinPer100g: density.proteinPer100,
    carbsPer100g: density.carbsPer100,
    fatPer100g: density.fatPer100,
    qualifier,
    supportsGrams: supportsGramConversion(serving),
    isMlBased: isMlBasedServing(serving),
  };
}

/**
 * Hydrates a single `FoodSearchResult` into a `ResolvedFoodCandidate` via `GET /food/:id`.
 * For local custom branded foods (`foodType === 'Custom'`), hydrates authoritative servings
 * from the bound FatSecret generic food while preserving the custom product name and brand.
 * Exported for use by `FoodSearchFallbackModal` as well.
 */
export async function hydrateSearchResultCandidate(
  hit: FoodSearchResult,
  client: FatSecretClient,
  preferMl = false,
  signal?: AbortSignal
): Promise<ResolvedFoodCandidate | null> {
  if (hit.servings && hit.servings.length > 0) {
    return buildCandidateFromDetail(
      {
        foodId: hit.foodId,
        name: hit.name,
        brandName: hit.brandName,
        foodType: hit.foodType,
        servings: hit.servings,
      },
      preferMl,
      hit.description
    );
  }

  const detail = await client.getFood(hit.foodId, { signal });
  if (hit.foodType === CUSTOM_FOOD_TYPE) {
    return buildCandidateFromDetail(
      {
        foodId: detail.foodId || hit.foodId,
        name: hit.name,
        brandName: hit.brandName,
        foodType: CUSTOM_FOOD_TYPE,
        servings: detail.servings,
      },
      preferMl,
      hit.description
    );
  }

  return buildCandidateFromDetail(detail, preferMl, hit.description);
}

/**
 * Checks if hydrated candidates disagree by more than `threshold` (default 25%) on kcal/100g.
 */
export function hasCandidateDensitySpread(
  candidates: readonly ResolvedFoodCandidate[],
  threshold = 0.25
): boolean {
  const densities = candidates
    .map(c => c.kcalPer100g)
    .filter((v): v is number => v !== null && v > 0);
  if (densities.length < 2) return false;
  const minVal = Math.min(...densities);
  const maxVal = Math.max(...densities);
  return minVal > 0 && (maxVal - minVal) / minVal > threshold;
}

function getContentWords(text: string): string[] {
  const stop = new Set([
    'with',
    'and',
    'or',
    'in',
    'of',
    'the',
    'a',
    'an',
    'per',
    'plain',
    'style',
    've',
    'ile',
    'veya',
  ]);
  const raw = foldTurkishSearchText(text)
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 2 && !stop.has(w));
  const expanded = new Set<string>();
  for (const w of raw) {
    expanded.add(w);
    const stemmed = stripTurkishSuffixes(w);
    if (stemmed.length >= 2) {
      expanded.add(stemmed);
    }
  }
  return [...expanded];
}

function hasWordOverlap(
  resolvedQuery: string,
  candidateName: string,
  brandName?: string,
  originalFoodName?: string
): boolean {
  const qWords = getContentWords(`${resolvedQuery} ${originalFoodName ?? ''}`);
  if (qWords.length === 0) return true;
  const cWords = new Set(getContentWords(`${candidateName} ${brandName ?? ''}`));
  return qWords.some(
    w => cWords.has(w) || [...cWords].some(cw => cw.startsWith(w) || w.startsWith(cw))
  );
}

function isDensityInPlausibleBand(
  foldedQuery: string,
  kcalPer100g: number | null
): boolean {
  if (kcalPer100g === null) return false;
  for (const band of DENSITY_PLAUSIBILITY_BANDS) {
    if (containsAnyKeyword(foldedQuery, band.keywords)) {
      return kcalPer100g >= band.min && kcalPer100g <= band.max;
    }
  }
  return kcalPer100g >= 0 && kcalPer100g <= 950;
}

/**
 * Applies the 6 confidence gates from `docs/nutrition-logging-ui.md` §2.4
 * to classify an item as `auto_accepted`, `needs_review`, or `unresolved`.
 */
export function evaluateConfidenceGates(params: {
  clause: ParsedFoodClause;
  resolvedQuery: string;
  wasAliased: boolean;
  candidates: ResolvedFoodCandidate[];
  preference?: FoodPreferenceRecord;
}): {
  status: ConfirmItemStatus;
  selectedIndex: number;
  reviewReasonCode?: ReviewReasonCode;
  reviewReasonLabel?: string;
  hasDensitySpreadOver25Pct: boolean;
  grams: number;
  count: number;
  inputMode: 'grams' | 'count';
} {
  const { clause, resolvedQuery, wasAliased, candidates, preference } = params;

  if (candidates.length === 0) {
    return {
      status: 'unresolved',
      selectedIndex: -1,
      reviewReasonCode: 'NO_MATCH',
      reviewReasonLabel: 'Eşleşme yok',
      hasDensitySpreadOver25Pct: false,
      grams: clause.grams ?? DEFAULT_FALLBACK_GRAMS,
      count: clause.count ?? 1,
      inputMode: 'grams',
    };
  }

  // Gate 6: Personal History Fast-Track — promote previously confirmed food to index 0
  let orderedCandidates = candidates;
  let historyFastTracked = false;
  if (preference && preference.count >= 2) {
    const prefIdx = candidates.findIndex(c => c.foodId === preference.foodId);
    if (prefIdx >= 0) {
      historyFastTracked = true;
      if (prefIdx > 0) {
        const chosen = candidates[prefIdx];
        orderedCandidates = [chosen, ...candidates.filter((_, idx) => idx !== prefIdx)];
        // Mutate candidates array in-place order so caller sees promoted candidate at index 0
        candidates.splice(0, candidates.length, ...orderedCandidates);
      }
      // Also restore preferred serving if present on that food
      const preferredServing = candidates[0].servings.find(
        s => s.servingId === preference.servingId
      );
      if (preferredServing) {
        const density = computeDensityPer100(preferredServing);
        candidates[0] = {
          ...candidates[0],
          serving: preferredServing,
          kcalPer100g: density.kcalPer100,
          proteinPer100g: density.proteinPer100,
          carbsPer100g: density.carbsPer100,
          fatPer100g: density.fatPer100,
          supportsGrams: supportsGramConversion(preferredServing),
          isMlBased: isMlBasedServing(preferredServing),
        };
      }
    }
  }

  const top = candidates[0];
  const isCustomBoundTop = top.foodType === CUSTOM_FOOD_TYPE;
  const supportsWeightInput = top.supportsGrams || (clause.isLiquid && top.isMlBased);
  const inputMode: 'grams' | 'count' = supportsWeightInput ? 'grams' : 'count';
  const effectiveGrams =
    clause.grams !== null && clause.grams > 0
      ? clause.grams
      : DEFAULT_FALLBACK_GRAMS;
  const effectiveCount =
    clause.count !== null && clause.count > 0 ? clause.count : 1;

  const estimatedMacros = computeMacrosForAmount(
    top.serving,
    inputMode === 'grams' ? effectiveGrams : effectiveCount,
    inputMode
  );
  const estimatedKcal = estimatedMacros.calories;

  const spreadOver25 = hasCandidateDensitySpread(candidates, 0.25);

  // Gate 1: Quantity & Unit Gate
  const hasExplicitWeight = clause.grams !== null && clause.grams > 0;
  const hasExplicitCount = clause.count !== null && clause.count > 0;
  const countMatchesServing =
    hasExplicitCount &&
    (inputMode === 'count' ||
      (clause.grams !== null && clause.grams > 0) ||
      top.servings.some(s => {
        const desc = foldTurkishDiacritics(`${s.description} ${s.measurementDescription ?? ''}`);
        const u = foldTurkishDiacritics(clause.unit ?? '');
        return u.length > 0 && desc.includes(u);
      }));

  const gate1Passed = hasExplicitWeight || countMatchesServing;
  if (!gate1Passed) {
    return {
      status: 'needs_review',
      selectedIndex: 0,
      reviewReasonCode: 'VERIFY_QUANTITY',
      reviewReasonLabel: 'Miktarı doğrula',
      hasDensitySpreadOver25Pct: spreadOver25,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  // Gate 5c: Typo guard (> 1,200 kcal or > 1,000 g on a single item — NEVER bypassed by history!)
  if (estimatedKcal > 1200 || (inputMode === 'grams' && effectiveGrams > 1000)) {
    return {
      status: 'needs_review',
      selectedIndex: 0,
      reviewReasonCode: 'HIGH_QUANTITY',
      reviewReasonLabel: 'Yüksek miktar',
      hasDensitySpreadOver25Pct: spreadOver25,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  // Gate 5a: Small-item fast-pass (<= 45 kcal AND <= 30 g, e.g. "15 g sriracha")
  if (inputMode === 'grams' && effectiveGrams <= 30 && estimatedKcal <= 45) {
    return {
      status: 'auto_accepted',
      selectedIndex: 0,
      hasDensitySpreadOver25Pct: spreadOver25,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  // Gate 6: Personal History Fast-Track bypasses Gates 2, 3, and 4
  if (historyFastTracked) {
    return {
      status: 'auto_accepted',
      selectedIndex: 0,
      hasDensitySpreadOver25Pct: spreadOver25,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  // Gate 2: Branded vs Generic Gate (user-defined local Custom food bound to the brand counts as matched)
  if (clause.category === 'branded' && clause.matchedBrand) {
    const foldedBrand = foldTurkishSearchText(clause.matchedBrand);
    const topBrandText = foldTurkishSearchText(`${top.brandName ?? ''} ${top.name}`);
    const brandMatched =
      (top.foodType === 'Brand' || isCustomBoundTop) &&
      topBrandText.includes(foldedBrand);
    if (!brandMatched) {
      return {
        status: 'needs_review',
        selectedIndex: 0,
        reviewReasonCode: 'BRAND_MISMATCH',
        reviewReasonLabel: 'Marka eşleşmedi',
        hasDensitySpreadOver25Pct: spreadOver25,
        grams: effectiveGrams,
        count: effectiveCount,
        inputMode,
      };
    }
  } else if (top.foodType === 'Brand') {
    const bestGeneric = candidates.find(c => c.foodType !== 'Brand' && c.kcalPer100g !== null);
    if (
      bestGeneric &&
      bestGeneric.kcalPer100g &&
      top.kcalPer100g !== null &&
      Math.abs(top.kcalPer100g - bestGeneric.kcalPer100g) / bestGeneric.kcalPer100g > 0.15
    ) {
      return {
        status: 'needs_review',
        selectedIndex: 0,
        reviewReasonCode: 'BRAND_MISMATCH',
        reviewReasonLabel: 'Marka eşleşmedi',
        hasDensitySpreadOver25Pct: spreadOver25,
        grams: effectiveGrams,
        count: effectiveCount,
        inputMode,
      };
    }
  }

  // Gate 3: Cooked / Raw / Dry State Gate (also triggers whenever candidates disagree by > 25% on kcal/100g)
  const combinedText = foldTurkishDiacritics(`${clause.foodName} ${resolvedQuery} ${top.name}`);
  const stapleInfo = isHighVarianceStaple(combinedText);
  if (clause.explicitState === null && spreadOver25 && !isCustomBoundTop) {
    const isDryGrain = stapleInfo.isDryGrain || candidates.some(c => c.qualifier.kind === 'dry');
    return {
      status: 'needs_review',
      selectedIndex: 0,
      reviewReasonCode: isDryGrain ? 'DRY_COOKED_AMBIGUOUS' : 'COOKED_RAW_AMBIGUOUS',
      reviewReasonLabel: isDryGrain ? 'Kuru / pişmiş?' : 'Pişmiş / çiğ?',
      hasDensitySpreadOver25Pct: true,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  // Gate 4: Kcal-Density Confidence + content-word overlap check (F-06)
  const wordMatch = hasWordOverlap(resolvedQuery, top.name, top.brandName, clause.foodName);
  const densityPlausible = isDensityInPlausibleBand(combinedText, top.kcalPer100g);
  const top2SpreadOver20 =
    !isCustomBoundTop &&
    candidates.length >= 2 &&
    top.kcalPer100g !== null &&
    candidates[1].kcalPer100g !== null &&
    Math.min(top.kcalPer100g, candidates[1].kcalPer100g) > 0 &&
    Math.abs(top.kcalPer100g - candidates[1].kcalPer100g) /
      Math.min(top.kcalPer100g, candidates[1].kcalPer100g) >
      0.2;

  if (!wordMatch || !densityPlausible || top2SpreadOver20) {
    return {
      status: 'needs_review',
      selectedIndex: 0,
      reviewReasonCode: 'CALORIE_SPREAD',
      reviewReasonLabel: 'Kalori farkı',
      hasDensitySpreadOver25Pct: spreadOver25,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  // Gate 5b: Large-item guard (>= 350 kcal or >= 250 g requires alias/history/custom hit)
  if (
    (estimatedKcal >= 350 || (inputMode === 'grams' && effectiveGrams >= 250)) &&
    !wasAliased &&
    !isCustomBoundTop
  ) {
    return {
      status: 'needs_review',
      selectedIndex: 0,
      reviewReasonCode: 'HIGH_QUANTITY',
      reviewReasonLabel: 'Yüksek miktar',
      hasDensitySpreadOver25Pct: spreadOver25,
      grams: effectiveGrams,
      count: effectiveCount,
      inputMode,
    };
  }

  return {
    status: 'auto_accepted',
    selectedIndex: 0,
    hasDensitySpreadOver25Pct: spreadOver25,
    grams: effectiveGrams,
    count: effectiveCount,
    inputMode,
  };
}

export interface ResolveFoodClauseOptions {
  signal?: AbortSignal;
  negativeCache?: NegativeSearchCache;
  useNegativeCache?: boolean;
  customFoods?: readonly CustomBrandedFood[];
}

/**
 * Resolves a single parsed food clause against local custom foods and
 * augmented FatSecret search + food detail endpoints.
 */
export async function resolveFoodClause(
  clause: ParsedFoodClause,
  client: FatSecretClient,
  prefsMap: Record<string, FoodPreferenceRecord> = {},
  options: ResolveFoodClauseOptions = {}
): Promise<ConfirmItem> {
  const baseQuery = clause.foodName || clause.raw;
  const augmented = await searchFoodsAugmented(baseQuery, client, {
    maxResults: 5,
    signal: options.signal,
    negativeCache: options.negativeCache,
    useNegativeCache: options.useNegativeCache,
    customFoods: options.customFoods,
  });

  const resolvedQuery = augmented.normalized.englishQuery || client.resolveQuery(baseQuery);
  const wasAliased =
    augmented.normalized.wasTranslated ||
    foldTurkishSearchText(resolvedQuery) !== foldTurkishSearchText(baseQuery);

  // Deduplicate by foodId and hydrate top 3 unique candidates
  const uniqueHits: FoodSearchResult[] = [];
  const seenIds = new Set<string>();
  for (const hit of augmented.results) {
    if (!seenIds.has(hit.foodId)) {
      seenIds.add(hit.foodId);
      uniqueHits.push(hit);
      if (uniqueHits.length >= MAX_HYDRATED_CANDIDATES) break;
    }
  }

  const candidates: ResolvedFoodCandidate[] = [];
  let lastDetailError: unknown = null;

  for (const hit of uniqueHits) {
    try {
      const hydrated = await hydrateSearchResultCandidate(
        hit,
        client,
        clause.isLiquid,
        options.signal
      );
      if (hydrated) {
        candidates.push(hydrated);
      }
    } catch (err) {
      lastDetailError = err;
    }
  }

  // If search returned hits but EVERY food detail hydration threw a proxy/network error, surface it.
  if (uniqueHits.length > 0 && candidates.length === 0 && lastDetailError) {
    throw lastDetailError;
  }

  const preference = prefsMap[clause.normalizedClause];
  const decision = evaluateConfidenceGates({
    clause,
    resolvedQuery,
    wasAliased,
    candidates,
    preference,
  });

  const selectedCandidate =
    decision.selectedIndex >= 0 ? candidates[decision.selectedIndex] : undefined;

  return {
    id: generateIdempotencyKey(),
    idempotencyKey: generateIdempotencyKey(),
    clause,
    status: decision.status,
    reviewReasonCode: decision.reviewReasonCode,
    reviewReasonLabel: decision.reviewReasonLabel,
    ...(augmented.noBrandMatchHint ? { noBrandMatchHint: augmented.noBrandMatchHint } : {}),
    hasDensitySpreadOver25Pct: decision.hasDensitySpreadOver25Pct,
    grams: decision.grams,
    count: decision.count,
    inputMode: decision.inputMode,
    candidates,
    selectedCandidateIndex: decision.selectedIndex,
    ...(selectedCandidate?.foodType === CUSTOM_FOOD_TYPE
      ? { entryNameOverride: selectedCandidate.name }
      : {}),
  };
}

/**
 * Resolves a multi-item Turkish meal text into `ConfirmItem[]` with concurrency cap 3.
 */
export async function resolveMealInput(
  text: string,
  client: FatSecretClient,
  options: {
    prefsMap?: Record<string, FoodPreferenceRecord>;
    signal?: AbortSignal;
    negativeCache?: NegativeSearchCache;
    useNegativeCache?: boolean;
    customFoods?: readonly CustomBrandedFood[];
  } = {}
): Promise<ConfirmItem[]> {
  const clauses = parseMealInput(text);
  if (clauses.length === 0) return [];

  const results: ConfirmItem[] = new Array(clauses.length);
  let cursor = 0;

  async function worker() {
    while (cursor < clauses.length) {
      const idx = cursor++;
      results[idx] = await resolveFoodClause(
        clauses[idx],
        client,
        options.prefsMap ?? {},
        {
          signal: options.signal,
          negativeCache: options.negativeCache,
          useNegativeCache: options.useNegativeCache,
          customFoods: options.customFoods,
        }
      );
    }
  }

  const workerCount = Math.min(MAX_CONCURRENCY, clauses.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Hydrates yesterday's diary entries for a meal directly into `ConfirmItem[]`
 * with zero `/search` calls (UI spec §5.2 "Dünün aynısı").
 */
export function buildConfirmItemsFromDiaryEntries(
  entries: readonly DiaryEntry[],
  _meal: MealType
): ConfirmItem[] {
  return entries.map(entry => {
    const isGramLike =
      /\b\d+(?:[.,]\d+)?\s*(?:g|gr|gram)\b/i.test(entry.servingDescription) ||
      entry.servingDescription.trim().toLowerCase() === 'g';
    const isMlLike = /\b\d+(?:[.,]\d+)?\s*ml\b/i.test(entry.servingDescription);
    const units = entry.numberOfUnits > 0 ? entry.numberOfUnits : 1;

    const serving: ServingOption = {
      servingId: entry.servingId ?? 'default',
      description: entry.servingDescription || (isGramLike ? `${units} g` : '1 serving'),
      measurementDescription: isGramLike ? 'g' : isMlLike ? 'ml' : undefined,
      metricAmount: isGramLike || isMlLike ? units : undefined,
      metricUnit: isGramLike ? 'g' : isMlLike ? 'ml' : undefined,
      numberOfUnits: units,
      calories: entry.calories,
      protein: entry.protein,
      carbs: entry.carbs,
      fat: entry.fat,
      isGramBased: isGramLike,
      isMlBased: isMlLike,
      supportsGrams: isGramLike,
    };

    const density = computeDensityPer100(serving);
    const qualifier = deriveFoodQualifier({
      name: entry.name,
      description: entry.servingDescription,
      kcalPer100g: density.kcalPer100,
      foodType: entry.brandName ? 'Brand' : 'Generic',
      brandName: entry.brandName,
    });

    const candidate: ResolvedFoodCandidate = {
      foodId: entry.foodId,
      name: entry.name,
      brandName: entry.brandName,
      foodType: entry.brandName ? 'Brand' : 'Generic',
      serving,
      servings: [serving],
      kcalPer100g: density.kcalPer100,
      proteinPer100g: density.proteinPer100,
      carbsPer100g: density.carbsPer100,
      fatPer100g: density.fatPer100,
      qualifier,
      supportsGrams: isGramLike,
      isMlBased: isMlLike,
    };

    const clause: ParsedFoodClause = {
      raw: `${units}${isGramLike ? ' g' : ''} ${entry.name}`,
      foodName: entry.name,
      normalizedClause: foldTurkishDiacritics(entry.name),
      grams: isGramLike || isMlLike ? units : null,
      count: isGramLike || isMlLike ? null : units,
      unit: isGramLike ? 'g' : isMlLike ? 'ml' : 'adet',
      gramsPerUnit: null,
      isLiquid: isMlLike,
      category: entry.brandName ? 'branded' : 'generic',
      matchedBrand: entry.brandName ?? null,
      explicitState: null,
    };

    return {
      id: generateIdempotencyKey(),
      idempotencyKey: generateIdempotencyKey(),
      clause,
      status: 'auto_accepted',
      hasDensitySpreadOver25Pct: false,
      grams: isGramLike || isMlLike ? units : DEFAULT_FALLBACK_GRAMS,
      count: isGramLike || isMlLike ? 1 : units,
      inputMode: isGramLike || isMlLike ? 'grams' : 'count',
      candidates: [candidate],
      selectedCandidateIndex: 0,
      entryNameOverride: entry.name,
    };
  });
}
