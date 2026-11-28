/**
 * Augmented Turkish/English FatSecret search engine with local re-ranking,
 * local custom-food injection, and search-layer negative caching.
 *
 * Pipeline:
 * 1. Normalises the raw query via `normalizeSearchQuery` (diacritics, suffixes, aliases, brand).
 * 2. Matches user-defined local custom branded foods (always pinned to the top).
 * 3. Sends BOTH the normalised English query and the raw Turkish query when they differ
 *    (skipping queries/brands cached as 0-result in the search negative cache).
 * 4. For branded Turkish queries where FatSecret lacks the retail brand, falls back cleanly
 *    to the brand-stripped generic English query (never fabricating brand names on remote hits).
 * 5. Merges, deduplicates by `foodId`, and re-ranks locally by token overlap + brand match +
 *    preparation-state alignment + noise suppression.
 */

import type { FatSecretClient } from './client';
import {
  NegativeSearchCache,
  defaultNegativeSearchCache,
} from './searchCache';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  CustomBrandedFood,
  findMatchingCustomFoods,
} from './searchCustomFoods';
import {
  NormalizedSearchQuery,
  foldTurkishSearchText,
  isKnownBrandName,
  normalizeSearchQuery,
  stripTurkishSuffixes,
} from './searchNormalization';
import type { FoodSearchResult } from './types';

const ENGLISH_STOP_WORDS = new Set<string>([
  'with',
  'and',
  'or',
  'in',
  'of',
  'the',
  'a',
  'an',
  'per',
  'style',
  'for',
  'to',
  'from',
  'by',
  'on',
  'at',
]);

/**
 * Words that transform a base ingredient into a different dish/product category.
 * Penalised when they appear in a candidate name but were NOT requested in the query.
 */
const DISH_ALTERING_TOKENS = new Set<string>([
  'marinade',
  'seasoning',
  'pudding',
  'corbasi',
  'soup',
  'salad',
  'tostada',
  'burger',
  'pizza',
  'sandwich',
  'cookie',
  'cake',
  'cracker',
  'bar',
  'shake',
  'smoothie',
  'chip',
  'bite',
  'bread',
  'sauce',
  'dressing',
  'mix',
  'flavored',
  'flavor',
  'patty',
  'nugget',
  'dip',
  'pie',
  'muffin',
  'waffle',
  'pancake',
  'cereal',
  'granola',
  'candy',
  'syrup',
  'jam',
  'jelly',
  'juice',
  'drink',
  'tea',
  'coffee',
  'oil',
  'butter',
  'paste',
  'stew',
  'wrap',
  'roll',
  'dumpling',
  'noodle',
  'pasta',
  'broth',
]);

/**
 * Processing/variant modifiers that noticeably change a staple (e.g. "Frozen Yogurt" or
 * "Yogurt Covered Pretzels" when user asked for "ev yapimi yogurt") and get a lighter
 * penalty when unrequested.
 */
const UNREQUESTED_VARIANT_TOKENS = new Set<string>([
  'frozen',
  'covered',
  'coated',
  'sweetened',
  'powder',
  'instant',
  'dried',
  'candied',
]);

const COOKED_MODIFIER_SET = new Set<string>([
  'cooked',
  'boiled',
  'grilled',
  'baked',
  'roasted',
  'fried',
  'steamed',
  'sauteed',
  'pismis',
  'haslanmis',
  'izgara',
]);

const RAW_MODIFIER_SET = new Set<string>(['raw', 'uncooked', 'cig']);
const DRY_MODIFIER_SET = new Set<string>(['dry', 'uncooked', 'kuru']);

const MODIFIER_TOKENS = new Set<string>([
  'nonfat',
  'light',
  'lite',
  'low',
  'fat',
  'free',
  'skim',
  'lactose',
  'frozen',
  'fresh',
  'boiled',
  'grilled',
  'baked',
  'roasted',
  'fried',
  'raw',
  'dry',
  'cooked',
  'whole',
  'wheat',
  'plain',
  'greek',
  'basmati',
  'brown',
  'white',
  'red',
  'green',
  'dark',
  'sweet',
  'hot',
  'spicy',
  'skinless',
  'boneless',
  'unsweetened',
  'sugar',
]);

export interface AugmentedSearchOptions {
  maxResults?: number;
  signal?: AbortSignal;
  /** Optional extra Turkish -> English aliases merged over curated aliases. */
  aliases?: Record<string, string>;
  /** Override negative cache instance (defaults to `defaultNegativeSearchCache`). */
  negativeCache?: NegativeSearchCache;
  /** Disable negative caching for this call (defaults to true). */
  useNegativeCache?: boolean;
  /** Include local custom branded foods at the top of results (defaults to true). */
  includeCustomFoods?: boolean;
  /** Optional explicit custom foods list (useful for pure/deterministic tests). */
  customFoods?: readonly CustomBrandedFood[];
  /** Injectable timestamp (ms) for deterministic cache TTL tests. */
  now?: number;
}

export interface RankedFoodSearchResult {
  hit: FoodSearchResult;
  score: number;
  tokenOverlap: number;
  brandMatched: boolean;
  isCustomFood: boolean;
}

export interface AugmentedSearchResult {
  /** Final merged, deduplicated, locally re-ranked results. */
  results: FoodSearchResult[];
  /** Detailed scoring metadata parallel to `results` for diagnostics/tests. */
  ranked: RankedFoodSearchResult[];
  /** Normalisation details (English query, raw Turkish query, detected brand, aliases). */
  normalized: NormalizedSearchQuery;
  /** Exact remote search expressions actually sent to FatSecret. */
  queriesSent: string[];
  /** Candidate queries skipped because of the search-layer negative cache. */
  skippedFromNegativeCache: string[];
  /** Number of matching local custom foods surfaced. */
  customMatchesCount: number;
  /** True if the brand-stripped generic fallback query was executed. */
  usedBrandStrippedFallback: boolean;
  /** Honest Turkish UI hint when a requested Turkish brand was absent from FatSecret. */
  noBrandMatchHint?: string;
}

/**
 * Light, deterministic English singularisation for food token overlap scoring
 * (e.g. "tomatoes" -> "tomato", "seeds" -> "seed", "berries" -> "berry").
 */
export function stemEnglishFoodToken(token: string): string {
  const t = foldTurkishSearchText(token).replace(/[^a-z0-9]/g, '');
  if (t.length <= 3) return t;
  if (t.endsWith('ies') && t.length >= 5) {
    return `${t.slice(0, -3)}y`;
  }
  if (/(?:oes|ches|shes|xes|zes)$/.test(t) && t.length >= 5) {
    return t.slice(0, -2);
  }
  if (t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && t.length >= 4) {
    return t.slice(0, -1);
  }
  return t;
}

function tokenizeEnglishContent(text: string): string[] {
  return foldTurkishSearchText(text)
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 2 && !ENGLISH_STOP_WORDS.has(t))
    .map(stemEnglishFoodToken);
}

function tokenizeTurkishContent(text: string): string[] {
  return foldTurkishSearchText(text)
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 2 && !ENGLISH_STOP_WORDS.has(t))
    .map(t => stripTurkishSuffixes(t));
}

function computeTokenOverlap(
  queryTokens: readonly string[],
  candidateTokens: readonly string[]
): { coverage: number; precision: number; f1: number } {
  if (queryTokens.length === 0 || candidateTokens.length === 0) {
    return { coverage: 0, precision: 0, f1: 0 };
  }

  const qUnique = [...new Set(queryTokens)];
  const cUnique = [...new Set(candidateTokens)];

  let matchedQuery = 0;
  for (const qt of qUnique) {
    const hit = cUnique.some(
      ct =>
        ct === qt ||
        (qt.length >= 4 && ct.length >= 4 && (ct.startsWith(qt) || qt.startsWith(ct)))
    );
    if (hit) matchedQuery += 1;
  }

  let matchedCandidate = 0;
  for (const ct of cUnique) {
    const hit = qUnique.some(
      qt =>
        ct === qt ||
        (qt.length >= 4 && ct.length >= 4 && (ct.startsWith(qt) || qt.startsWith(ct)))
    );
    if (hit) matchedCandidate += 1;
  }

  const coverage = matchedQuery / qUnique.length;
  const precision = matchedCandidate / cUnique.length;
  const f1 =
    coverage + precision > 0
      ? (2 * coverage * precision) / (coverage + precision)
      : 0;

  return { coverage, precision, f1 };
}

function doesCandidateMatchBrand(hit: FoodSearchResult, matchedBrand: string | null): boolean {
  if (!matchedBrand) return false;
  const foldedBrand = foldTurkishSearchText(matchedBrand);
  if (!foldedBrand) return false;

  const brandText = foldTurkishSearchText(hit.brandName ?? '');
  const nameText = foldTurkishSearchText(hit.name);

  if (brandText && (brandText === foldedBrand || brandText.includes(foldedBrand))) {
    return true;
  }

  const escaped = foldedBrand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRe = new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i');
  return wordRe.test(nameText);
}

function normalizePhraseForEquality(text: string): string {
  return tokenizeEnglishContent(text).join(' ');
}

function hasAnyToken(tokenSet: ReadonlySet<string>, candidates: ReadonlySet<string>): boolean {
  for (const t of candidates) {
    if (tokenSet.has(t)) return true;
  }
  return false;
}

/**
 * Locally re-ranks merged search hits using token overlap, phrase match,
 * brand match, generic preference, modifier alignment, preparation-state alignment,
 * and noise suppression.
 * Local custom branded foods (`foodType === 'Custom'`) are always ranked above remote hits.
 */
export function rankFoodSearchResults(
  hits: readonly FoodSearchResult[],
  normalized: NormalizedSearchQuery,
  options?: {
    customScoresByFoodId?: ReadonlyMap<string, number>;
    usedBrandStrippedFallback?: boolean;
  }
): RankedFoodSearchResult[] {
  const enFoodTokens = tokenizeEnglishContent(
    normalized.brandStrippedEnglishQuery || normalized.englishQuery
  );
  const trFoodTokens = tokenizeTurkishContent(
    normalized.brandStrippedTurkishQuery || normalized.cleanedTurkishQuery
  );
  const allRequestedTokens = new Set<string>([...enFoodTokens, ...trFoodTokens]);

  const targetEnPhrase = normalizePhraseForEquality(
    normalized.brandStrippedEnglishQuery || normalized.englishQuery
  );
  const targetTrPhrase = normalizePhraseForEquality(
    normalized.brandStrippedTurkishQuery || normalized.cleanedTurkishQuery
  );

  const requestedModifiers = enFoodTokens.filter(t => MODIFIER_TOKENS.has(t));
  const queryWantsRaw = hasAnyToken(allRequestedTokens, RAW_MODIFIER_SET);
  const queryWantsDry = !queryWantsRaw && hasAnyToken(allRequestedTokens, DRY_MODIFIER_SET);
  const queryWantsCooked =
    !queryWantsRaw && !queryWantsDry && hasAnyToken(allRequestedTokens, COOKED_MODIFIER_SET);

  const ranked = hits.map((hit, originalIndex): RankedFoodSearchResult => {
    const isCustomFood = hit.foodType === CUSTOM_FOOD_TYPE;
    const brandMatched = doesCandidateMatchBrand(hit, normalized.matchedBrand);

    if (isCustomFood) {
      const customScore = options?.customScoresByFoodId?.get(hit.foodId) ?? 80;
      return {
        hit,
        score: 1000 + customScore,
        tokenOverlap: 1,
        brandMatched: brandMatched || Boolean(hit.brandName),
        isCustomFood: true,
      };
    }

    const candNameTokens = tokenizeEnglishContent(hit.name);
    const candDescTokens = tokenizeEnglishContent(`${hit.name} ${hit.description ?? ''}`);
    const candNameSet = new Set(candNameTokens);
    const candDescSet = new Set(candDescTokens);
    const candPhrase = candNameTokens.join(' ');

    const enOverlap = computeTokenOverlap(enFoodTokens, candNameTokens);
    const trOverlap = computeTokenOverlap(trFoodTokens, candNameTokens);

    const bestF1 = Math.max(enOverlap.f1, trOverlap.f1);
    const bestCoverage = Math.max(enOverlap.coverage, trOverlap.coverage);

    let score = bestF1 * 60 + bestCoverage * 20;

    // Exact & prefix phrase match bonuses
    if (
      (targetEnPhrase && candPhrase === targetEnPhrase) ||
      (targetTrPhrase && candPhrase === targetTrPhrase)
    ) {
      score += 32;
    } else if (
      (targetEnPhrase && candPhrase.startsWith(`${targetEnPhrase} `)) ||
      (targetTrPhrase && candPhrase.startsWith(`${targetTrPhrase} `))
    ) {
      score += 14;
    }

    // Brand match bonus (only when candidate also overlaps food tokens, or query is brand-only)
    if (brandMatched) {
      if (normalized.isStandaloneBrandQuery || bestCoverage >= 0.5) {
        score += 30;
      } else if (bestCoverage > 0) {
        score += 10;
      }
      // If bestCoverage === 0 (e.g. "Yayla Corbasi" for "Yayla chia tohumu"), grant 0 brand bonus.
    }

    // Generic preference when user did not ask for a brand, or when falling back to generic
    if (hit.foodType !== 'Brand') {
      if (!normalized.matchedBrand) {
        score += 10;
      } else if (options?.usedBrandStrippedFallback && !brandMatched) {
        score += 8;
      }
    }

    // Modifier alignment bonus (e.g. nonfat, frozen, boiled, grilled, lactose free, basmati)
    if (requestedModifiers.length > 0) {
      for (const mod of requestedModifiers) {
        if (candDescSet.has(mod)) {
          score += 6;
        }
      }
    }

    // Preparation-state conflict penalty when user explicitly asked for raw / cooked / dry
    const candIsRaw = hasAnyToken(candNameSet, RAW_MODIFIER_SET);
    const candIsCooked = hasAnyToken(candNameSet, COOKED_MODIFIER_SET);
    const candIsDry = hasAnyToken(candNameSet, DRY_MODIFIER_SET);

    if (queryWantsRaw && candIsCooked && !candIsRaw) {
      score -= 12;
    } else if (queryWantsCooked && (candIsRaw || candIsDry) && !candIsCooked) {
      score -= 12;
    } else if (queryWantsDry && candIsCooked && !candIsDry) {
      score -= 12;
    }

    // Dish-altering noise penalty (e.g. "Chia Pudding" when user asked for "chia seeds",
    // "Turkish Taouk Marinade" when user asked for "chicken breast")
    let noisePenalty = 0;
    for (const ct of candNameTokens) {
      if (DISH_ALTERING_TOKENS.has(ct) && !allRequestedTokens.has(ct)) {
        noisePenalty += 18;
      } else if (UNREQUESTED_VARIANT_TOKENS.has(ct) && !allRequestedTokens.has(ct)) {
        noisePenalty += 10;
      }
    }
    score -= Math.min(noisePenalty, 32);

    // Zero food-token overlap penalty pushes pure fuzzy noise to the bottom
    if (!normalized.isStandaloneBrandQuery && bestCoverage === 0) {
      score -= 45;
    }

    // Preserve FatSecret's popularity ordering on ties
    score += 2 / (1 + originalIndex);

    return {
      hit,
      score: Math.round(score * 100) / 100,
      tokenOverlap: Math.round(bestCoverage * 100) / 100,
      brandMatched,
      isCustomFood: false,
    };
  });

  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

/**
 * Executes an augmented search combining:
 * - Local custom branded foods (always pinned to top when matched)
 * - Normalised English query + raw Turkish query (when they differ)
 * - Brand-stripped generic fallback for Turkish brands missing from FatSecret
 * - Search-layer negative caching for 0-result queries and brands
 * - Deduplication + local re-ranking by token overlap and brand match
 */
export async function searchFoodsAugmented(
  rawQuery: string,
  client: FatSecretClient,
  options: AugmentedSearchOptions = {}
): Promise<AugmentedSearchResult> {
  const normalized = normalizeSearchQuery(rawQuery, {
    extraAliases: options.aliases,
  });

  if (!normalized.cleanedTurkishQuery) {
    return {
      results: [],
      ranked: [],
      normalized,
      queriesSent: [],
      skippedFromNegativeCache: [],
      customMatchesCount: 0,
      usedBrandStrippedFallback: false,
    };
  }

  const maxResults = options.maxResults ?? 5;
  const useNegCache = options.useNegativeCache ?? true;
  const negCache = options.negativeCache ?? defaultNegativeSearchCache;
  const includeCustomFoods = options.includeCustomFoods ?? true;

  if (useNegCache) {
    await negCache.hydrate();
  }

  // 1. Match local custom branded foods first
  const customMatches = includeCustomFoods
    ? await findMatchingCustomFoods(normalized.cleanedTurkishQuery, {
        englishQuery: normalized.englishQuery,
        customFoods: options.customFoods,
        limit: maxResults,
      })
    : [];

  const customScoresByFoodId = new Map<string, number>();
  const mergedById = new Map<string, FoodSearchResult>();
  for (const cm of customMatches) {
    customScoresByFoodId.set(cm.searchResult.foodId, cm.score);
    if (!mergedById.has(cm.searchResult.foodId)) {
      mergedById.set(cm.searchResult.foodId, cm.searchResult);
    }
  }

  // 2. Build primary augmented query list: normalised English + raw Turkish (when they differ)
  const primaryQueries: string[] = [];
  const seenFoldedQueries = new Set<string>();
  const addPrimaryQuery = (q: string) => {
    const trimmed = q.trim();
    const folded = foldTurkishSearchText(trimmed);
    if (!trimmed || !folded || seenFoldedQueries.has(folded)) return;
    seenFoldedQueries.add(folded);
    primaryQueries.push(trimmed);
  };

  addPrimaryQuery(normalized.englishQuery);
  addPrimaryQuery(normalized.cleanedTurkishQuery);

  const queriesSent: string[] = [];
  const skippedFromNegativeCache: string[] = [];
  const remoteHits: FoodSearchResult[] = [];
  let lastError: unknown = null;
  let successfulRemoteCalls = 0;

  async function executeSingleRemoteQuery(
    queryExpr: string,
    opts: { containsMatchedBrand: boolean }
  ): Promise<FoodSearchResult[]> {
    const foldedExpr = foldTurkishSearchText(queryExpr);

    if (useNegCache) {
      if (negCache.hasZeroResultQuery(foldedExpr, options.now)) {
        skippedFromNegativeCache.push(queryExpr);
        return [];
      }
      if (
        opts.containsMatchedBrand &&
        normalized.matchedBrand &&
        negCache.hasZeroResultBrand(normalized.matchedBrand, options.now)
      ) {
        skippedFromNegativeCache.push(queryExpr);
        return [];
      }
    }

    queriesSent.push(queryExpr);
    try {
      const hits = await client.searchFoods(queryExpr, {
        maxResults,
        skipAlias: true,
        signal: options.signal,
      });
      successfulRemoteCalls += 1;

      if (hits.length === 0 && useNegCache) {
        await negCache.recordZeroResultQuery(foldedExpr, options.now);
        if (
          (normalized.isStandaloneBrandQuery && normalized.matchedBrand) ||
          isKnownBrandName(queryExpr)
        ) {
          await negCache.recordZeroResultBrand(
            normalized.matchedBrand ?? queryExpr,
            options.now
          );
        }
      }
      return hits;
    } catch (err) {
      lastError = err;
      return [];
    }
  }

  for (const q of primaryQueries) {
    const containsBrand = Boolean(
      normalized.matchedBrand &&
        foldTurkishSearchText(q).includes(foldTurkishSearchText(normalized.matchedBrand))
    );
    const hits = await executeSingleRemoteQuery(q, {
      containsMatchedBrand: containsBrand,
    });
    remoteHits.push(...hits);
  }

  // 3. Brand-stripped generic fallback when a known brand was queried and remote results
  //    lacked a genuine brand + food match (e.g. Turkish retail brands absent from FatSecret)
  let usedBrandStrippedFallback = false;
  if (
    normalized.matchedBrand &&
    normalized.brandStrippedEnglishQuery &&
    !seenFoldedQueries.has(foldTurkishSearchText(normalized.brandStrippedEnglishQuery))
  ) {
    const preRank = rankFoodSearchResults(remoteHits, normalized);
    const hasRelevantBrandHit = preRank.some(
      r => r.brandMatched && r.tokenOverlap >= 0.5
    );
    const hasStrongGenericHit = preRank.some(
      r => r.tokenOverlap >= 0.8 && r.score >= 55
    );

    if (!hasRelevantBrandHit && !hasStrongGenericHit) {
      usedBrandStrippedFallback = true;
      seenFoldedQueries.add(foldTurkishSearchText(normalized.brandStrippedEnglishQuery));
      const fallbackHits = await executeSingleRemoteQuery(
        normalized.brandStrippedEnglishQuery,
        { containsMatchedBrand: false }
      );
      remoteHits.push(...fallbackHits);
    }
  }

  // If every attempted remote request threw an error and we have no local/cached hits, surface it
  if (
    queriesSent.length > 0 &&
    successfulRemoteCalls === 0 &&
    mergedById.size === 0 &&
    lastError !== null
  ) {
    throw lastError;
  }

  // 4. Deduplicate by foodId (local custom foods take precedence over duplicate bound generic)
  for (const hit of remoteHits) {
    if (!hit.foodId) continue;
    if (!mergedById.has(hit.foodId)) {
      mergedById.set(hit.foodId, hit);
    }
  }

  // 5. Re-rank locally by token overlap + brand match + custom food pin
  const rankedAll = rankFoodSearchResults(Array.from(mergedById.values()), normalized, {
    customScoresByFoodId,
    usedBrandStrippedFallback,
  });

  const slicedRanked = rankedAll.slice(0, maxResults);
  const results = slicedRanked.map(r => r.hit);

  const hasRemoteBrandMatch = slicedRanked.some(
    r => !r.isCustomFood && r.brandMatched && r.tokenOverlap >= 0.5
  );
  const noBrandMatchHint =
    normalized.matchedBrand && customMatches.length === 0 && !hasRemoteBrandMatch
      ? CUSTOM_FOOD_UI_COPY.noBrandResultHint
      : undefined;

  return {
    results,
    ranked: slicedRanked,
    normalized,
    queriesSent,
    skippedFromNegativeCache,
    customMatchesCount: customMatches.length,
    usedBrandStrippedFallback,
    ...(noBrandMatchHint ? { noBrandMatchHint } : {}),
  };
}

/**
 * Convenience drop-in helper returning just the ranked `FoodSearchResult[]`.
 */
export async function searchFoodsWithQuality(
  rawQuery: string,
  client: FatSecretClient,
  options: AugmentedSearchOptions = {}
): Promise<FoodSearchResult[]> {
  const { results } = await searchFoodsAugmented(rawQuery, client, options);
  return results;
}
