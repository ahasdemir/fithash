import AsyncStorage from '@react-native-async-storage/async-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FatSecretClient } from '../src/services/fatsecret/client';
import { createNegativeSearchCache } from '../src/services/fatsecret/searchCache';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  bindCustomFoodToCandidate,
  clearCustomFoods,
  deleteCustomFood,
  findMatchingCustomFoods,
  loadCustomFoods,
  resetCustomFoodsMemoryCache,
  saveCustomFood,
  updateCustomFood,
} from '../src/services/fatsecret/searchCustomFoods';
import {
  rankFoodSearchResults,
  searchFoodsAugmented,
} from '../src/services/fatsecret/searchEngine';
import {
  foldTurkishSearchText,
  normalizeSearchQuery,
  normalizeTurkishSearchLower,
  stripTurkishSuffixes,
} from '../src/services/fatsecret/searchNormalization';
import type { FoodSearchResult, ResolvedFoodCandidate } from '../src/services/fatsecret/types';

function makeMockClient(
  responsesByQuery: Record<string, FoodSearchResult[] | Error>
): { client: FatSecretClient; searchCalls: Array<{ query: string; skipAlias?: boolean }> } {
  const searchCalls: Array<{ query: string; skipAlias?: boolean }> = [];
  const client: FatSecretClient = {
    baseUrl: 'https://mock.fatsecret.test',
    resolveQuery: q => q,
    getDiary: vi.fn(),
    getFood: vi.fn(),
    logFood: vi.fn(),
    deleteFoodEntry: vi.fn(),
    searchFoods: vi.fn(async (query, options) => {
      searchCalls.push({ query, skipAlias: options?.skipAlias });
      const exact = responsesByQuery[query];
      const lower = responsesByQuery[query.toLowerCase()];
      const entry = exact ?? lower ?? [];
      if (entry instanceof Error) {
        throw entry;
      }
      return entry;
    }),
  };
  return { client, searchCalls };
}

describe('Turkish -> English search normalisation layer', () => {
  it('folds all Turkish uppercase/lowercase diacritics and combining marks deterministically', () => {
    expect(foldTurkishSearchText('Ispanak İspanak ISPANAK İSPANAK')).toBe(
      'ispanak ispanak ispanak ispanak'
    );
    expect(foldTurkishSearchText('Şeker şalgam Ğğ Üzüm ün Öğle özet Çiğ çorba')).toBe(
      'seker salgam gg uzum un ogle ozet cig corba'
    );
    expect(foldTurkishSearchText('İÇİM PINAR SÜTAŞ YAYLA TAVUK GÖĞSÜ')).toBe(
      'icim pinar sutas yayla tavuk gogsu'
    );
    expect(foldTurkishSearchText('Kâse Helvâ')).toBe('kase helva');
    // Decomposed NFD characters (e.g. I + combining dot above, c + combining cedilla)
    expect(foldTurkishSearchText('I\u0307c\u0327im S\u0327ehriye')).toBe('icim sehriye');
    expect(normalizeTurkishSearchLower('İÇİM ISPANAK')).toBe('içim ıspanak');
  });

  it('strips Turkish plural and possessive suffixes cleanly without corrupting invariant stems', () => {
    // Plurals & plural-possessives
    expect(stripTurkishSuffixes('domatesler')).toBe('domates');
    expect(stripTurkishSuffixes('domatesleri')).toBe('domates');
    expect(stripTurkishSuffixes('yumurtalar')).toBe('yumurta');
    expect(stripTurkishSuffixes('elmaları')).toBe('elma');
    expect(stripTurkishSuffixes('tohumları')).toBe('tohum');
    expect(stripTurkishSuffixes('biberler')).toBe('biber');

    // Possessives & consonant mutation restoration
    expect(stripTurkishSuffixes('çorbası')).toBe('corba');
    expect(stripTurkishSuffixes('salatası')).toBe('salata');
    expect(stripTurkishSuffixes('ezmesi')).toBe('ezme');
    expect(stripTurkishSuffixes('pilavı')).toBe('pilav');
    expect(stripTurkishSuffixes('reçeli')).toBe('recel');
    expect(stripTurkishSuffixes('sosu')).toBe('sos');
    expect(stripTurkishSuffixes('tohumu')).toBe('tohum');
    expect(stripTurkishSuffixes('ekmeği')).toBe('ekmek');
    expect(stripTurkishSuffixes('balığı')).toBe('balik');
    expect(stripTurkishSuffixes('göğsü')).toBe('gogus');
    expect(stripTurkishSuffixes('yoğurdu')).toBe('yogurt');
    expect(stripTurkishSuffixes('yağı')).toBe('yag');
    expect(stripTurkishSuffixes('patatesi')).toBe('patates');
    expect(stripTurkishSuffixes('domatesi')).toBe('domates');

    // Protected invariant stems & loanwords must NOT be truncated
    expect(stripTurkishSuffixes('suşi')).toBe('susi');
    expect(stripTurkishSuffixes('hamsi')).toBe('hamsi');
    expect(stripTurkishSuffixes('kayısı')).toBe('kayisi');
    expect(stripTurkishSuffixes('brokoli')).toBe('brokoli');
    expect(stripTurkishSuffixes('basmati')).toBe('basmati');
    expect(stripTurkishSuffixes('tiramisu')).toBe('tiramisu');
    expect(stripTurkishSuffixes('mantı')).toBe('manti');
    expect(stripTurkishSuffixes('bisküvi')).toBe('biskuvi');
    expect(stripTurkishSuffixes('lokum')).toBe('lokum');
    expect(stripTurkishSuffixes('tohum')).toBe('tohum');
    expect(stripTurkishSuffixes('regular')).toBe('regular');
    expect(stripTurkishSuffixes('kiler')).toBe('kiler');
  });

  it('normalises real Turkish diary foods into accurate English queries and strips quantities', () => {
    expect(normalizeSearchQuery('Tavuk Göğüs Eti')).toMatchObject({
      englishQuery: 'chicken breast',
      matchedBrand: null,
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('200 g Domatesler')).toMatchObject({
      cleanedTurkishQuery: 'Domatesler',
      englishQuery: 'tomato',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Yayla Chia Tohumu')).toMatchObject({
      matchedBrand: 'yayla',
      englishQuery: 'yayla chia seeds',
      brandStrippedEnglishQuery: 'chia seeds',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Sütlaç')).toMatchObject({
      englishQuery: 'rice pudding',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Dereotu')).toMatchObject({
      englishQuery: 'dill',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Erişte')).toMatchObject({
      englishQuery: 'egg noodles',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Ayva Reçeli')).toMatchObject({
      englishQuery: 'quince jam',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Ayçiçek Yağı')).toMatchObject({
      englishQuery: 'sunflower oil',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Pirinç Pilavı')).toMatchObject({
      englishQuery: 'rice pilaf',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Sek Light Kaymaksız Yoğurt')).toMatchObject({
      matchedBrand: 'sek',
      englishQuery: 'sek nonfat plain yogurt',
      brandStrippedEnglishQuery: 'nonfat plain yogurt',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Harras Dondurulmuş Bezelye')).toMatchObject({
      matchedBrand: 'harras',
      englishQuery: 'harras frozen green peas',
      brandStrippedEnglishQuery: 'frozen green peas',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('Fit Grains Pirinç Patlağı')).toMatchObject({
      matchedBrand: 'fit grains',
      englishQuery: 'fit grains rice cake',
      brandStrippedEnglishQuery: 'rice cake',
      wasTranslated: true,
    });
    expect(normalizeSearchQuery('İçim Rahat Laktozsuz Labne')).toMatchObject({
      matchedBrand: 'içim',
      brandStrippedEnglishQuery: 'lactose free cream cheese',
      wasTranslated: true,
    });
  });

  it('distinguishes traditional Turkish dishes from brand homonyms', () => {
    expect(normalizeSearchQuery('Yayla çorbası')).toMatchObject({
      matchedBrand: null,
      englishQuery: 'yogurt rice soup',
    });
    expect(normalizeSearchQuery('Tavuk göğüs eti')).toMatchObject({
      matchedBrand: null,
      englishQuery: 'chicken breast',
    });
    expect(normalizeSearchQuery('Eti çikolatalı gofret')).toMatchObject({
      matchedBrand: 'eti',
      brandStrippedEnglishQuery: 'chocolate wafer',
    });
  });

  it('preserves untranslated standalone Turkish brands verbatim for accurate 0-result detection', () => {
    const pinar = normalizeSearchQuery('Pınar');
    expect(pinar.wasTranslated).toBe(false);
    expect(pinar.isStandaloneBrandQuery).toBe(true);
    expect(pinar.englishQuery).toBe('Pınar');
    expect(pinar.matchedBrand).toBe('pınar');
  });
});

describe('Query augmentation, merging, deduplication, and local re-ranking', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await clearCustomFoods();
  });

  it('sends both normalised English and raw Turkish queries, deduplicates, and ranks real food above noise', async () => {
    const { client, searchCalls } = makeMockClient({
      'chicken breast': [
        {
          foodId: '1641',
          name: 'Chicken Breast',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 165kcal',
        },
        {
          foodId: '999',
          name: 'Turkish Taouk Marinade',
          brandName: 'SomeBrand',
          foodType: 'Brand',
          description: 'Per 100g - Calories: 80kcal',
        },
      ],
      'tavuk göğsü': [
        {
          foodId: '999',
          name: 'Turkish Taouk Marinade',
          brandName: 'SomeBrand',
          foodType: 'Brand',
          description: 'Per 100g - Calories: 80kcal',
        },
      ],
    });

    const negCache = createNegativeSearchCache({ persist: false });
    const out = await searchFoodsAugmented('tavuk göğsü', client, {
      maxResults: 5,
      negativeCache: negCache,
    });

    expect(searchCalls).toEqual([
      { query: 'chicken breast', skipAlias: true },
      { query: 'tavuk göğsü', skipAlias: true },
    ]);
    // Deduplicated (999 appears once) and Chicken Breast wins #1
    expect(out.results.map(r => r.foodId)).toEqual(['1641', '999']);
    expect(out.results[0].name).toBe('Chicken Breast');
  });

  it('falls back cleanly to brand-stripped generic query without fabricating remote brand names', async () => {
    const { client, searchCalls } = makeMockClient({
      'yayla chia seeds': [
        {
          foodId: '777',
          name: 'Yayla Corbasi',
          brandName: 'Real Appeal',
          foodType: 'Brand',
          description: 'Per 1 cup - Calories: 180kcal',
        },
      ],
      'Yayla Chia Tohumu': [
        {
          foodId: '888',
          name: 'Chia Pudding',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 140kcal',
        },
      ],
      'chia seeds': [
        {
          foodId: '90178387',
          name: 'Chia Seeds',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 490kcal',
        },
      ],
    });

    const negCache = createNegativeSearchCache({ persist: false });
    const out = await searchFoodsAugmented('Yayla Chia Tohumu', client, {
      maxResults: 5,
      negativeCache: negCache,
    });

    expect(out.usedBrandStrippedFallback).toBe(true);
    expect(searchCalls.map(c => c.query)).toEqual([
      'yayla chia seeds',
      'Yayla Chia Tohumu',
      'chia seeds',
    ]);
    // Generic Chia Seeds wins #1, and its brandName is NOT fabricated as "Yayla"
    expect(out.results[0].foodId).toBe('90178387');
    expect(out.results[0].name).toBe('Chia Seeds');
    expect(out.results[0].brandName).toBeUndefined();
    expect(out.results[0].foodType).toBe('Generic');
    expect(out.noBrandMatchHint).toBe(CUSTOM_FOOD_UI_COPY.noBrandResultHint);
  });

  it('ranks genuine brand + food match above generic when FatSecret actually carries the brand', () => {
    const normalized = normalizeSearchQuery('Popeyes Tenders');
    const hits: FoodSearchResult[] = [
      {
        foodId: '1',
        name: 'Chicken Tenders',
        foodType: 'Generic',
        description: 'Per 100g - Calories: 250kcal',
      },
      {
        foodId: '2',
        name: 'Mild Chicken Tenders',
        brandName: 'Popeyes',
        foodType: 'Brand',
        description: 'Per 3 pieces - Calories: 340kcal',
      },
    ];
    const ranked = rankFoodSearchResults(hits, normalized);
    expect(ranked[0].hit.foodId).toBe('2');
    expect(ranked[0].brandMatched).toBe(true);
  });
});

describe('Local custom-food layer bound honestly to FatSecret generic foods', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await clearCustomFoods();
  });

  it('persists, updates, deletes, and validates custom branded foods with Turkish copy', async () => {
    await expect(
      saveCustomFood({
        displayName: '   ',
        brandName: 'Yayla',
        boundFoodId: '90178387',
        boundFoodName: 'Chia Seeds',
      })
    ).rejects.toThrow(CUSTOM_FOOD_UI_COPY.validationEmptyName);

    await expect(
      saveCustomFood({
        displayName: 'Yayla Chia Tohumu',
        brandName: '',
        boundFoodId: '90178387',
        boundFoodName: 'Chia Seeds',
      })
    ).rejects.toThrow(CUSTOM_FOOD_UI_COPY.validationEmptyBrand);

    await expect(
      saveCustomFood({
        displayName: 'Yayla Chia Tohumu',
        brandName: 'Yayla',
        boundFoodId: '',
        boundFoodName: 'Chia Seeds',
      })
    ).rejects.toThrow(CUSTOM_FOOD_UI_COPY.validationMissingBoundFood);

    const saved = await saveCustomFood({
      displayName: 'Yayla Chia Tohumu',
      brandName: 'Yayla',
      aliases: ['yayla çiya tohumu'],
      boundFoodId: '90178387',
      boundFoodName: 'Chia Seeds',
      boundServingDescription: '100 g',
      boundCalories: 490,
    });

    // Verify cold-start persistence via AsyncStorage
    resetCustomFoodsMemoryCache();
    const reloaded = await loadCustomFoods();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]).toMatchObject({
      id: saved.id,
      displayName: 'Yayla Chia Tohumu',
      brandName: 'Yayla',
      boundFoodId: '90178387',
      boundFoodName: 'Chia Seeds',
    });

    const updated = await updateCustomFood(saved.id, {
      displayName: 'Yayla Organik Chia Tohumu',
    });
    expect(updated?.displayName).toBe('Yayla Organik Chia Tohumu');

    const deleted = await deleteCustomFood(saved.id);
    expect(deleted).toBe(true);
    expect(await loadCustomFoods()).toHaveLength(0);
  });

  it('pins user-defined custom branded food to #1 and discloses the bound generic macro source', async () => {
    const genericCandidate: ResolvedFoodCandidate = {
      foodId: '90178387',
      name: 'Chia Seeds',
      foodType: 'Generic',
      serving: {
        servingId: 's_100g',
        description: '100 g',
        measurementDescription: 'g',
        metricAmount: 100,
        metricUnit: 'g',
        numberOfUnits: 100,
        calories: 490,
        protein: 15.6,
        carbs: 43.8,
        fat: 30.8,
        isGramBased: true,
        supportsGrams: true,
      },
      servings: [
        {
          servingId: 's_100g',
          description: '100 g',
          measurementDescription: 'g',
          metricAmount: 100,
          metricUnit: 'g',
          numberOfUnits: 100,
          calories: 490,
          protein: 15.6,
          carbs: 43.8,
          fat: 30.8,
          isGramBased: true,
          supportsGrams: true,
        },
      ],
      kcalPer100g: 490,
      proteinPer100g: 15.6,
      carbsPer100g: 43.8,
      fatPer100g: 30.8,
      qualifier: { kind: 'generic', label: 'Genel' },
      supportsGrams: true,
      isMlBased: false,
    };

    await bindCustomFoodToCandidate({
      displayName: 'Yayla Chia Tohumu',
      brandName: 'Yayla',
      aliases: ['yayla çiya tohumu'],
      candidate: genericCandidate,
    });

    const matches = await findMatchingCustomFoods('yayla çiya tohumu');
    expect(matches).toHaveLength(1);
    expect(matches[0].record.boundFoodId).toBe('90178387');

    const { client } = makeMockClient({
      'yayla chia seeds': [
        {
          foodId: '90178387',
          name: 'Chia Seeds',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 490kcal',
        },
        {
          foodId: '37016',
          name: 'Dried Chia Seeds',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 490kcal',
        },
      ],
      'Yayla Chia Tohumu': [],
    });

    const negCache = createNegativeSearchCache({ persist: false });
    const out = await searchFoodsAugmented('Yayla Chia Tohumu', client, {
      maxResults: 5,
      negativeCache: negCache,
    });

    expect(out.customMatchesCount).toBe(1);
    expect(out.results[0]).toMatchObject({
      foodId: '90178387',
      name: 'Yayla Chia Tohumu',
      brandName: 'Yayla',
      foodType: CUSTOM_FOOD_TYPE,
    });
    expect(out.results[0].description).toContain('Özel Kayıt');
    expect(out.results[0].description).toContain('Chia Seeds');
    // Bound generic foodId deduplicated, other remote generic results untouched
    expect(out.results.filter(r => r.foodId === '90178387')).toHaveLength(1);
    expect(out.results[1]).toMatchObject({
      foodId: '37016',
      name: 'Dried Chia Seeds',
      foodType: 'Generic',
    });
    expect(out.results[1].brandName).toBeUndefined();
    expect(out.noBrandMatchHint).toBeUndefined();
  });
});

describe('Search-layer negative caching for 0-result queries and brands', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    await clearCustomFoods();
  });

  it('caches 0-result standalone Turkish brands and skips doomed remote queries on subsequent searches', async () => {
    const { client, searchCalls } = makeMockClient({
      Pınar: [],
      'greek yogurt': [
        {
          foodId: '501',
          name: 'Greek Yogurt',
          foodType: 'Generic',
          description: 'Per 100g - Calories: 59kcal',
        },
      ],
    });

    const negCache = createNegativeSearchCache({ persist: false });

    // 1st search for "Pınar" hits FatSecret once -> 0 results -> cached as 0-result query & brand
    const first = await searchFoodsAugmented('Pınar', client, {
      negativeCache: negCache,
    });
    expect(first.results).toEqual([]);
    expect(searchCalls).toHaveLength(1);
    expect(negCache.hasZeroResultBrand('pinar')).toBe(true);

    // 2nd keystroke / case variant "pınar" makes ZERO remote calls
    const second = await searchFoodsAugmented('pınar', client, {
      negativeCache: negCache,
    });
    expect(second.results).toEqual([]);
    expect(searchCalls).toHaveLength(1);
    expect(second.skippedFromNegativeCache).toEqual(['pınar']);

    // Searching "Pınar Süzme Yoğurt" skips both doomed branded queries and jumps straight to "greek yogurt"
    const third = await searchFoodsAugmented('Pınar Süzme Yoğurt', client, {
      negativeCache: negCache,
    });
    expect(third.skippedFromNegativeCache).toEqual([
      'pinar greek yogurt',
      'Pınar Süzme Yoğurt',
    ]);
    expect(third.queriesSent).toEqual(['greek yogurt']);
    expect(third.results[0].name).toBe('Greek Yogurt');
    expect(searchCalls).toHaveLength(2);
  });

  it('never negatively caches transient network errors and respects TTL expiry + persistence', async () => {
    let now = 1_000_000;
    const negCache = createNegativeSearchCache({
      ttlMs: 10_000,
      persist: true,
      now: () => now,
    });

    // Network error must NOT be negatively cached
    const failing = makeMockClient({
      Sütaş: new Error('Network timeout'),
    });
    await expect(
      searchFoodsAugmented('Sütaş', failing.client, { negativeCache: negCache })
    ).rejects.toThrow('Network timeout');
    expect(negCache.hasZeroResultQuery('sutas')).toBe(false);
    expect(negCache.hasZeroResultBrand('sutas')).toBe(false);

    // Genuine 0-result response IS persisted
    const empty = makeMockClient({ Sütaş: [] });
    await searchFoodsAugmented('Sütaş', empty.client, { negativeCache: negCache });
    expect(negCache.hasZeroResultBrand('sutas')).toBe(true);

    // Cold-start cache hydrates persisted entry from AsyncStorage
    const rehydrated = createNegativeSearchCache({
      ttlMs: 10_000,
      persist: true,
      now: () => now,
    });
    await rehydrated.hydrate();
    expect(rehydrated.hasZeroResultBrand('sutas')).toBe(true);

    // After TTL expiry, entry is evicted
    now += 15_000;
    expect(rehydrated.hasZeroResultBrand('sutas')).toBe(false);
  });
});
