import { describe, it, expect } from 'vitest';
import {
  foldTurkishDiacritics,
  parseFoodClause,
  parseMealInput,
  splitMealInput,
  unitDisplayLabel,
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

  // --- Hardened Turkish Parser Coverage ---

  it('parses Turkish fractions and halves ("yarim", "ceyrek", "1.5 dilim", "2,5 kasik") with exact parse trees', () => {
    expect(parseFoodClause('yarim kase yogurt')).toEqual({
      raw: 'yarim kase yogurt',
      foodName: 'yogurt',
      normalizedClause: 'yogurt',
      grams: null,
      count: 0.5,
      unit: 'kase',
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
    });

    expect(parseFoodClause('ceyrek ekmek')).toEqual({
      raw: 'ceyrek ekmek',
      foodName: 'ekmek',
      normalizedClause: 'ekmek',
      grams: null,
      count: 0.25,
      unit: 'adet',
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
    });

    expect(parseFoodClause('1.5 dilim ekmek')).toMatchObject({
      grams: null,
      count: 1.5,
      unit: 'dilim',
      foodName: 'ekmek',
      normalizedClause: 'ekmek',
    });

    expect(parseFoodClause('2,5 kasik labne')).toMatchObject({
      grams: null,
      count: 2.5,
      foodName: 'labne',
      normalizedClause: 'labne',
    });
    // unit stays folded for matching; unitDisplayLabel gives the Turkish form for the UI
    expect(parseFoodClause('2,5 kasik labne').unit).toBe('kasik');
    expect(unitDisplayLabel(parseFoodClause('2,5 kasik labne').unit)).toBe('yemek kaşığı');

    expect(parseFoodClause('üç çeyrek bardak ayran')).toMatchObject({
      grams: null,
      count: 0.75,
      unit: 'bardak',
      isLiquid: true,
      foodName: 'ayran',
      normalizedClause: 'ayran',
    });

    // Protect "yarım yağlı süt" (semi-skimmed milk) from turning "yarım" into 0.5!
    expect(parseFoodClause('200 ml yarım yağlı süt')).toMatchObject({
      grams: 200,
      count: null,
      unit: 'ml',
      isLiquid: true,
      foodName: 'yarım yağlı süt',
    });
    expect(parseFoodClause('yarım yağlı süt')).toMatchObject({
      grams: null,
      count: null,
      foodName: 'yarım yağlı süt',
    });
  });

  it('handles Turkish decimal comma and dot interchangeably and rejects nonsense like "1,2,3"', () => {
    const withDot = parseFoodClause('1.5 dilim ekmek');
    const withComma = parseFoodClause('1,5 dilim ekmek');
    expect(withDot.count).toBe(1.5);
    expect(withComma.count).toBe(1.5);
    expect(withDot.unit).toBe(withComma.unit);

    expect(parseFoodClause('0.25 kg tavuk gogsu').grams).toBe(250);
    expect(parseFoodClause('0,25 kg tavuk gogsu').grams).toBe(250);

    // Nonsense multi-separator numbers must NOT split and must set invalidQuantity
    const nonsenseMeal = parseMealInput('1,2,3 dilim ekmek');
    expect(nonsenseMeal).toHaveLength(1);
    expect(nonsenseMeal[0]).toMatchObject({
      raw: '1,2,3 dilim ekmek',
      grams: null,
      count: null,
      invalidQuantity: '1,2,3',
    });

    expect(parseFoodClause('1.2.3 g tavuk')).toMatchObject({
      grams: null,
      count: null,
      invalidQuantity: '1.2.3',
    });

    expect(parseFoodClause('1,2.3 g pirinc')).toMatchObject({
      grams: null,
      count: null,
      invalidQuantity: '1,2.3',
    });

    expect(parseFoodClause('tavuk 1,2,3 g')).toMatchObject({
      grams: null,
      count: null,
      invalidQuantity: '1,2,3',
    });

    expect(parseFoodClause('1,2,3')).toMatchObject({
      grams: null,
      count: null,
      invalidQuantity: '1,2,3',
    });
  });

  it('parses ranges ("150-200 g tavuk", "2-3 yumurta") to midpoint while preserving both bounds', () => {
    expect(parseFoodClause('150-200 g tavuk')).toEqual({
      raw: '150-200 g tavuk',
      foodName: 'tavuk',
      normalizedClause: 'tavuk',
      grams: 175,
      count: null,
      unit: 'g',
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
      quantityRange: { min: 150, max: 200, midpoint: 175, kind: 'grams' },
    });

    expect(parseFoodClause('150-200g tavuk gogsu')).toMatchObject({
      grams: 175,
      foodName: 'tavuk gogsu',
      quantityRange: { min: 150, max: 200, midpoint: 175, kind: 'grams' },
    });

    expect(parseFoodClause('tavuk gogsu 150-200g')).toMatchObject({
      grams: 175,
      foodName: 'tavuk gogsu',
      quantityRange: { min: 150, max: 200, midpoint: 175, kind: 'grams' },
    });

    expect(parseFoodClause('2-3 yumurta')).toMatchObject({
      grams: null,
      count: 2.5,
      unit: 'adet',
      foodName: 'yumurta',
      quantityRange: { min: 2, max: 3, midpoint: 2.5, kind: 'count' },
    });

    expect(parseFoodClause('0,5-1 kase yogurt')).toMatchObject({
      grams: null,
      count: 0.75,
      unit: 'kase',
      foodName: 'yogurt',
      quantityRange: { min: 0.5, max: 1, midpoint: 0.75, kind: 'count' },
    });
  });

  it('parses counts without grams ("2 yumurta", "3 dilim ekmek", "1 kase corba") cleanly', () => {
    expect(parseFoodClause('2 yumurta')).toEqual({
      raw: '2 yumurta',
      foodName: 'yumurta',
      normalizedClause: 'yumurta',
      grams: null,
      count: 2,
      unit: 'adet',
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
    });

    expect(parseFoodClause('3 dilim ekmek')).toEqual({
      raw: '3 dilim ekmek',
      foodName: 'ekmek',
      normalizedClause: 'ekmek',
      grams: null,
      count: 3,
      unit: 'dilim',
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
    });

    expect(parseFoodClause('1 kase corba')).toEqual({
      raw: '1 kase corba',
      foodName: 'corba',
      normalizedClause: 'corba',
      grams: null,
      count: 1,
      unit: 'kase',
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
    });

    expect(parseFoodClause('1 bardak aYRAN')).toMatchObject({
      grams: null,
      count: 1,
      unit: 'bardak',
      isLiquid: true,
      foodName: 'aYRAN',
      normalizedClause: 'ayran',
    });
  });

  it('parses Turkish number words ("bir", "iki", "uc") and "bucuk" combinations', () => {
    expect(parseFoodClause('bir kase ev yapimi yogurt')).toMatchObject({
      count: 1,
      unit: 'kase',
      grams: null,
      foodName: 'ev yapimi yogurt',
      normalizedClause: 'ev yapimi yogurt',
    });

    expect(parseFoodClause('iki yumurta')).toMatchObject({
      count: 2,
      unit: 'adet',
      grams: null,
      foodName: 'yumurta',
    });

    expect(parseFoodClause('uc dilim ekmek')).toMatchObject({
      count: 3,
      unit: 'dilim',
      grams: null,
      foodName: 'ekmek',
    });

    expect(parseFoodClause('bir bucuk kase yogurt')).toMatchObject({
      count: 1.5,
      unit: 'kase',
      grams: null,
      foodName: 'yogurt',
    });

    expect(parseFoodClause('iki bucuk dilim ekmek')).toMatchObject({
      count: 2.5,
      unit: 'dilim',
      grams: null,
      foodName: 'ekmek',
    });

    expect(parseFoodClause('1 bucuk bardak ayran')).toMatchObject({
      count: 1.5,
      unit: 'bardak',
      isLiquid: true,
      grams: null,
      foodName: 'ayran',
    });

    expect(parseFoodClause('bucuk ekmek')).toMatchObject({
      count: 0.5,
      unit: 'adet',
      grams: null,
      foodName: 'ekmek',
    });
  });

  it('splits multiple items with NO commas ("200g tavuk 150g pilav 1 kase yogurt") into exact parse trees', () => {
    const clauses = parseMealInput('200g tavuk 150g pilav 1 kase yogurt');
    expect(clauses).toHaveLength(3);
    expect(clauses[0]).toMatchObject({
      raw: '200g tavuk',
      grams: 200,
      unit: 'g',
      foodName: 'tavuk',
    });
    expect(clauses[1]).toMatchObject({
      raw: '150g pilav',
      grams: 150,
      unit: 'g',
      foodName: 'pilav',
    });
    expect(clauses[2]).toMatchObject({
      raw: '1 kase yogurt',
      grams: null,
      count: 1,
      unit: 'kase',
      foodName: 'yogurt',
    });

    const fourItems = parseMealInput('yarim kase yogurt 2 yumurta 1 domates 1 salatalik');
    expect(fourItems).toHaveLength(4);
    expect(fourItems.map(c => ({ foodName: c.foodName, count: c.count, unit: c.unit }))).toEqual([
      { foodName: 'yogurt', count: 0.5, unit: 'kase' },
      { foodName: 'yumurta', count: 2, unit: 'adet' },
      { foodName: 'domates', count: 1, unit: 'adet' },
      { foodName: 'salatalik', count: 1, unit: 'adet' },
    ]);

    const withRangeNoComma = parseMealInput('150-200 g tavuk 100g basmati pirinc 20g chia');
    expect(withRangeNoComma).toHaveLength(3);
    expect(withRangeNoComma[0]).toMatchObject({
      grams: 175,
      foodName: 'tavuk',
      quantityRange: { min: 150, max: 200, midpoint: 175, kind: 'grams' },
    });
    expect(withRangeNoComma[1]).toMatchObject({ grams: 100, foodName: 'basmati pirinc' });
    expect(withRangeNoComma[2]).toMatchObject({ grams: 20, foodName: 'chia' });

    // Must NOT mistakenly split trailing weight off a single item
    expect(splitMealInput('tavuk göğsü 180g')).toEqual(['tavuk göğsü 180g']);
    expect(splitMealInput('2 yemek kaşığı zeytinyağı (20g)')).toEqual([
      '2 yemek kaşığı zeytinyağı (20g)',
    ]);
  });
});
