import { describe, it, expect } from 'vitest';
import {
  foldTurkishDiacritics,
  parseFoodClause,
  parseMealInput,
  splitMealInput,
} from '../src/services/fatsecret/parser';

describe('Turkish meal input splitter & parser', () => {
  it('parses the canonical 3-item meal with exact grams and preserved names', () => {
    const clauses = parseMealInput('150 g tavuk gogsu, 50 g makarna, 15 g sriracHA');
    expect(clauses).toHaveLength(3);

    expect(clauses[0]).toMatchObject({
      grams: 150,
      foodName: 'tavuk gogsu',
      normalizedClause: 'tavuk gogsu',
      isLiquid: false,
      explicitState: null,
    });
    expect(clauses[1]).toMatchObject({
      grams: 50,
      foodName: 'makarna',
      normalizedClause: 'makarna',
    });
    expect(clauses[2]).toMatchObject({
      grams: 15,
      foodName: 'sriracHA',
      normalizedClause: 'sriracha',
    });
  });

  it('preserves Turkish decimal commas while splitting on commas, semicolons, newlines, +, and "ve"', () => {
    const raw = '1,5 dilim ekmek, 150 g tavuk; 200 ml süt + 1 avuç badem\n50 g yulaf ve 1 muz';
    const parts = splitMealInput(raw);
    expect(parts).toEqual([
      '1,5 dilim ekmek',
      '150 g tavuk',
      '200 ml süt',
      '1 avuç badem',
      '50 g yulaf',
      '1 muz',
    ]);

    const parsed = parseMealInput(raw);
    expect(parsed[0]).toMatchObject({ count: 1.5, unit: 'dilim', grams: null, foodName: 'ekmek' });
    expect(parsed[1]).toMatchObject({ grams: 150, foodName: 'tavuk' });
    expect(parsed[2]).toMatchObject({ grams: 200, isLiquid: true, foodName: 'süt' });
    expect(parsed[3]).toMatchObject({ count: 1, unit: 'avuç', grams: null, foodName: 'badem' });
    expect(parsed[4]).toMatchObject({ grams: 50, foodName: 'yulaf' });
    expect(parsed[5]).toMatchObject({ count: 1, foodName: 'muz' });
  });

  it('does not split "ve" inside Turkish words like "meyveli"', () => {
    const parts = splitMealInput('200 g meyveli yoğurt');
    expect(parts).toEqual(['200 g meyveli yoğurt']);
  });

  it('supports leading, trailing, kg/lt, and parenthetical weight formats', () => {
    expect(parseFoodClause('tavuk göğsü 180g')).toMatchObject({
      grams: 180,
      foodName: 'tavuk göğsü',
    });

    expect(parseFoodClause('0,2 kg dana kıyma')).toMatchObject({
      grams: 200,
      foodName: 'dana kıyma',
    });

    expect(parseFoodClause('1,5 lt su')).toMatchObject({
      grams: 1500,
      isLiquid: true,
      foodName: 'su',
    });

    // Trailing parenthetical specifies total weight
    expect(parseFoodClause('2 yemek kaşığı zeytinyağı (20g)')).toMatchObject({
      grams: 20,
      foodName: 'zeytinyağı',
    });

    // Leading parenthetical right after unit specifies per-unit weight
    expect(parseFoodClause('1 1/2 porsiyon (200 g) pilav')).toMatchObject({
      count: 1.5,
      gramsPerUnit: 200,
      grams: 300,
      foodName: 'pilav',
    });
  });

  it('parses Turkish household units and mixed fractions accurately without guessing grams', () => {
    expect(parseFoodClause('1 su bardağı süt')).toMatchObject({
      count: 1,
      unit: 'su bardağı',
      grams: null,
      isLiquid: true,
      foodName: 'süt',
    });

    expect(parseFoodClause('2 yemek kaşığı zeytinyağı')).toMatchObject({
      count: 2,
      unit: 'yemek kaşığı',
      grams: null,
      foodName: 'zeytinyağı',
    });

    expect(parseFoodClause('3 adet haşlanmış yumurta')).toMatchObject({
      count: 3,
      unit: 'adet',
      explicitState: 'cooked',
    });

    expect(parseFoodClause('1 1/2 kase yoğurt')).toMatchObject({
      count: 1.5,
      unit: 'kase',
      grams: null,
      foodName: 'yoğurt',
    });
  });

  it('detects known Turkish brands and explicit cooked/raw/dry states', () => {
    expect(parseFoodClause('200 g Pınar süzme yoğurt')).toMatchObject({
      grams: 200,
      category: 'branded',
      matchedBrand: 'pınar',
    });

    expect(parseFoodClause('150 g haşlanmış tavuk göğsü')).toMatchObject({
      grams: 150,
      explicitState: 'cooked',
    });

    expect(parseFoodClause('150 g çiğ tavuk göğsü')).toMatchObject({
      grams: 150,
      explicitState: 'raw',
    });

    expect(parseFoodClause('60 g kuru makarna')).toMatchObject({
      grams: 60,
      explicitState: 'dry',
    });
  });

  it('recognises real diary retail brands while protecting dish homonyms like Yayla çorbası and Tavuk göğüs eti', () => {
    expect(parseFoodClause('100 g Harras dondurulmuş bezelye')).toMatchObject({
      category: 'branded',
      matchedBrand: 'harras',
    });
    expect(parseFoodClause('40 g Altınbaşak kraker')).toMatchObject({
      category: 'branded',
      matchedBrand: 'altınbaşak',
    });
    expect(parseFoodClause('1 paket Eti çikolatalı gofret')).toMatchObject({
      category: 'branded',
      matchedBrand: 'eti',
    });
    expect(parseFoodClause('250 g Yayla çorbası')).toMatchObject({
      category: 'generic',
      matchedBrand: null,
    });
    expect(parseFoodClause('200 g Tavuk göğüs eti')).toMatchObject({
      category: 'generic',
      matchedBrand: null,
    });
  });

  it('caps multi-item splitting at 12 clauses and folds Turkish diacritics cleanly', () => {
    const many = Array.from({ length: 16 }, (_, i) => `10 g elma${i}`).join(', ');
    expect(splitMealInput(many)).toHaveLength(12);
    expect(foldTurkishDiacritics('Ispanak Öğle Çiğ Süt Şeker')).toBe(
      'ispanak ogle cig sut seker'
    );
  });
});
