/**
 * Turkish & FatSecret meal description parser.
 * Extracts { foodName, grams, count, unit, gramsPerUnit, category }.
 */

const WEIGHT_UNITS = new Map([
  ['g', 1],
  ['gr', 1],
  ['gram', 1],
  ['grams', 1],
  ['kg', 1000],
  ['ml', 1],
  ['l', 1000],
  ['lt', 1000],
  ['oz', 28.3495],
]);

const COUNT_UNITS = new Set([
  'serving',
  'servings',
  'porsiyon',
  'porsiyons',
  'adet',
  'adets',
  'dilim',
  'dilims',
  'slice',
  'slices',
  'piece',
  'pieces',
  'paket',
  'pakets',
  'pack',
  'packs',
  'kutu',
  'can',
  'cans',
  'şişe',
  'bottle',
  'bottles',
  'bardak',
  'cup',
  'cups',
  'kase',
  'bowl',
  'bowls',
  'tabak',
  'plate',
  'avuç',
  'handful',
  'kaşık',
  'tbsp',
  'tsp',
  'bar',
  'bars',
  'small',
  'medium',
  'large',
  'extra large',
  'küçük',
  'orta',
  'büyük',
]);

// Known food/restaurant brands common in Turkish diaries.
export const KNOWN_BRANDS = [
  'aly',
  'popeyes',
  'reis',
  'ülker',
  'ulker',
  'eti',
  'pınar',
  'pinar',
  'sütaş',
  'sutas',
  'torku',
  'içim',
  'icim',
  'dimes',
  'sek',
  'banvit',
  'şenpiliç',
  'beypiliç',
  'barilla',
  'filiz',
  'pastavilla',
  'kfc',
  'mcdonald',
  'burger king',
  'starbucks',
  'dominos',
  'nestle',
  'nescafe',
  'nutella',
  'coca-cola',
  'coca cola',
  'pepsi',
  'efes',
  'tuborg',
  'lays',
  'doritos',
  'ruffles',
  'pringles',
  'tadım',
  'tadim',
  'peyman',
  'yayla',
  'duru',
  'uno',
  'wasa',
  'danone',
  'activia',
  'alpro',
  'milka',
  'lindt',
  'haribo',
  'knorr',
  'heinz',
  'tat',
  'tukaş',
  'dardanel',
  'superfresh',
  'feast',
  'namet',
  'polonez',
  'maret',
  'ekici',
  'muratbey',
  'yörsan',
  'subway',
  'tavuk dünyası',
  'köfteci yusuf',
  'kahve dünyası',
  'migros',
  'züber',
  'fellas',
  'lifalif',
  'quaker',
  'kellogg',
  'optimum',
  'hardline',
  'myprotein',
  'protein ocean',
];

/**
 * Parse a number string supporting integers, decimals ('.' or ','), fractions ('1/2'),
 * and mixed numbers ('1 1/2').
 */
export function parseNumberExpr(expr) {
  const cleaned = expr.trim().replace(/,/g, '.');
  const mixed = cleaned.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den !== 0 ? whole + num / den : null;
  }
  const frac = cleaned.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    return den !== 0 ? num / den : null;
  }
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

/**
 * Turkish-safe lowercase.
 */
export function trLower(str) {
  return String(str).toLocaleLowerCase('tr-TR');
}

/**
 * Classify a meal description as 'branded' or 'generic' (generic/home dish).
 */
export function classifyCategory(foodName, rawDescription = '') {
  const lower = trLower(foodName);
  const fullLower = trLower(rawDescription || foodName);

  for (const brand of KNOWN_BRANDS) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[\\s\\-,(/])${escaped}($|[\\s\\-,)/'’])`, 'u');
    if (re.test(lower) || re.test(fullLower)) {
      return { category: 'branded', matchedBrand: brand };
    }
  }
  return { category: 'generic', matchedBrand: null };
}

/**
 * Parse a meal description into structured quantity + food name.
 *
 * Supported examples:
 * - "180 g Tavuk Göğsü"
 * - "0.7 serving Aly Tortilla Meksika Usulü"
 * - "1 1/2 porsiyons (200 g) Moğol İşi Tavuk"
 * - "2 medium Yumurta"
 * - "1 paket (36 g) Ülker Çikolatalı Gofret"
 * - "1 serving Eti Form Kepekli Bisküvi (45 g)"
 * - "200 ml Sütaş Ayran"
 */
export function parseDescription(description) {
  const original = String(description || '').trim();
  if (!original) {
    return {
      raw: original,
      foodName: '',
      grams: null,
      count: null,
      unit: null,
      gramsPerUnit: null,
      category: 'generic',
      matchedBrand: null,
    };
  }

  let rest = original;
  let grams = null;
  let count = null;
  let unit = null;
  let gramsPerUnit = null;

  // Quantity regex: mixed fraction ("1 1/2"), simple fraction ("1/2"), or decimal ("0.7", "1,5", "180")
  const qtyPattern = /^(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*/;
  const qtyMatch = rest.match(qtyPattern);

  if (qtyMatch) {
    const qtyValue = parseNumberExpr(qtyMatch[1]);
    rest = rest.slice(qtyMatch[0].length);

    // Check for multi-word Turkish/English units first (e.g., "su bardağı", "yemek kaşığı", "extra large")
    const multiUnitMatch = rest.match(
      /^(extra\s+large|su\s+bardağı|çay\s+bardağı|yemek\s+kaşığı|tatlı\s+kaşığı|çay\s+kaşığı)\b\s*/i,
    );

    if (multiUnitMatch) {
      unit = trLower(multiUnitMatch[1]).replace(/\s+/g, ' ');
      count = qtyValue;
      rest = rest.slice(multiUnitMatch[0].length);
    } else {
      // Single-token unit
      const tokenMatch = rest.match(/^([a-zA-ZçğıöşüÇĞİÖŞÜ]+)\b\.?\s*/);
      if (tokenMatch) {
        const rawUnit = trLower(tokenMatch[1]);
        if (WEIGHT_UNITS.has(rawUnit)) {
          unit = rawUnit;
          grams = qtyValue != null ? qtyValue * WEIGHT_UNITS.get(rawUnit) : null;
          rest = rest.slice(tokenMatch[0].length);
        } else if (COUNT_UNITS.has(rawUnit)) {
          // Normalize English-pluralized units like "porsiyons", "servings", "dilims"
          unit = rawUnit.endsWith('s') && COUNT_UNITS.has(rawUnit.slice(0, -1))
            ? rawUnit.slice(0, -1)
            : rawUnit;
          count = qtyValue;
          rest = rest.slice(tokenMatch[0].length);
        } else {
          // Number directly before food name (e.g., "2 Yumurta")
          count = qtyValue;
          unit = 'count';
        }
      } else {
        count = qtyValue;
        unit = 'count';
      }
    }

    // Check for leading parenthetical weight/volume right after the unit: e.g. "(200 g)", "(36 g)", "(200 ml)"
    const leadParen = rest.match(/^\(\s*(\d+(?:[.,]\d+)?)\s*(g|gr|gram|kg|ml|l|lt|oz)\s*\)\s*/i);
    if (leadParen) {
      const pVal = parseNumberExpr(leadParen[1]);
      const pUnit = trLower(leadParen[2]);
      const factor = WEIGHT_UNITS.get(pUnit) ?? 1;
      if (pVal != null) {
        gramsPerUnit = pVal * factor;
        grams = count != null ? count * gramsPerUnit : gramsPerUnit;
      }
      rest = rest.slice(leadParen[0].length);
    }
  }

  // Also check for trailing parenthetical weight/volume: e.g. "Eti Form Kepekli Bisküvi (45 g)"
  const trailParen = rest.match(/\s*\(\s*(\d+(?:[.,]\d+)?)\s*(g|gr|gram|kg|ml|l|lt|oz)\s*\)\s*$/i);
  if (trailParen) {
    const pVal = parseNumberExpr(trailParen[1]);
    const pUnit = trLower(trailParen[2]);
    const factor = WEIGHT_UNITS.get(pUnit) ?? 1;
    if (pVal != null && grams == null) {
      gramsPerUnit = pVal * factor;
      grams = count != null ? count * gramsPerUnit : gramsPerUnit;
    }
    rest = rest.slice(0, rest.length - trailParen[0].length);
  }

  const foodName = rest.replace(/\s+/g, ' ').trim();
  const { category, matchedBrand } = classifyCategory(foodName, original);

  return {
    raw: original,
    foodName,
    grams: grams != null ? Math.round(grams * 100) / 100 : null,
    count,
    unit,
    gramsPerUnit: gramsPerUnit != null ? Math.round(gramsPerUnit * 100) / 100 : null,
    category,
    matchedBrand,
  };
}
