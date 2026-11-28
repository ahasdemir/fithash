/**
 * Multi-item Turkish free-text meal parser.
 *
 * Splits user input like:
 *   "150 g tavuk göğsü, 50 g makarna, 15 g sriracha"
 * into structured clauses with weight/count, unit, Turkish brand detection,
 * and explicit cooked/raw/dry state tokens.
 */

import { foldTurkishDiacritics, normalizeTurkish } from './client';
export { foldTurkishDiacritics } from './client';
import { ExplicitCookingState, ParsedFoodClause } from './types';

export const MAX_MEAL_CLAUSES = 12;

const WEIGHT_UNITS = new Map<string, { factor: number; isLiquid: boolean }>([
  ['g', { factor: 1, isLiquid: false }],
  ['gr', { factor: 1, isLiquid: false }],
  ['gram', { factor: 1, isLiquid: false }],
  ['grams', { factor: 1, isLiquid: false }],
  ['kg', { factor: 1000, isLiquid: false }],
  ['ml', { factor: 1, isLiquid: true }],
  ['l', { factor: 1000, isLiquid: true }],
  ['lt', { factor: 1000, isLiquid: true }],
  ['oz', { factor: 28.349523125, isLiquid: false }],
]);

const COUNT_UNITS = new Set<string>([
  'serving',
  'servings',
  'porsiyon',
  'porsiyons',
  'adet',
  'adets',
  'tane',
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
  'sise',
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
  'avuc',
  'handful',
  'kaşık',
  'kasik',
  'tbsp',
  'tsp',
  'ölçek',
  'olcek',
  'scoop',
  'scoops',
  'bar',
  'bars',
  'small',
  'medium',
  'large',
  'extra large',
  'küçük',
  'kucuk',
  'orta',
  'büyük',
  'buyuk',
]);

const MULTI_WORD_UNITS: readonly string[] = [
  'extra large',
  'su bardağı',
  'su bardagi',
  'çay bardağı',
  'cay bardagi',
  'yemek kaşığı',
  'yemek kasigi',
  'tatlı kaşığı',
  'tatli kasigi',
  'çay kaşığı',
  'cay kasigi',
];

/** Known food/restaurant brands common in Turkish diaries. */
export const KNOWN_BRANDS: readonly string[] = [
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
  'senpilic',
  'beypiliç',
  'beypilic',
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
  'bomonti',
  'lays',
  'doritos',
  'ruffles',
  'pringles',
  'tadım',
  'tadim',
  'peyman',
  'çerezya',
  'cerezya',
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
  'kent',
  'knorr',
  'heinz',
  'tat',
  'tukaş',
  'tukas',
  'dardanel',
  'superfresh',
  'feast',
  'namet',
  'polonez',
  'maret',
  'ekici',
  'muratbey',
  'yörsan',
  'yorsan',
  'subway',
  'tavuk dünyası',
  'köfteci yusuf',
  'kahve dünyası',
  'dürümle',
  'durumle',
  'sushico',
  'migros',
  'carrefour',
  'a101',
  'ikea',
  'altınbaşak',
  'altinbasak',
  'harras',
  'seres foods',
  'seres',
  'dr. pan',
  'dr pan',
  'bol bol',
  'nudo',
  'fit grains',
  'doğanay',
  'doganay',
  'züber',
  'zuber',
  'fellas',
  'lifalif',
  'quaker',
  'kellogg',
  'optimum',
  'hardline',
  'myprotein',
  'protein ocean',
  'proteinocean',
  'tazelen',
];

const COOKED_STATE_TOKENS = [
  'pismis',
  'haslanmis',
  'izgara',
  'firin',
  'firinda',
  'tava',
  'tavada',
  'kizarmis',
  'sote',
  'buharda',
  'kavrulmus',
  'cooked',
  'grilled',
  'boiled',
  'baked',
  'roasted',
  'fried',
  'steamed',
];

const RAW_STATE_TOKENS = ['cig', 'raw'];
const DRY_STATE_TOKENS = ['kuru', 'dry', 'uncooked'];

const MEAT_ETI_EXCEPTION_RE =
  /\b(tavuk|pilic|hindi|dana|kuzu|koyun|balik|gogus|but|bonfile|antrikot|kusbasi|kiyma|kirmizi|beyaz)\s+eti\b/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parses a numeric expression supporting integers, `.` or `,` decimals,
 * simple fractions (`1/2`), and mixed fractions (`1 1/2`).
 */
export function parseNumberExpr(expr: string): number | null {
  const cleaned = expr.trim().replace(/,/g, '.');
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(cleaned);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den !== 0 ? whole + num / den : null;
  }
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(cleaned);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    return den !== 0 ? num / den : null;
  }
  const val = Number(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Detects whether a food description mentions a known brand.
 */
export function classifyBrand(
  foodName: string,
  rawClause = ''
): { category: 'branded' | 'generic'; matchedBrand: string | null } {
  const foldedFood = foldTurkishDiacritics(foodName);
  const foldedRaw = foldTurkishDiacritics(rawClause || foodName);

  for (const brand of KNOWN_BRANDS) {
    const foldedBrand = foldTurkishDiacritics(brand);
    // "Yayla çorbası" is a traditional Turkish yogurt soup dish, not brand "Yayla".
    if (
      foldedBrand === 'yayla' &&
      (/\byayla\s+corba/i.test(foldedFood) || /\byayla\s+corba/i.test(foldedRaw))
    ) {
      continue;
    }
    // "... eti" after meat/cut words (e.g. "Tavuk Göğüs Eti") means meat, not snack brand "Eti".
    if (
      foldedBrand === 'eti' &&
      (MEAT_ETI_EXCEPTION_RE.test(foldedFood) || MEAT_ETI_EXCEPTION_RE.test(foldedRaw))
    ) {
      continue;
    }
    const escaped = escapeRegExp(foldedBrand);
    const re = new RegExp(`(^|[\\s\\-,(/])${escaped}(?=$|[\\s\\-,)/'’])`, 'i');
    if (re.test(foldedFood) || re.test(foldedRaw)) {
      return { category: 'branded', matchedBrand: brand };
    }
  }
  return { category: 'generic', matchedBrand: null };
}

/**
 * Extracts explicit cooked/raw/dry preparation tokens written by the user.
 */
export function detectExplicitCookingState(text: string): ExplicitCookingState {
  const folded = foldTurkishDiacritics(text);
  const hasToken = (tokens: readonly string[]) =>
    tokens.some(token => {
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(token)}(?=$|[^a-z0-9])`, 'i');
      return re.test(folded);
    });

  if (hasToken(RAW_STATE_TOKENS)) return 'raw';
  if (hasToken(DRY_STATE_TOKENS)) {
    // Do not treat "kuru fasulye" or "kuru üzüm" as a dry-weight modifier.
    if (!/\bkuru\s+(fasulye|uzum|incir|kayisi|erik|yemis)\b/.test(folded)) {
      return 'dry';
    }
  }
  if (hasToken(COOKED_STATE_TOKENS)) return 'cooked';
  return null;
}

/**
 * Splits a multi-item Turkish meal string on `,`, `;`, newlines, `+`, or standalone ` ve `,
 * while preserving Turkish decimal commas (e.g. `"1,5 dilim ekmek, 150 g tavuk"`).
 */
export function splitMealInput(input: string): string[] {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) return [];

  // Temporarily protect decimal commas between digits (e.g. "1,5" -> "1\uE0025").
  const protectedDecimals = trimmed.replace(/(\d),(\d)/g, '$1\uE002$2');

  const rawParts = protectedDecimals.split(/(?:[,;\r\n+]+|\s+ve\s+)/i);

  const clauses: string[] = [];
  for (const part of rawParts) {
    const restored = part.replace(/\uE002/g, ',').replace(/\s+/g, ' ').trim();
    if (restored.length > 0) {
      clauses.push(restored);
      if (clauses.length >= MAX_MEAL_CLAUSES) {
        break;
      }
    }
  }

  return clauses;
}

function matchMultiWordUnit(rest: string): { unit: string; consumedLength: number } | null {
  const foldedRest = foldTurkishDiacritics(rest);
  for (const candidate of MULTI_WORD_UNITS) {
    const foldedCand = foldTurkishDiacritics(candidate);
    const re = new RegExp(
      `^${escapeRegExp(foldedCand)}(?=$|[\\s.,;:()/-])`,
      'i'
    );
    if (re.test(foldedRest)) {
      // Find equivalent character length on original string (preserving whitespace).
      const origRe = new RegExp(
        `^\\S+(?:\\s+\\S+){${candidate.split(' ').length - 1}}\\s*`,
        'i'
      );
      const origMatch = origRe.exec(rest);
      if (origMatch) {
        return {
          unit: normalizeTurkish(candidate),
          consumedLength: origMatch[0].length,
        };
      }
    }
  }
  return null;
}

/**
 * Parses a single Turkish food clause into structured quantity, unit, brand, and state.
 *
 * Examples:
 * - "150 g tavuk göğsü" -> { grams: 150, foodName: "tavuk göğsü", unit: "g" }
 * - "50 g makarna" -> { grams: 50, foodName: "makarna", unit: "g" }
 * - "15 g sriracHA" -> { grams: 15, foodName: "sriracHA", unit: "g" }
 * - "200 ml Sütaş Ayran" -> { grams: 200, isLiquid: true, matchedBrand: "sütaş" }
 * - "1 1/2 porsiyon (200 g) pilav" -> { count: 1.5, grams: 300, gramsPerUnit: 200 }
 * - "tavuk göğsü 180 g" -> { grams: 180, foodName: "tavuk göğsü" }
 */
export function parseFoodClause(clause: string): ParsedFoodClause {
  const original = String(clause ?? '').replace(/\s+/g, ' ').trim();
  if (!original) {
    return {
      raw: original,
      foodName: '',
      normalizedClause: '',
      grams: null,
      count: null,
      unit: null,
      gramsPerUnit: null,
      isLiquid: false,
      category: 'generic',
      matchedBrand: null,
      explicitState: null,
    };
  }

  let rest = original;
  let grams: number | null = null;
  let count: number | null = null;
  let unit: string | null = null;
  let gramsPerUnit: number | null = null;
  let isLiquid = false;

  // Leading quantity: mixed fraction ("1 1/2"), simple fraction ("1/2"), or number ("150", "1,5", "0.7")
  const qtyPattern = /^(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*/;
  const qtyMatch = qtyPattern.exec(rest);

  if (qtyMatch) {
    const qtyValue = parseNumberExpr(qtyMatch[1]);
    rest = rest.slice(qtyMatch[0].length);

    const multiMatch = matchMultiWordUnit(rest);
    if (multiMatch) {
      unit = multiMatch.unit;
      count = qtyValue;
      if (/bardag|bardağ/i.test(multiMatch.unit)) isLiquid = true;
      rest = rest.slice(multiMatch.consumedLength);
    } else {
      // Unicode-safe single-token unit extraction (does not rely on ASCII \b after Turkish letters)
      const tokenMatch = /^([a-zA-ZçğıöşüÇĞİÖŞÜ]+)\.?((?=$|[\s.,;:()/-])\s*)/.exec(rest);
      if (tokenMatch) {
        const rawUnit = normalizeTurkish(tokenMatch[1]);
        const weightInfo = WEIGHT_UNITS.get(rawUnit);
        if (weightInfo) {
          unit = rawUnit;
          grams = qtyValue !== null ? qtyValue * weightInfo.factor : null;
          isLiquid = weightInfo.isLiquid;
          rest = rest.slice(tokenMatch[0].length);
        } else if (COUNT_UNITS.has(rawUnit)) {
          unit =
            rawUnit.endsWith('s') && COUNT_UNITS.has(rawUnit.slice(0, -1))
              ? rawUnit.slice(0, -1)
              : rawUnit;
          count = qtyValue;
          rest = rest.slice(tokenMatch[0].length);
        } else {
          // Number directly before food name (e.g. "2 yumurta")
          count = qtyValue;
          unit = 'adet';
        }
      } else {
        count = qtyValue;
        unit = 'adet';
      }
    }

    // Leading parenthetical weight/volume right after the unit: e.g. "(200 g)", "(36 g)", "(200 ml)"
    const leadParen = /^\(\s*(\d+(?:[.,]\d+)?)\s*(g|gr|gram|grams|kg|ml|l|lt|oz)\s*\)\s*/i.exec(
      rest
    );
    if (leadParen) {
      const pVal = parseNumberExpr(leadParen[1]);
      const pUnit = normalizeTurkish(leadParen[2]);
      const wInfo = WEIGHT_UNITS.get(pUnit);
      if (pVal !== null && wInfo) {
        gramsPerUnit = pVal * wInfo.factor;
        grams = count !== null ? count * gramsPerUnit : gramsPerUnit;
        isLiquid = wInfo.isLiquid;
      }
      rest = rest.slice(leadParen[0].length);
    }
  }

  // Trailing parenthetical weight/volume: e.g. "Eti Form Bisküvi (45 g)"
  const trailParen = /\s*\(\s*(\d+(?:[.,]\d+)?)\s*(g|gr|gram|grams|kg|ml|l|lt|oz)\s*\)\s*$/i.exec(
    rest
  );
  if (trailParen) {
    const pVal = parseNumberExpr(trailParen[1]);
    const pUnit = normalizeTurkish(trailParen[2]);
    const wInfo = WEIGHT_UNITS.get(pUnit);
    if (pVal !== null && wInfo && grams === null) {
      grams = pVal * wInfo.factor;
      gramsPerUnit = count !== null && count > 0 ? grams / count : grams;
      isLiquid = wInfo.isLiquid;
    }
    rest = rest.slice(0, rest.length - trailParen[0].length);
  }

  // Trailing bare weight/volume without parentheses: e.g. "tavuk göğsü 150 g" or "makarna 50g"
  if (grams === null && count === null) {
    const trailBare = /\s+(\d+(?:[.,]\d+)?)\s*(g|gr|gram|grams|kg|ml|l|lt|oz)\s*$/i.exec(rest);
    if (trailBare) {
      const pVal = parseNumberExpr(trailBare[1]);
      const pUnit = normalizeTurkish(trailBare[2]);
      const wInfo = WEIGHT_UNITS.get(pUnit);
      if (pVal !== null && wInfo) {
        unit = pUnit;
        grams = pVal * wInfo.factor;
        isLiquid = wInfo.isLiquid;
        rest = rest.slice(0, rest.length - trailBare[0].length);
      }
    }
  }

  const foodName = rest.replace(/\s+/g, ' ').trim();
  const normalizedClause = foldTurkishDiacritics(foodName || original);
  const { category, matchedBrand } = classifyBrand(foodName, original);
  const explicitState = detectExplicitCookingState(original);

  return {
    raw: original,
    foodName,
    normalizedClause,
    grams: grams !== null ? Math.round(grams * 100) / 100 : null,
    count,
    unit,
    gramsPerUnit: gramsPerUnit !== null ? Math.round(gramsPerUnit * 100) / 100 : null,
    isLiquid,
    category,
    matchedBrand,
    explicitState,
  };
}

/**
 * Parses a full free-text meal submission into structured clauses.
 */
export function parseMealInput(text: string): ParsedFoodClause[] {
  return splitMealInput(text)
    .map(parseFoodClause)
    .filter(item => item.foodName.length > 0 || item.raw.length > 0);
}
