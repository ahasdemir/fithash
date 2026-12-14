/**
 * Local custom branded food layer bound honestly to FatSecret generic foods.
 *
 * FatSecret's database contains almost no Turkish retail brands (e.g. Yayla, Pınar, Sütaş, Banvit).
 * Rather than faking or rewriting remote FatSecret results, this module lets the user define a
 * local custom branded food once (e.g. "Yayla Chia Tohumu") bound to a chosen FatSecret generic
 * food (e.g. "Chia Seeds") for authoritative macros and servings.
 *
 * Matching custom foods are pinned to the top of search results with clear Turkish attribution.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { pick } from '../../i18n/core';
import {
  foldTurkishSearchText,
  stripTurkishSuffixes,
} from './searchNormalization';
import type {
  FoodSearchResult,
  ResolvedFoodCandidate,
  ServingOption,
} from './types';

export const CUSTOM_FOODS_STORAGE_KEY = '@fithash/fatsecret_custom_foods_v1';
export const CUSTOM_FOOD_TYPE = 'Custom' as const;

/** Turkish UI copy for custom branded food creation, attribution, and empty states. */
export const CUSTOM_FOOD_UI_COPY = {
  get badgeLabel(): string { return pick('Özel Kayıt', 'Custom'); },
  get boundSourcePrefix(): string { return pick('Makro kaynağı', 'Macro source'); },
  get createCtaLabel(): string { return pick('Özel markalı ürün olarak kaydet', 'Save as custom branded product'); },
  get createModalTitle(): string { return pick('Özel Markalı Ürün Ekle', 'Add Custom Branded Product'); },
  get editModalTitle(): string { return pick('Özel Ürünü Düzenle', 'Edit Custom Product'); },
  get brandFieldLabel(): string { return pick('Marka', 'Brand'); },
  get brandPlaceholder(): string { return pick('Örn. Yayla, Pınar, Sütaş', 'e.g. Yayla, Chobani, Kirkland'); },
  get nameFieldLabel(): string { return pick('Ürün adı', 'Product name'); },
  get namePlaceholder(): string { return pick('Örn. Yayla Chia Tohumu', 'e.g. Organic Chia Seeds'); },
  get boundFoodFieldLabel(): string { return pick('Makrolar için FatSecret genel besini', 'FatSecret generic food for macros'); },
  get saveButtonLabel(): string { return pick('Kaydet', 'Save'); },
  get deleteButtonLabel(): string { return pick('Sil', 'Delete'); },
  get savedNotice(): string { return pick('Özel ürün kaydedildi. Bundan sonra aramalarda en üstte görünecek.', 'Custom product saved. It will now appear at the top of search results.'); },
  get noBrandResultHint(): string {
    return pick(
      'Bu marka FatSecret veritabanında bulunamadı. Genel bir besine bağlayarak özel ürün oluşturabilirsiniz.',
      'This brand was not found in the FatSecret database. You can create a custom product linked to a generic food.'
    );
  },
  get validationEmptyName(): string { return pick('Ürün adı boş olamaz.', 'Product name cannot be empty.'); },
  get validationEmptyBrand(): string { return pick('Marka adı boş olamaz.', 'Brand name cannot be empty.'); },
  get validationMissingBoundFood(): string { return pick('Makrolar için bağlanacak FatSecret besini seçilmelidir.', 'A FatSecret food must be selected for macros.'); },
};

export interface CustomBrandedFood {
  /** Local unique identifier (distinct from FatSecret numeric foodId). */
  id: string;
  /** User-facing display name, e.g. "Yayla Chia Tohumu". */
  displayName: string;
  /** Brand name, e.g. "Yayla". */
  brandName: string;
  /** Optional additional Turkish/English search phrases associated with this product. */
  aliases?: string[];
  /** Precomputed diacritic-folded key for deduplication and matching. */
  normalizedKey: string;
  /** Real FatSecret generic foodId that provides authoritative macros and servings. */
  boundFoodId: string;
  /** Real FatSecret generic food name (displayed honestly to the user). */
  boundFoodName: string;
  /** Optional preferred servingId on the bound FatSecret food. */
  boundServingId?: string;
  /** Optional summary serving description from the bound FatSecret food. */
  boundServingDescription?: string;
  boundCalories?: number;
  boundProtein?: number;
  boundCarbs?: number;
  boundFat?: number;
  /** Cached authoritative servings from the bound generic FatSecret food. */
  boundServings?: ServingOption[];
  createdAt: number;
  updatedAt: number;
}

export interface CreateCustomFoodInput {
  displayName: string;
  brandName: string;
  aliases?: string[];
  boundFoodId: string;
  boundFoodName: string;
  boundServingId?: string;
  boundServingDescription?: string;
  boundCalories?: number;
  boundProtein?: number;
  boundCarbs?: number;
  boundFat?: number;
  boundServings?: ServingOption[];
}

export interface UpdateCustomFoodPatch {
  displayName?: string;
  brandName?: string;
  aliases?: string[];
  boundFoodId?: string;
  boundFoodName?: string;
  boundServingId?: string;
  boundServingDescription?: string;
  boundCalories?: number;
  boundProtein?: number;
  boundCarbs?: number;
  boundFat?: number;
  boundServings?: ServingOption[];
}

export interface CustomFoodMatch {
  record: CustomBrandedFood;
  score: number;
  searchResult: FoodSearchResult;
}

interface PersistedCustomFoodsPayload {
  schemaVersion: 1;
  items: CustomBrandedFood[];
}

let inMemoryCache: CustomBrandedFood[] | null = null;

function generateCustomFoodId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `custom_${Date.now().toString(36)}_${rand}`;
}

function buildNormalizedKey(displayName: string, brandName: string): string {
  const foldedName = foldTurkishSearchText(displayName);
  const foldedBrand = foldTurkishSearchText(brandName);
  if (foldedBrand && !foldedName.includes(foldedBrand)) {
    return `${foldedBrand} ${foldedName}`.trim();
  }
  return foldedName;
}

function tokenizeForCustomMatch(text: string): string[] {
  const folded = foldTurkishSearchText(text);
  if (!folded) return [];
  const raw = folded.split(/[^a-z0-9]+/).filter(t => t.length >= 2);
  const expanded = new Set<string>();
  for (const tok of raw) {
    expanded.add(tok);
    const stemmed = stripTurkishSuffixes(tok);
    if (stemmed.length >= 2) {
      expanded.add(stemmed);
    }
  }
  return [...expanded];
}

function isValidCustomFood(item: unknown): item is CustomBrandedFood {
  if (!item || typeof item !== 'object') return false;
  const c = item as Partial<CustomBrandedFood>;
  return (
    typeof c.id === 'string' &&
    c.id.length > 0 &&
    typeof c.displayName === 'string' &&
    c.displayName.trim().length > 0 &&
    typeof c.brandName === 'string' &&
    c.brandName.trim().length > 0 &&
    typeof c.boundFoodId === 'string' &&
    c.boundFoodId.trim().length > 0 &&
    typeof c.boundFoodName === 'string' &&
    c.boundFoodName.trim().length > 0
  );
}

async function persistCustomFoods(items: CustomBrandedFood[]): Promise<void> {
  inMemoryCache = items;
  const payload: PersistedCustomFoodsPayload = {
    schemaVersion: 1,
    items,
  };
  await AsyncStorage.setItem(CUSTOM_FOODS_STORAGE_KEY, JSON.stringify(payload));
}

/**
 * Loads all user-defined local custom branded foods from AsyncStorage.
 */
export async function loadCustomFoods(options?: {
  forceReload?: boolean;
}): Promise<CustomBrandedFood[]> {
  if (inMemoryCache && !options?.forceReload) {
    return [...inMemoryCache];
  }
  try {
    const raw = await AsyncStorage.getItem(CUSTOM_FOODS_STORAGE_KEY);
    if (!raw) {
      inMemoryCache = [];
      return [];
    }
    const parsed = JSON.parse(raw) as Partial<PersistedCustomFoodsPayload>;
    if (!parsed || !Array.isArray(parsed.items)) {
      inMemoryCache = [];
      return [];
    }
    const valid = parsed.items.filter(isValidCustomFood);
    inMemoryCache = valid;
    return [...valid];
  } catch {
    inMemoryCache = [];
    return [];
  }
}

/**
 * Saves (creates or updates by normalized name+brand key) a local custom branded food
 * bound to a real FatSecret generic food.
 */
export async function saveCustomFood(
  input: CreateCustomFoodInput
): Promise<CustomBrandedFood> {
  const displayName = String(input.displayName ?? '').replace(/\s+/g, ' ').trim();
  const brandName = String(input.brandName ?? '').replace(/\s+/g, ' ').trim();
  const boundFoodId = String(input.boundFoodId ?? '').trim();
  const boundFoodName = String(input.boundFoodName ?? '').replace(/\s+/g, ' ').trim();

  if (!displayName) {
    throw new Error(CUSTOM_FOOD_UI_COPY.validationEmptyName);
  }
  if (!brandName) {
    throw new Error(CUSTOM_FOOD_UI_COPY.validationEmptyBrand);
  }
  if (!boundFoodId || !boundFoodName) {
    throw new Error(CUSTOM_FOOD_UI_COPY.validationMissingBoundFood);
  }

  const existingList = await loadCustomFoods();
  const normalizedKey = buildNormalizedKey(displayName, brandName);
  const now = Date.now();
  const cleanedAliases = (input.aliases ?? [])
    .map(a => String(a).replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const existingIdx = existingList.findIndex(
    item => item.normalizedKey === normalizedKey
  );

  const record: CustomBrandedFood = {
    id: existingIdx >= 0 ? existingList[existingIdx].id : generateCustomFoodId(),
    displayName,
    brandName,
    ...(cleanedAliases.length > 0 ? { aliases: [...new Set(cleanedAliases)] } : {}),
    normalizedKey,
    boundFoodId,
    boundFoodName,
    ...(input.boundServingId ? { boundServingId: input.boundServingId } : {}),
    ...(input.boundServingDescription
      ? { boundServingDescription: input.boundServingDescription }
      : {}),
    ...(input.boundCalories !== undefined ? { boundCalories: input.boundCalories } : {}),
    ...(input.boundProtein !== undefined ? { boundProtein: input.boundProtein } : {}),
    ...(input.boundCarbs !== undefined ? { boundCarbs: input.boundCarbs } : {}),
    ...(input.boundFat !== undefined ? { boundFat: input.boundFat } : {}),
    ...(input.boundServings && input.boundServings.length > 0
      ? { boundServings: input.boundServings }
      : {}),
    createdAt: existingIdx >= 0 ? existingList[existingIdx].createdAt : now,
    updatedAt: now,
  };

  const next =
    existingIdx >= 0
      ? existingList.map((item, idx) => (idx === existingIdx ? record : item))
      : [record, ...existingList];

  await persistCustomFoods(next);
  return record;
}

/**
 * Convenience helper for UI modals: binds a new custom branded food (e.g. "Yayla Chia Tohumu")
 * directly to a hydrated FatSecret generic `ResolvedFoodCandidate`.
 */
export async function bindCustomFoodToCandidate(params: {
  displayName: string;
  brandName: string;
  aliases?: string[];
  candidate: ResolvedFoodCandidate;
}): Promise<CustomBrandedFood> {
  const { displayName, brandName, aliases, candidate } = params;
  return saveCustomFood({
    displayName,
    brandName,
    aliases,
    boundFoodId: candidate.foodId,
    boundFoodName: candidate.name,
    boundServingId: candidate.serving.servingId,
    boundServingDescription: candidate.serving.description,
    boundCalories: candidate.serving.calories,
    boundProtein: candidate.serving.protein,
    boundCarbs: candidate.serving.carbs,
    boundFat: candidate.serving.fat,
    boundServings: candidate.servings,
  });
}

/**
 * Updates an existing custom branded food record by `id`.
 */
export async function updateCustomFood(
  id: string,
  patch: UpdateCustomFoodPatch
): Promise<CustomBrandedFood | null> {
  const existingList = await loadCustomFoods();
  const idx = existingList.findIndex(item => item.id === id);
  if (idx < 0) return null;

  const current = existingList[idx];
  const nextDisplayName = (patch.displayName ?? current.displayName)
    .replace(/\s+/g, ' ')
    .trim();
  const nextBrandName = (patch.brandName ?? current.brandName)
    .replace(/\s+/g, ' ')
    .trim();
  const nextBoundFoodId = (patch.boundFoodId ?? current.boundFoodId).trim();
  const nextBoundFoodName = (patch.boundFoodName ?? current.boundFoodName)
    .replace(/\s+/g, ' ')
    .trim();

  if (!nextDisplayName) throw new Error(CUSTOM_FOOD_UI_COPY.validationEmptyName);
  if (!nextBrandName) throw new Error(CUSTOM_FOOD_UI_COPY.validationEmptyBrand);
  if (!nextBoundFoodId || !nextBoundFoodName) {
    throw new Error(CUSTOM_FOOD_UI_COPY.validationMissingBoundFood);
  }

  const updated: CustomBrandedFood = {
    ...current,
    ...patch,
    id: current.id,
    displayName: nextDisplayName,
    brandName: nextBrandName,
    boundFoodId: nextBoundFoodId,
    boundFoodName: nextBoundFoodName,
    normalizedKey: buildNormalizedKey(nextDisplayName, nextBrandName),
    updatedAt: Date.now(),
  };

  const next = existingList.map((item, i) => (i === idx ? updated : item));
  await persistCustomFoods(next);
  return updated;
}

/**
 * Deletes a custom branded food by `id`.
 */
export async function deleteCustomFood(id: string): Promise<boolean> {
  const existingList = await loadCustomFoods();
  const next = existingList.filter(item => item.id !== id);
  if (next.length === existingList.length) return false;
  await persistCustomFoods(next);
  return true;
}

/**
 * Clears all stored custom branded foods (also clears in-memory cache).
 */
export async function clearCustomFoods(): Promise<void> {
  inMemoryCache = [];
  await AsyncStorage.removeItem(CUSTOM_FOODS_STORAGE_KEY);
}

/**
 * Resets only the in-memory cache (useful for cold-start persistence tests).
 */
export function resetCustomFoodsMemoryCache(): void {
  inMemoryCache = null;
}

/**
 * Converts a local `CustomBrandedFood` into an honest `FoodSearchResult` whose
 * `foodId` points to the bound FatSecret generic food and whose description clearly
 * discloses the FatSecret generic macro source in Turkish.
 */
export function customFoodToSearchResult(record: CustomBrandedFood): FoodSearchResult {
  const macroParts: string[] = [];
  if (record.boundServingDescription) {
    macroParts.push(record.boundServingDescription);
  }
  if (record.boundCalories !== undefined) {
    macroParts.push(`${Math.round(record.boundCalories)} kcal`);
  }
  const sourceNote = `${CUSTOM_FOOD_UI_COPY.badgeLabel} · ${CUSTOM_FOOD_UI_COPY.boundSourcePrefix}: ${record.boundFoodName}`;
  const description =
    macroParts.length > 0 ? `${sourceNote} (${macroParts.join(' · ')})` : sourceNote;

  return {
    foodId: record.boundFoodId,
    name: record.displayName,
    brandName: record.brandName,
    foodType: CUSTOM_FOOD_TYPE,
    description,
    servingDescription: record.boundServingDescription ?? sourceNote,
    calories: record.boundCalories,
    protein: record.boundProtein,
    carbs: record.boundCarbs,
    fat: record.boundFat,
    servings: record.boundServings,
  };
}

/**
 * Scores a custom food record against a search query (supporting Turkish diacritics,
 * suffix stripping, aliases, brand prefix, and bound generic food name).
 */
function scoreCustomFoodRecord(
  record: CustomBrandedFood,
  foldedQuery: string,
  queryTokens: string[],
  englishQuery?: string
): number {
  const candidatePhrases = [
    record.normalizedKey,
    foldTurkishSearchText(record.displayName),
    ...(record.aliases ?? []).map(a => foldTurkishSearchText(a)),
  ].filter(Boolean);

  // Exact full phrase match
  if (candidatePhrases.some(p => p === foldedQuery)) {
    return 100;
  }

  // Starts-with or substring match on full phrase (e.g. "yayla chia" -> "yayla chia tohumu")
  if (candidatePhrases.some(p => p.startsWith(foldedQuery) && foldedQuery.length >= 3)) {
    return 90;
  }
  if (candidatePhrases.some(p => foldedQuery.includes(p) && p.length >= 4)) {
    return 86;
  }

  const recordTokenSet = new Set<string>([
    ...tokenizeForCustomMatch(record.displayName),
    ...tokenizeForCustomMatch(record.brandName),
    ...tokenizeForCustomMatch(record.boundFoodName),
    ...(record.aliases ?? []).flatMap(a => tokenizeForCustomMatch(a)),
  ]);

  const effectiveQueryTokens = new Set<string>([
    ...queryTokens,
    ...(englishQuery ? tokenizeForCustomMatch(englishQuery) : []),
  ]);

  if (queryTokens.length === 0) return 0;

  let matchedRawQueryTokens = 0;
  for (const qt of queryTokens) {
    if (
      recordTokenSet.has(qt) ||
      [...recordTokenSet].some(rt => rt.startsWith(qt) && qt.length >= 3)
    ) {
      matchedRawQueryTokens += 1;
    }
  }

  // Also check brand + English overlap (e.g., query "yayla chia seeds" matches "Yayla Chia Tohumu" bound to "Chia Seeds")
  const foldedBrand = foldTurkishSearchText(record.brandName);
  const brandMatched =
    foldedBrand.length >= 2 &&
    (foldedQuery.includes(foldedBrand) || effectiveQueryTokens.has(foldedBrand));

  let matchedExpandedTokens = 0;
  for (const qt of effectiveQueryTokens) {
    if (recordTokenSet.has(qt)) {
      matchedExpandedTokens += 1;
    }
  }

  const rawCoverage = matchedRawQueryTokens / queryTokens.length;
  const expandedCoverage =
    effectiveQueryTokens.size > 0
      ? matchedExpandedTokens / effectiveQueryTokens.size
      : 0;
  const bestCoverage = Math.max(rawCoverage, expandedCoverage);

  // Require brand match OR strong multi-token match so generic searches like "tohumu"
  // don't accidentally match unrelated custom foods unless genuinely relevant.
  if (brandMatched && bestCoverage >= 0.5) {
    return Math.round(55 + bestCoverage * 35);
  }
  if (queryTokens.length === 1 && brandMatched) {
    return 72;
  }
  if (bestCoverage >= 0.85 && matchedRawQueryTokens >= 2) {
    return Math.round(50 + bestCoverage * 30);
  }

  return 0;
}

/**
 * Finds local custom branded foods matching `query`, sorted by descending relevance.
 */
export async function findMatchingCustomFoods(
  query: string,
  options?: {
    englishQuery?: string;
    customFoods?: readonly CustomBrandedFood[];
    limit?: number;
  }
): Promise<CustomFoodMatch[]> {
  const foldedQuery = foldTurkishSearchText(query);
  if (!foldedQuery) return [];

  const records = options?.customFoods
    ? [...options.customFoods]
    : await loadCustomFoods();
  if (records.length === 0) return [];

  const queryTokens = foldedQuery
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 2)
    .map(t => stripTurkishSuffixes(t));

  const matches: CustomFoodMatch[] = [];
  for (const record of records) {
    const score = scoreCustomFoodRecord(
      record,
      foldedQuery,
      queryTokens,
      options?.englishQuery
    );
    if (score > 0) {
      matches.push({
        record,
        score,
        searchResult: customFoodToSearchResult(record),
      });
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.record.updatedAt - a.record.updatedAt;
  });

  const limit = options?.limit ?? 5;
  return matches.slice(0, limit);
}
