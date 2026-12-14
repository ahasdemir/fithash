/**
 * Food resolution pipeline & 6-gate confidence classifier.
 *
 * For each parsed Turkish clause:
 * 1. Normalises Turkish text, checks local custom branded foods, and runs augmented
 *    dual-query search (normalised English + raw Turkish + brand-stripped fallback)
 *    with search-layer negative caching and local token-overlap + brand re-ranking.
 * 2. Hydrates top 3 unique candidates via `GET /food/:id` for authoritative servings.
 * 3. Derives cooked/raw/dry/brand/sauce qualifiers, kcal/100g density, human-readable
 *    serving assumptions ("1 kase = 200 g", "1 adet = 50 g"), and preparation-state
 *    explanations when both raw/dry and cooked options exist.
 * 4. Runs the 6 confidence gates from `docs/nutrition-logging-ui.md` so risky items
 *    (e.g. cooked vs raw chicken breast, dry vs cooked pasta, >25% kcal/100g spread)
 *    surface explicitly for one-tap human confirmation.
 */

import { pick } from '../../i18n/core';
import { FatSecretClient, foldTurkishDiacritics } from './client';
import { generateIdempotencyKey } from './logQueue';
import {
  formatAmountModelLabel,
  resolveDiaryEntryAmountModel,
} from './entryAmount';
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
  CandidateSelectionReason,
  ConfirmItem,
  ConfirmItemStatus,
  DiaryDay,
  DiaryEntry,
  FoodDetail,
  FoodPreferenceRecord,
  FoodQualifier,
  FoodSearchResult,
  MealType,
  ParsedFoodClause,
  PreparationChoiceExplanation,
  ResolvedFoodCandidate,
  ReviewReasonCode,
  ServingAssumptionInfo,
  ServingOption,
} from './types';
import {
  computeDensityPer100,
  computeMacrosForAmount,
  getServingGramsPerUnit,
  getServingTotalMl,
  isGramBasedServing,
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

/** Canonical Turkish display labels for household count units. */
const CANONICAL_TURKISH_UNIT_LABELS: Readonly<Record<string, string>> = {
  adet: 'adet',
  tane: 'adet',
  piece: 'adet',
  large: 'adet',
  medium: 'adet',
  small: 'adet',
  'extra large': 'adet',
  kucuk: 'adet',
  orta: 'adet',
  buyuk: 'adet',
  dilim: 'dilim',
  slice: 'dilim',
  kase: 'kase',
  bowl: 'kase',
  tabak: 'tabak',
  plate: 'tabak',
  kepce: 'kepçe',
  bardak: 'bardak',
  cup: 'bardak',
  'su bardagi': 'su bardağı',
  'cay bardagi': 'çay bardağı',
  fincan: 'fincan',
  'kahve fincani': 'fincan',
  kasik: 'kaşık',
  'yemek kasigi': 'yemek kaşığı',
  'yemek kasik': 'yemek kaşığı',
  tbsp: 'yemek kaşığı',
  'tatli kasigi': 'tatlı kaşığı',
  'tatli kasik': 'tatlı kaşığı',
  'cay kasigi': 'çay kaşığı',
  'cay kasik': 'çay kaşığı',
  tsp: 'çay kaşığı',
  avuc: 'avuç',
  handful: 'avuç',
  olcek: 'ölçek',
  scoop: 'ölçek',
  porsiyon: 'porsiyon',
  serving: 'porsiyon',
  paket: 'paket',
  pack: 'paket',
  kutu: 'kutu',
  can: 'kutu',
  sise: 'şişe',
  bottle: 'şişe',
  bar: 'bar',
};

/** Food-specific whole-unit weights (grams) when FatSecret lacks a discrete serving. */
const PIECE_GRAM_DEFAULTS: ReadonlyArray<{ keywords: readonly string[]; grams: number }> = [
  { keywords: ['yumurta', 'egg'], grams: 50 },
  { keywords: ['ekmek', 'bread'], grams: 200 },
  { keywords: ['simit', 'bagel'], grams: 100 },
  { keywords: ['lavas', 'tortilla', 'wrap'], grams: 60 },
  { keywords: ['salatalik', 'cucumber'], grams: 120 },
  { keywords: ['domates', 'tomato'], grams: 120 },
  { keywords: ['muz', 'banana'], grams: 120 },
  { keywords: ['elma', 'apple'], grams: 150 },
  { keywords: ['portakal', 'orange'], grams: 150 },
  { keywords: ['mandalina', 'tangerine'], grams: 80 },
  { keywords: ['kraker', 'cracker'], grams: 10 },
  { keywords: ['patates', 'potato'], grams: 150 },
  { keywords: ['havuc', 'carrot'], grams: 80 },
  { keywords: ['biber', 'pepper'], grams: 50 },
  { keywords: ['hurma', 'date'], grams: 10 },
  { keywords: ['ceviz', 'walnut'], grams: 5 },
  { keywords: ['badem', 'almond'], grams: 1.5 },
  { keywords: ['zeytin', 'olive'], grams: 4 },
  { keywords: ['kofte', 'meatball'], grams: 35 },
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

function formatCleanAmount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1).replace('.', ',');
}

function canonicalizeTurkishUnitLabel(rawUnit: string | null | undefined): string {
  const folded = foldTurkishDiacritics(rawUnit ?? '');
  if (!folded) return 'porsiyon';
  return CANONICAL_TURKISH_UNIT_LABELS[folded] ?? (rawUnit?.trim() || 'porsiyon');
}

function formatServingAssumptionDisplay(
  unitLabel: string,
  gramsPerUnit: number,
  isLiquid: boolean
): string {
  return `1 ${unitLabel} = ${formatCleanAmount(gramsPerUnit)} ${isLiquid ? 'ml' : 'g'}`;
}

function getEnglishServingMatchersForUnit(
  foldedUnit: string,
  foldedFood: string
): RegExp[] {
  switch (foldedUnit) {
    case 'dilim':
    case 'slice':
      return [/\bslice\b/i, /\bdilim\b/i];
    case 'kase':
    case 'bowl':
      return [/\bbowl\b/i, /\bkase\b/i];
    case 'bardak':
    case 'su bardagi':
    case 'cup':
      return [/\bcup\b/i, /\bglass\b/i, /\bbardak\b/i];
    case 'yemek kasigi':
    case 'yemek kasik':
    case 'kasik':
    case 'tbsp':
      return [/\btbsp\b/i, /\btablespoon\b/i];
    case 'cay kasigi':
    case 'cay kasik':
    case 'tsp':
      return [/\btsp\b/i, /\bteaspoon\b/i];
    case 'porsiyon':
    case 'serving':
      return [/\bserving\b/i, /\bportion\b/i, /\bporsiyon\b/i];
    case 'paket':
    case 'pack':
      return [/\bpack(?:age|et)?\b/i, /\bbag\b/i, /\bpouch\b/i, /\bpaket\b/i];
    case 'kutu':
    case 'can':
      return [/\bcan\b/i, /\bcontainer\b/i, /\bcarton\b/i, /\bbox\b/i, /\bkutu\b/i];
    case 'sise':
    case 'bottle':
      return [/\bbottle\b/i, /\bsise\b/i];
    case 'olcek':
    case 'scoop':
      return [/\bscoop\b/i, /\bolcek\b/i];
    case 'bar':
      return [/\bbar\b/i];
    case 'adet':
    case 'tane':
    case 'piece':
    case 'large':
    case 'medium':
    case 'small':
    case 'extra large': {
      // "çeyrek ekmek" / "yarım ekmek" refers to a whole loaf, never a single slice
      if (containsAnyKeyword(foldedFood, ['ekmek', 'bread'])) {
        return [/\bloaf\b/i, /\bwhole\b/i, /\bbaguette\b/i];
      }
      return [
        /\blarge\b/i,
        /\bmedium\b/i,
        /\bregular\b/i,
        /\bwhole\b/i,
        /\bpiece\b/i,
        /\begg\b/i,
        /\bcracker\b/i,
        /\bitem\b/i,
        /\beach\b/i,
        /\bunit\b/i,
      ];
    }
    default:
      return [];
  }
}

function getHouseholdUnitDefault(
  foldedUnit: string,
  foldedFood: string,
  isLiquidClause: boolean
): { gramsPerUnit: number; isLiquid: boolean } | null {
  switch (foldedUnit) {
    case 'kase':
    case 'bowl':
      if (containsAnyKeyword(foldedFood, ['corba', 'soup'])) {
        return { gramsPerUnit: 250, isLiquid: false };
      }
      return { gramsPerUnit: 200, isLiquid: false };
    case 'tabak':
    case 'plate':
      return { gramsPerUnit: 250, isLiquid: false };
    case 'kepce':
      return { gramsPerUnit: 120, isLiquid: false };
    case 'su bardagi':
    case 'bardak':
    case 'cup':
      if (
        isLiquidClause ||
        containsAnyKeyword(foldedFood, [
          'ayran',
          'sut',
          'milk',
          'su',
          'water',
          'kefir',
          'cay',
          'tea',
          'kahve',
          'coffee',
          'limonata',
          'salgam',
          'juice',
          'drink',
          'kola',
          'cola',
          'smoothie',
          'shake',
        ])
      ) {
        return { gramsPerUnit: 200, isLiquid: true };
      }
      return { gramsPerUnit: 180, isLiquid: false };
    case 'cay bardagi':
      return { gramsPerUnit: 100, isLiquid: true };
    case 'fincan':
    case 'kahve fincani':
      return { gramsPerUnit: 70, isLiquid: true };
    case 'yemek kasigi':
    case 'yemek kasik':
    case 'kasik':
    case 'tbsp':
      if (containsAnyKeyword(foldedFood, ['chia', 'tohum', 'seed', 'susam', 'keten', 'baharat'])) {
        return { gramsPerUnit: 10, isLiquid: false };
      }
      return { gramsPerUnit: 15, isLiquid: false };
    case 'tatli kasigi':
    case 'tatli kasik':
      return { gramsPerUnit: 10, isLiquid: false };
    case 'cay kasigi':
    case 'cay kasik':
    case 'tsp':
      return { gramsPerUnit: 5, isLiquid: false };
    case 'dilim':
    case 'slice':
      if (containsAnyKeyword(foldedFood, ['ekmek', 'bread'])) {
        return { gramsPerUnit: 25, isLiquid: false };
      }
      return { gramsPerUnit: 30, isLiquid: false };
    case 'avuc':
    case 'handful':
      return { gramsPerUnit: 30, isLiquid: false };
    case 'olcek':
    case 'scoop':
      return { gramsPerUnit: 30, isLiquid: false };
    case 'porsiyon':
    case 'serving':
      return { gramsPerUnit: 150, isLiquid: false };
    case 'paket':
    case 'pack':
      return { gramsPerUnit: 40, isLiquid: false };
    case 'kutu':
    case 'can':
      if (isLiquidClause || containsAnyKeyword(foldedFood, ['kola', 'cola', 'soda', 'drink', 'bira', 'ayran'])) {
        return { gramsPerUnit: 330, isLiquid: true };
      }
      return { gramsPerUnit: 160, isLiquid: false };
    case 'sise':
    case 'bottle':
      if (containsAnyKeyword(foldedFood, ['ayran', 'kefir', 'sut', 'milk'])) {
        return { gramsPerUnit: 200, isLiquid: true };
      }
      return { gramsPerUnit: 330, isLiquid: true };
    case 'adet':
    case 'tane':
    case 'piece': {
      for (const item of PIECE_GRAM_DEFAULTS) {
        if (containsAnyKeyword(foldedFood, item.keywords)) {
          return { gramsPerUnit: item.grams, isLiquid: false };
        }
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * Resolves a human-readable serving assumption ("1 kase = 200 g", "1 adet = 50 g")
 * for count-based clauses or discrete servings, matching FatSecret's own servings first
 * and falling back to standard Turkish household weights when FatSecret only provides 100 g.
 */
export function resolveServingAssumption(
  clause: ParsedFoodClause,
  candidate: ResolvedFoodCandidate
): {
  assumption: ServingAssumptionInfo | null;
  matchedServing: ServingOption | null;
} {
  const unitLabel = canonicalizeTurkishUnitLabel(clause.unit);
  const foldedUnit = foldTurkishDiacritics(clause.unit ?? '');
  const foldedFood = foldTurkishDiacritics(`${clause.foodName} ${candidate.name}`);

  // 1. Explicit parenthetical per-unit weight written by user (e.g. "1 1/2 porsiyon (200 g) pilav")
  if (clause.gramsPerUnit !== null && clause.gramsPerUnit > 0 && clause.unit) {
    return {
      assumption: {
        unitLabel,
        gramsPerUnit: Math.round(clause.gramsPerUnit * 10) / 10,
        isLiquid: clause.isLiquid,
        source: 'explicit_parenthetical',
        displayLabel: formatServingAssumptionDisplay(
          unitLabel,
          clause.gramsPerUnit,
          clause.isLiquid
        ),
      },
      matchedServing: null,
    };
  }

  // 2. Count-based clause without explicit grams (e.g. "2 yumurta", "yarim kase yogurt", "3 dilim ekmek")
  if (clause.count !== null && clause.count > 0 && clause.grams === null) {
    const matchers = getEnglishServingMatchersForUnit(foldedUnit, foldedFood);
    if (matchers.length > 0) {
      for (const re of matchers) {
        const match = candidate.servings.find(s => {
          if (isGramBasedServing(s) || isMlBasedServing(s)) return false;
          const text = `${s.description} ${s.measurementDescription ?? ''}`;
          return re.test(text);
        });
        if (match) {
          const gramsPerUnit = getServingGramsPerUnit(match);
          if (gramsPerUnit !== null && gramsPerUnit > 0) {
            const rounded = Math.round(gramsPerUnit * 10) / 10;
            return {
              assumption: {
                unitLabel,
                gramsPerUnit: rounded,
                isLiquid: false,
                source: 'fatsecret_serving',
                displayLabel: formatServingAssumptionDisplay(unitLabel, rounded, false),
              },
              matchedServing: match,
            };
          }
          const totalMl = getServingTotalMl(match);
          const baseUnits =
            typeof match.numberOfUnits === 'number' && match.numberOfUnits > 0
              ? match.numberOfUnits
              : 1;
          if (totalMl !== null && totalMl > 0) {
            const mlPerUnit = Math.round((totalMl / baseUnits) * 10) / 10;
            return {
              assumption: {
                unitLabel,
                gramsPerUnit: mlPerUnit,
                isLiquid: true,
                source: 'fatsecret_serving',
                displayLabel: formatServingAssumptionDisplay(unitLabel, mlPerUnit, true),
              },
              matchedServing: match,
            };
          }
          // Non-convertible discrete serving (e.g. "1 large" without metricAmount)
          return {
            assumption: null,
            matchedServing: match,
          };
        }
      }
    }

    // Fallback to Turkish household weight assumption (e.g. "1 kase = 200 g", "1 kase = 250 g" for soup)
    const household = getHouseholdUnitDefault(foldedUnit, foldedFood, clause.isLiquid);
    if (household) {
      return {
        assumption: {
          unitLabel,
          gramsPerUnit: household.gramsPerUnit,
          isLiquid: household.isLiquid,
          source: 'household_default',
          displayLabel: formatServingAssumptionDisplay(
            unitLabel,
            household.gramsPerUnit,
            household.isLiquid
          ),
        },
        matchedServing: null,
      };
    }
  }

  // 3. Selected serving is itself a discrete serving with a gram weight (e.g. "1 cup" = 240 g)
  if (!isGramBasedServing(candidate.serving) && !isMlBasedServing(candidate.serving)) {
    const gramsPerUnit = getServingGramsPerUnit(candidate.serving);
    if (gramsPerUnit !== null && gramsPerUnit > 0) {
      const servingUnit = canonicalizeTurkishUnitLabel(
        candidate.serving.measurementDescription || clause.unit || 'porsiyon'
      );
      const rounded = Math.round(gramsPerUnit * 10) / 10;
      return {
        assumption: {
          unitLabel: servingUnit,
          gramsPerUnit: rounded,
          isLiquid: false,
          source: 'fatsecret_serving',
          displayLabel: formatServingAssumptionDisplay(servingUnit, rounded, false),
        },
        matchedServing: null,
      };
    }
  }

  return { assumption: null, matchedServing: null };
}

/**
 * Formats a concise human-readable serving reference shown next to the gram field
 * in the confirm sheet (e.g. `"1 kase = 200 g"`, `"1 adet = 50 g"`).
 */
export function formatResolvedServingHumanLabel(
  candidate: ResolvedFoodCandidate | undefined,
  servingAssumption?: ServingAssumptionInfo | null
): string | null {
  if (servingAssumption?.displayLabel) {
    return servingAssumption.displayLabel;
  }
  if (!candidate) return null;

  if (!isGramBasedServing(candidate.serving) && !isMlBasedServing(candidate.serving)) {
    const gramsPerUnit = getServingGramsPerUnit(candidate.serving);
    if (gramsPerUnit !== null && gramsPerUnit > 0) {
      const unitLabel = canonicalizeTurkishUnitLabel(candidate.serving.measurementDescription);
      return formatServingAssumptionDisplay(unitLabel, Math.round(gramsPerUnit * 10) / 10, false);
    }
    return candidate.serving.description || null;
  }

  // If the food also exposes a familiar discrete serving alongside 100 g (e.g. 1 large = 50 g,
  // 1 slice = 28 g, 1 cup = 245 g), surface it as helpful context next to the gram field.
  const discreteServing = candidate.servings.find(s => {
    if (isGramBasedServing(s) || isMlBasedServing(s)) return false;
    const g = getServingGramsPerUnit(s);
    if (g === null || g <= 0) return false;
    const desc = foldTurkishDiacritics(`${s.description} ${s.measurementDescription ?? ''}`);
    return /\b(large|medium|slice|cup|bowl|piece|tbsp|tablespoon|serving|scoop|bar)\b/.test(desc);
  });
  if (discreteServing) {
    const g = getServingGramsPerUnit(discreteServing);
    if (g !== null && g > 0) {
      const unitLabel = canonicalizeTurkishUnitLabel(discreteServing.measurementDescription);
      return formatServingAssumptionDisplay(unitLabel, Math.round(g * 10) / 10, false);
    }
  }

  return null;
}

function getPreparationKindFromText(text: string): 'cooked' | 'raw' | 'dry' | null {
  const combined = foldTurkishDiacritics(text);
  if (/\b(raw|uncooked|cig)\b/.test(combined)) {
    return isDryGrainFood(combined) ? 'dry' : 'raw';
  }
  if (/\b(dry|dry weight|kuru)\b/.test(combined)) {
    return 'dry';
  }
  if (
    /\b(cooked|grilled|baked|roasted|boiled|fried|steamed|broiled|braised|stewed|rotisserie|pismis|haslanmis|izgara)\b/.test(
      combined
    )
  ) {
    return 'cooked';
  }
  return null;
}

function getPrepKindLabel(kind: 'cooked' | 'raw' | 'dry'): string {
  switch (kind) {
    case 'cooked': return pick('Pişmiş', 'Cooked');
    case 'raw': return pick('Çiğ', 'Raw');
    case 'dry': return pick('Kuru', 'Dry');
  }
}

function getSelectionReasonLabel(reason: CandidateSelectionReason): string {
  switch (reason) {
    case 'explicit_text': return pick('metinde belirtildi', 'specified in text');
    case 'history_preference': return pick('önceki tercihine göre', 'from your past choice');
    case 'user_selected': return pick('sen seçtin', 'selected by you');
    case 'top_search_match': return pick('varsayılan eşleşme', 'default match');
  }
}

/**
 * Produces an honest Turkish explanation when a food has BOTH cooked and raw/dry options
 * (across candidates or servings), stating clearly WHICH preparation was chosen and WHY.
 */
export function describePreparationChoice(params: {
  candidates: readonly ResolvedFoodCandidate[];
  selectedIndex: number;
  selectionReason: CandidateSelectionReason;
}): PreparationChoiceExplanation | null {
  const { candidates, selectedIndex, selectionReason } = params;
  const selected = candidates[selectedIndex];
  if (!selected) return null;

  const availableKinds = new Set<'cooked' | 'raw' | 'dry'>();

  for (const cand of candidates) {
    if (
      cand.qualifier.kind === 'cooked' ||
      cand.qualifier.kind === 'raw' ||
      cand.qualifier.kind === 'dry'
    ) {
      availableKinds.add(cand.qualifier.kind);
    }
    for (const s of cand.servings) {
      const servingKind = getPreparationKindFromText(`${s.description} ${s.measurementDescription ?? ''}`);
      if (servingKind) {
        availableKinds.add(servingKind);
      }
    }
  }

  const hasCooked = availableKinds.has('cooked');
  const hasRawOrDry = availableKinds.has('raw') || availableKinds.has('dry');
  if (!hasCooked || !hasRawOrDry) {
    return null;
  }

  const selectedServingKind = getPreparationKindFromText(
    `${selected.serving.description} ${selected.serving.measurementDescription ?? ''}`
  );
  const chosenKind: 'cooked' | 'raw' | 'dry' | null =
    selectedServingKind ??
    (selected.qualifier.kind === 'cooked' ||
    selected.qualifier.kind === 'raw' ||
    selected.qualifier.kind === 'dry'
      ? selected.qualifier.kind
      : null);

  if (!chosenKind) {
    return null;
  }

  const chosenLabel = getPrepKindLabel(chosenKind);
  const alternativeLabels = [...availableKinds]
    .filter(k => k !== chosenKind)
    .map(k => getPrepKindLabel(k));
  const reasonLabel = getSelectionReasonLabel(selectionReason);

  const altSuffix =
    selectionReason === 'top_search_match' && alternativeLabels.length > 0
      ? pick(
          ` (${alternativeLabels.join('/')} seçeneği var)`,
          ` (${alternativeLabels.join('/')} also available)`
        )
      : '';

  return {
    chosenKind,
    chosenLabel,
    alternativeLabels,
    reasonCode: selectionReason,
    reasonLabel,
    summary: pick(
      `${chosenLabel} seçildi · ${reasonLabel}${altSuffix}`,
      `${chosenLabel} selected · ${reasonLabel}${altSuffix}`
    ),
  };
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
        ? `${pick('Özel', 'Custom')} · ${input.brandName}`
        : CUSTOM_FOOD_UI_COPY.badgeLabel,
    };
  }

  const combined = foldTurkishDiacritics(`${input.name} ${input.description ?? ''}`);

  if (/\b(raw|uncooked|cig)\b/.test(combined)) {
    if (isDryGrainFood(combined)) {
      return { kind: 'dry', label: pick('Kuru', 'Dry') };
    }
    return { kind: 'raw', label: pick('Çiğ', 'Raw') };
  }

  if (/\b(dry|dry weight|kuru)\b/.test(combined)) {
    return { kind: 'dry', label: pick('Kuru', 'Dry') };
  }

  if (
    /\b(cooked|grilled|baked|roasted|boiled|fried|steamed|broiled|braised|stewed|rotisserie|pismis|haslanmis|izgara)\b/.test(
      combined
    )
  ) {
    return { kind: 'cooked', label: pick('Pişmiş', 'Cooked') };
  }

  if (containsAnyKeyword(combined, SAUCE_KEYWORDS)) {
    return { kind: 'sauce', label: pick('Sos', 'Sauce') };
  }

  // Density heuristics for high-variance staples when text omits preparation state
  if (input.kcalPer100g !== null) {
    if (
      containsAnyKeyword(combined, ['chicken breast', 'turkey breast', 'tavuk gogsu', 'hindi gogsu'])
    ) {
      if (input.kcalPer100g < 130) return { kind: 'raw', label: pick('Çiğ', 'Raw') };
      if (input.kcalPer100g >= 145) return { kind: 'cooked', label: pick('Pişmiş', 'Cooked') };
    } else if (isDryGrainFood(combined)) {
      if (input.kcalPer100g > 280) return { kind: 'dry', label: pick('Kuru', 'Dry') };
      if (input.kcalPer100g < 180) return { kind: 'cooked', label: pick('Pişmiş', 'Cooked') };
    }
  }

  if (input.foodType === 'Brand' || input.brandName) {
    return { kind: 'brand', label: input.brandName || pick('Marka', 'Brand') };
  }

  return { kind: 'generic', label: pick('Genel', 'Generic') };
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

function withCandidateServing(
  candidate: ResolvedFoodCandidate,
  serving: ServingOption
): ResolvedFoodCandidate {
  const density = computeDensityPer100(serving);
  return {
    ...candidate,
    serving,
    kcalPer100g: density.kcalPer100,
    proteinPer100g: density.proteinPer100,
    carbsPer100g: density.carbsPer100,
    fatPer100g: density.fatPer100,
    supportsGrams: supportsGramConversion(serving),
    isMlBased: isMlBasedServing(serving),
  };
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
  servingAssumption: ServingAssumptionInfo | null;
  selectionReason: CandidateSelectionReason;
  preparationChoice: PreparationChoiceExplanation | null;
} {
  const { clause, resolvedQuery, wasAliased, candidates, preference } = params;

  if (candidates.length === 0) {
    return {
      status: 'unresolved',
      selectedIndex: -1,
      reviewReasonCode: 'NO_MATCH',
      reviewReasonLabel: pick('Eşleşme yok', 'No match'),
      hasDensitySpreadOver25Pct: false,
      grams: clause.grams ?? DEFAULT_FALLBACK_GRAMS,
      count: clause.count ?? 1,
      inputMode: 'grams',
      servingAssumption: null,
      selectionReason: 'top_search_match',
      preparationChoice: null,
    };
  }

  let selectionReason: CandidateSelectionReason = 'top_search_match';

  // Gate 6: Personal History Fast-Track — promote previously confirmed food to index 0
  let historyFastTracked = false;
  if (preference && preference.count >= 2) {
    const prefIdx = candidates.findIndex(c => c.foodId === preference.foodId);
    if (prefIdx >= 0) {
      historyFastTracked = true;
      selectionReason = 'history_preference';
      if (prefIdx > 0) {
        const chosen = candidates[prefIdx];
        const reordered = [chosen, ...candidates.filter((_, idx) => idx !== prefIdx)];
        candidates.splice(0, candidates.length, ...reordered);
      }
      const preferredServing = candidates[0].servings.find(
        s => s.servingId === preference.servingId
      );
      if (preferredServing) {
        candidates[0] = withCandidateServing(candidates[0], preferredServing);
      }
    }
  }

  // Explicit preparation state in user text (e.g. "çiğ tavuk", "haşlanmış tavuk", "kuru makarna")
  if (!historyFastTracked && clause.explicitState !== null) {
    const stateIdx = candidates.findIndex(c => c.qualifier.kind === clause.explicitState);
    if (stateIdx >= 0) {
      selectionReason = 'explicit_text';
      if (stateIdx > 0) {
        const chosen = candidates[stateIdx];
        const reordered = [chosen, ...candidates.filter((_, idx) => idx !== stateIdx)];
        candidates.splice(0, candidates.length, ...reordered);
      }
    }
  }

  // Resolve discrete serving / Turkish household unit assumption for count-based clauses
  const { assumption: servingAssumption, matchedServing } = resolveServingAssumption(
    clause,
    candidates[0]
  );

  // When a count-without-grams clause matched a discrete FatSecret serving (e.g. "2 yumurta" -> "1 large" = 50 g),
  // bind that serving on candidate[0] so gramToUnits / count logging matches FatSecret cleanly.
  if (matchedServing && !historyFastTracked && clause.count !== null && clause.grams === null) {
    candidates[0] = withCandidateServing(candidates[0], matchedServing);
  }

  const top = candidates[0];
  const isCustomBoundTop = top.foodType === CUSTOM_FOOD_TYPE;
  const supportsWeightInput = top.supportsGrams || (clause.isLiquid && top.isMlBased);
  const inputMode: 'grams' | 'count' = supportsWeightInput ? 'grams' : 'count';

  const effectiveCount =
    clause.count !== null && clause.count > 0 ? clause.count : 1;

  let effectiveGrams: number;
  if (clause.grams !== null && clause.grams > 0) {
    effectiveGrams = clause.grams;
  } else if (
    clause.count !== null &&
    clause.count > 0 &&
    servingAssumption &&
    servingAssumption.gramsPerUnit > 0
  ) {
    effectiveGrams = Math.round(clause.count * servingAssumption.gramsPerUnit * 10) / 10;
  } else {
    effectiveGrams = DEFAULT_FALLBACK_GRAMS;
  }

  const estimatedMacros = computeMacrosForAmount(
    top.serving,
    inputMode === 'grams' ? effectiveGrams : effectiveCount,
    inputMode
  );
  const estimatedKcal = estimatedMacros.calories;

  const spreadOver25 = hasCandidateDensitySpread(candidates, 0.25);
  const preparationChoice = describePreparationChoice({
    candidates,
    selectedIndex: 0,
    selectionReason,
  });

  const makeDecision = (overrides: {
    status: ConfirmItemStatus;
    reviewReasonCode?: ReviewReasonCode;
    reviewReasonLabel?: string;
    hasDensitySpreadOver25Pct?: boolean;
  }) => ({
    status: overrides.status,
    selectedIndex: 0,
    reviewReasonCode: overrides.reviewReasonCode,
    reviewReasonLabel: overrides.reviewReasonLabel,
    hasDensitySpreadOver25Pct: overrides.hasDensitySpreadOver25Pct ?? spreadOver25,
    grams: effectiveGrams,
    count: effectiveCount,
    inputMode,
    servingAssumption,
    selectionReason,
    preparationChoice,
  });

  // Gate 0: Malformed quantity explicitly rejected by parser (e.g. "1,2,3 dilim ekmek")
  if (clause.invalidQuantity) {
    return makeDecision({
      status: 'needs_review',
      reviewReasonCode: 'VERIFY_QUANTITY',
      reviewReasonLabel: pick('Geçersiz miktar', 'Invalid amount'),
    });
  }

  // Gate 1: Quantity & Unit Gate
  const hasExplicitWeight = clause.grams !== null && clause.grams > 0;
  const hasExplicitCount = clause.count !== null && clause.count > 0;
  const countMatchesServing =
    hasExplicitCount &&
    (inputMode === 'count' ||
      (clause.grams !== null && clause.grams > 0) ||
      Boolean(servingAssumption) ||
      top.servings.some(s => {
        const desc = foldTurkishDiacritics(`${s.description} ${s.measurementDescription ?? ''}`);
        const u = foldTurkishDiacritics(clause.unit ?? '');
        return u.length > 0 && desc.includes(u);
      }));

  const gate1Passed = hasExplicitWeight || countMatchesServing;
  if (!gate1Passed) {
    return makeDecision({
      status: 'needs_review',
      reviewReasonCode: 'VERIFY_QUANTITY',
      reviewReasonLabel: pick('Miktarı doğrula', 'Verify amount'),
    });
  }

  // Gate 5c: Typo guard (> 1,200 kcal or > 1,000 g on a single item — NEVER bypassed by history!)
  if (estimatedKcal > 1200 || (inputMode === 'grams' && effectiveGrams > 1000)) {
    return makeDecision({
      status: 'needs_review',
      reviewReasonCode: 'HIGH_QUANTITY',
      reviewReasonLabel: pick('Yüksek miktar', 'High amount'),
    });
  }

  // Gate 5a: Small-item fast-pass (<= 45 kcal AND <= 30 g, e.g. "15 g sriracha")
  if (inputMode === 'grams' && effectiveGrams <= 30 && estimatedKcal <= 45) {
    return makeDecision({ status: 'auto_accepted' });
  }

  // Gate 6: Personal History Fast-Track bypasses Gates 2, 3, and 4
  if (historyFastTracked) {
    return makeDecision({ status: 'auto_accepted' });
  }

  // Gate 2: Branded vs Generic Gate (user-defined local Custom food bound to the brand counts as matched)
  if (clause.category === 'branded' && clause.matchedBrand) {
    const foldedBrand = foldTurkishSearchText(clause.matchedBrand);
    const topBrandText = foldTurkishSearchText(`${top.brandName ?? ''} ${top.name}`);
    const brandMatched =
      (top.foodType === 'Brand' || isCustomBoundTop) &&
      topBrandText.includes(foldedBrand);
    if (!brandMatched) {
      return makeDecision({
        status: 'needs_review',
        reviewReasonCode: 'BRAND_MISMATCH',
        reviewReasonLabel: pick('Marka eşleşmedi', 'Brand mismatch'),
      });
    }
  } else if (top.foodType === 'Brand') {
    const bestGeneric = candidates.find(c => c.foodType !== 'Brand' && c.kcalPer100g !== null);
    if (
      bestGeneric &&
      bestGeneric.kcalPer100g &&
      top.kcalPer100g !== null &&
      Math.abs(top.kcalPer100g - bestGeneric.kcalPer100g) / bestGeneric.kcalPer100g > 0.15
    ) {
      return makeDecision({
        status: 'needs_review',
        reviewReasonCode: 'BRAND_MISMATCH',
        reviewReasonLabel: pick('Marka eşleşmedi', 'Brand mismatch'),
      });
    }
  }

  // Gate 3: Cooked / Raw / Dry State Gate (also triggers whenever candidates disagree by > 25% on kcal/100g)
  const combinedText = foldTurkishDiacritics(`${clause.foodName} ${resolvedQuery} ${top.name}`);
  const stapleInfo = isHighVarianceStaple(combinedText);
  if (clause.explicitState === null && spreadOver25 && !isCustomBoundTop) {
    const isDryGrain = stapleInfo.isDryGrain || candidates.some(c => c.qualifier.kind === 'dry');
    return makeDecision({
      status: 'needs_review',
      reviewReasonCode: isDryGrain ? 'DRY_COOKED_AMBIGUOUS' : 'COOKED_RAW_AMBIGUOUS',
      reviewReasonLabel: isDryGrain ? pick('Kuru / pişmiş?', 'Dry / cooked?') : pick('Pişmiş / çiğ?', 'Cooked / raw?'),
      hasDensitySpreadOver25Pct: true,
    });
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
    return makeDecision({
      status: 'needs_review',
      reviewReasonCode: 'CALORIE_SPREAD',
      reviewReasonLabel: pick('Kalori farkı', 'Calorie spread'),
    });
  }

  // Gate 5b: Large-item guard (>= 350 kcal or >= 250 g requires alias/history/custom hit)
  if (
    (estimatedKcal >= 350 || (inputMode === 'grams' && effectiveGrams >= 250)) &&
    !wasAliased &&
    !isCustomBoundTop
  ) {
    return makeDecision({
      status: 'needs_review',
      reviewReasonCode: 'HIGH_QUANTITY',
      reviewReasonLabel: pick('Yüksek miktar', 'High amount'),
    });
  }

  return makeDecision({ status: 'auto_accepted' });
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
    ...(decision.servingAssumption ? { servingAssumption: decision.servingAssumption } : {}),
    selectionReason: decision.selectionReason,
    ...(decision.preparationChoice ? { preparationChoice: decision.preparationChoice } : {}),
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
 * Always routes through the confirm sheet — never performs a silent write.
 *
 * Amounts are rebuilt from serving metadata (`numberOfUnits * gramsPerUnit`) so a
 * food whose serving is not 1 g is never replayed at the wrong weight. Entries whose
 * `servingId` cannot be resolved are surfaced as `needs_review` instead of sending a
 * fabricated `servingId: 'default'` (FatSecret rejects that with HTTP 400).
 */
export function buildConfirmItemsFromDiaryEntries(
  entries: readonly DiaryEntry[],
  _meal: MealType,
  options: { foodDetails?: ReadonlyMap<string, FoodDetail> } = {}
): ConfirmItem[] {
  return entries.map(entry => {
    const foodDetail = entry.foodId ? options.foodDetails?.get(entry.foodId) ?? null : null;
    const model = resolveDiaryEntryAmountModel(entry, foodDetail);
    const serving = model.serving;
    const isGramMode = model.inputMode === 'grams';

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
      supportsGrams: isGramMode,
      isMlBased: model.unit === 'ml',
    };

    const clause: ParsedFoodClause = {
      raw: `${formatAmountModelLabel(entry, model)} ${entry.name}`,
      foodName: entry.name,
      normalizedClause: foldTurkishDiacritics(entry.name),
      grams: isGramMode ? model.amount : null,
      count: isGramMode ? null : model.amount,
      unit: model.unitLabel,
      gramsPerUnit: null,
      isLiquid: model.unit === 'ml',
      category: entry.brandName ? 'branded' : 'generic',
      matchedBrand: entry.brandName ?? null,
      explicitState: null,
    };

    const needsReview = model.needsReviewReason !== null;

    return {
      id: generateIdempotencyKey(),
      idempotencyKey: generateIdempotencyKey(),
      clause,
      status: needsReview ? ('needs_review' as const) : ('auto_accepted' as const),
      ...(needsReview
        ? {
            reviewReasonCode: 'VERIFY_QUANTITY' as const,
            reviewReasonLabel: 'Porsiyon bilgisi eksik',
          }
        : {}),
      hasDensitySpreadOver25Pct: false,
      grams: isGramMode ? model.amount : DEFAULT_FALLBACK_GRAMS,
      count: isGramMode ? 1 : model.amount,
      inputMode: model.inputMode,
      candidates: [candidate],
      selectedCandidateIndex: 0,
      entryNameOverride: entry.name,
    };
  });
}

/**
 * Per-meal "Dünün aynısı" helper: strictly scopes copy to a single `MealType`
 * from yesterday's verified diary and builds `ConfirmItem[]` for the confirm sheet.
 * Never performs a silent write and never copies entries from other meals.
 */
export function buildMealRepeatConfirmItems(
  yesterdayDiary: DiaryDay | null | undefined,
  meal: MealType
): ConfirmItem[] {
  if (!yesterdayDiary || yesterdayDiary.verificationStatus === 'unverified') {
    return [];
  }
  const mealEntries = yesterdayDiary.meals[meal] ?? [];
  if (mealEntries.length === 0) {
    return [];
  }
  return buildConfirmItemsFromDiaryEntries(mealEntries, meal);
}
