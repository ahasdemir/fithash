/**
 * Multi-item Turkish free-text meal parser.
 *
 * Splits user input like:
 *   "150 g tavuk göğsü, 50 g makarna, 15 g sriracha"
 *   "200g tavuk 150g pilav 1 kase yogurt"
 *   "yarım kase yoğurt, 2 yumurta"
 *   "150-200 g tavuk, bir buçuk dilim ekmek"
 * into structured clauses with weight/count, unit, ranges, Turkish brand detection,
 * and explicit cooked/raw/dry state tokens.
 */

import { foldTurkishDiacritics, normalizeTurkish } from './client';
export { foldTurkishDiacritics } from './client';
import {
  ExplicitCookingState,
  ParsedFoodClause,
  ParsedQuantityRange,
} from './types';

export const MAX_MEAL_CLAUSES = 12;

/** Display labels for folded Turkish and English FatSecret unit tokens. */
export const CANONICAL_UNIT_LABELS: Record<string, string> = {
  g: 'g',
  gr: 'g',
  gram: 'g',
  grams: 'g',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  kasik: 'yemek kaşığı',
  'yemek kasigi': 'yemek kaşığı',
  'yemek kasik': 'yemek kaşığı',
  tbsp: 'yemek kaşığı',
  tablespoon: 'yemek kaşığı',
  tablespoons: 'yemek kaşığı',
  'tatli kasigi': 'tatlı kaşığı',
  'tatli kasik': 'tatlı kaşığı',
  'cay kasigi': 'çay kaşığı',
  'cay kasik': 'çay kaşığı',
  tsp: 'çay kaşığı',
  teaspoon: 'çay kaşığı',
  teaspoons: 'çay kaşığı',
  'su bardagi': 'su bardağı',
  'cay bardagi': 'çay bardağı',
  'kahve fincani': 'fincan',
  fincan: 'fincan',
  mug: 'fincan',
  mugs: 'fincan',
  bardak: 'bardak',
  cup: 'bardak',
  cups: 'bardak',
  kase: 'kase',
  bowl: 'kase',
  bowls: 'kase',
  dilim: 'dilim',
  slice: 'dilim',
  slices: 'dilim',
  adet: 'adet',
  tane: 'adet',
  piece: 'adet',
  pieces: 'adet',
  whole: 'adet',
  unit: 'adet',
  units: 'adet',
  small: 'adet',
  medium: 'adet',
  large: 'adet',
  'extra large': 'adet',
  porsiyon: 'porsiyon',
  serving: 'porsiyon',
  servings: 'porsiyon',
  portion: 'porsiyon',
  portions: 'porsiyon',
  avuc: 'avuç',
  handful: 'avuç',
  handfuls: 'avuç',
  kepce: 'kepçe',
  ladle: 'kepçe',
  ladles: 'kepçe',
  tabak: 'tabak',
  plate: 'tabak',
  plates: 'tabak',
  olcek: 'ölçek',
  scoop: 'ölçek',
  scoops: 'ölçek',
  paket: 'paket',
  pack: 'paket',
  packs: 'paket',
  package: 'paket',
  packages: 'paket',
  kutu: 'kutu',
  can: 'kutu',
  cans: 'kutu',
  box: 'kutu',
  boxes: 'kutu',
  sise: 'şişe',
  bottle: 'şişe',
  bottles: 'şişe',
  bar: 'bar',
  bars: 'bar',
  yarim: 'yarım',
};

/** Display label for a Turkish or English unit token; falls back to the trimmed token. */
export function unitDisplayLabel(unit: string | null | undefined): string | null {
  if (!unit) return null;
  const trimmed = unit.trim();
  if (!trimmed) return null;
  const folded = foldTurkishDiacritics(trimmed).replace(/\s+/g, ' ').replace(/\.$/, '');
  return CANONICAL_UNIT_LABELS[folded] ?? CANONICAL_UNIT_LABELS[trimmed] ?? trimmed;
}

const WEIGHT_UNITS = new Map<string, { factor: number; isLiquid: boolean }>([
  ['g', { factor: 1, isLiquid: false }],
  ['gr', { factor: 1, isLiquid: false }],
  ['gram', { factor: 1, isLiquid: false }],
  ['grams', { factor: 1, isLiquid: false }],
  ['kg', { factor: 1000, isLiquid: false }],
  ['kilo', { factor: 1000, isLiquid: false }],
  ['ml', { factor: 1, isLiquid: true }],
  ['l', { factor: 1000, isLiquid: true }],
  ['lt', { factor: 1000, isLiquid: true }],
  ['litre', { factor: 1000, isLiquid: true }],
  ['liter', { factor: 1000, isLiquid: true }],
  ['liters', { factor: 1000, isLiquid: true }],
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
  'fincan',
  'kase',
  'kâse',
  'bowl',
  'bowls',
  'tabak',
  'plate',
  'kepçe',
  'kepce',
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
  'yemek kaşık',
  'yemek kasik',
  'tatlı kaşığı',
  'tatli kasigi',
  'tatlı kaşık',
  'tatli kasik',
  'çay kaşığı',
  'cay kasigi',
  'çay kaşık',
  'cay kasik',
  'kahve fincanı',
  'kahve fincani',
];

const LIQUID_FOOD_HINTS = new Set<string>([
  'ayran',
  'sut',
  'su',
  'kefir',
  'kola',
  'cola',
  'bira',
  'cay',
  'kahve',
  'limonata',
  'salgam',
  'meyve suyu',
  'portakal suyu',
  'maden suyu',
  'soda',
  'smoothie',
  'shake',
  'corba',
  'corbasi',
]);

/** Turkish number words (diacritic-folded -> numeric value). */
const TURKISH_WHOLE_WORDS: Readonly<Record<string, number>> = {
  bir: 1,
  iki: 2,
  uc: 3,
  dort: 4,
  bes: 5,
  alti: 6,
  yedi: 7,
  sekiz: 8,
  dokuz: 9,
  on: 10,
};

/** Turkish fraction words (diacritic-folded -> numeric value). */
const TURKISH_FRACTION_WORDS: Readonly<Record<string, number>> = {
  yarim: 0.5,
  ceyrek: 0.25,
  bucuk: 0.5,
};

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

const STRICT_DECIMAL_RE = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;
const MALFORMED_NUMBER_TOKEN_RE = /^\d+(?:[.,]\d+){2,}$/;
const WEIGHT_UNIT_RE_FRAGMENT = '(?:grams|gram|gr|g|kilo|kg|ml|liters|liter|litre|lt|l|oz)';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function roundQuantity(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Parses a numeric expression supporting:
 * - integers (`2`, `150`)
 * - Turkish comma or dot decimals (`1,5`, `2.5`, `0,25`) — strictly rejecting
 *   malformed multi-separator strings like `1,2,3`, `1.2.3`, `1,2.3`
 * - simple fractions (`1/2`, `3/4`) and mixed fractions (`1 1/2`)
 * - Turkish quantity words (`yarım`, `çeyrek`, `üç çeyrek`, `bir`..`on`)
 * - `buçuk` compounds (`bir buçuk`, `iki bucuk`, `1 buçuk`, `2,0` etc.)
 */
export function parseNumberExpr(expr: string): number | null {
  const raw = String(expr ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;

  // Reject malformed multi-separator decimals immediately (e.g. "1,2,3", "1.2.3", "1,2.3")
  if (/\d[.,]\d*[.,]/.test(raw) || /[.,]{2,}/.test(raw)) {
    return null;
  }

  // Mixed fraction: "1 1/2"
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(raw);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    if (den <= 0 || num <= 0) return null;
    const val = whole + num / den;
    return Number.isFinite(val) && val > 0 ? roundQuantity(val) : null;
  }

  // Simple fraction: "1/2"
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(raw);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    if (den <= 0 || num <= 0) return null;
    const val = num / den;
    return Number.isFinite(val) && val > 0 ? roundQuantity(val) : null;
  }

  // Strict decimal or integer (at most one decimal separator)
  if (STRICT_DECIMAL_RE.test(raw)) {
    const val = Number(raw.replace(',', '.'));
    return Number.isFinite(val) && val > 0 ? roundQuantity(val) : null;
  }

  // Turkish word numbers & fractions
  const folded = foldTurkishDiacritics(raw);
  if (folded === 'uc ceyrek') {
    return 0.75;
  }
  if (folded in TURKISH_FRACTION_WORDS) {
    return TURKISH_FRACTION_WORDS[folded];
  }
  if (folded in TURKISH_WHOLE_WORDS) {
    return TURKISH_WHOLE_WORDS[folded];
  }

  // "<int|word> bucuk" (e.g. "1 bucuk", "bir buçuk", "iki bucuk")
  const bucukMatch = /^([a-z0-9]+)\s+bucuk$/.exec(folded);
  if (bucukMatch) {
    const baseToken = bucukMatch[1];
    let base: number | null = null;
    if (/^\d+$/.test(baseToken)) {
      base = Number(baseToken);
    } else if (baseToken in TURKISH_WHOLE_WORDS) {
      base = TURKISH_WHOLE_WORDS[baseToken];
    }
    if (base !== null && Number.isFinite(base) && base >= 0) {
      return roundQuantity(base + 0.5);
    }
  }

  return null;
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

interface ClauseToken {
  raw: string;
  start: number;
  end: number;
  isParen: boolean;
}

function tokenizePreservingParens(segment: string): ClauseToken[] {
  const tokens: ClauseToken[] = [];
  let i = 0;
  const len = segment.length;

  while (i < len) {
    while (i < len && /\s/.test(segment[i])) i += 1;
    if (i >= len) break;

    const start = i;
    if (segment[i] === '(') {
      let depth = 0;
      while (i < len) {
        if (segment[i] === '(') depth += 1;
        else if (segment[i] === ')') {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            break;
          }
        }
        i += 1;
      }
      tokens.push({ raw: segment.slice(start, i), start, end: i, isParen: true });
    } else {
      while (i < len && !/\s/.test(segment[i])) i += 1;
      tokens.push({ raw: segment.slice(start, i), start, end: i, isParen: false });
    }
  }

  return tokens;
}

function matchSingleUnitToken(tokenRaw: string): boolean {
  const cleaned = normalizeTurkish(tokenRaw.replace(/\.$/, ''));
  if (!cleaned) return false;
  return WEIGHT_UNITS.has(cleaned) || COUNT_UNITS.has(cleaned);
}

function matchMultiWordUnitAtTokens(tokens: readonly ClauseToken[], index: number): number {
  if (index >= tokens.length || tokens[index].isParen) return 0;
  for (const candidate of MULTI_WORD_UNITS) {
    const parts = foldTurkishDiacritics(candidate).split(' ');
    if (index + parts.length > tokens.length) continue;
    let allMatch = true;
    for (let j = 0; j < parts.length; j++) {
      if (tokens[index + j].isParen) {
        allMatch = false;
        break;
      }
      const foldedTok = foldTurkishDiacritics(tokens[index + j].raw.replace(/[.,;:]+$/, ''));
      if (foldedTok !== parts[j]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return parts.length;
  }
  return 0;
}

interface TokenQtySpan {
  tokenCount: number;
  includesWeightUnit: boolean;
}

const GLUED_WEIGHT_TOKEN_RE = new RegExp(
  `^(\\d+(?:[.,]\\d+)?)(${WEIGHT_UNIT_RE_FRAGMENT})\\.?$`,
  'i'
);
const GLUED_RANGE_WEIGHT_TOKEN_RE = new RegExp(
  `^(\\d+(?:[.,]\\d+)?)(?:${WEIGHT_UNIT_RE_FRAGMENT})?[-–—](\\d+(?:[.,]\\d+)?)(${WEIGHT_UNIT_RE_FRAGMENT})?\\.?$`,
  'i'
);

/**
 * Matches a leading quantity expression at `tokens[index]` for unpunctuated clause splitting.
 * Returns null if `tokens[index]` is not a valid quantity start (or is a Turkish false positive
 * such as "yarım yağlı süt" or "3ü 1 arada").
 */
function matchQuantitySpanAtTokens(
  tokens: readonly ClauseToken[],
  index: number
): TokenQtySpan | null {
  if (index >= tokens.length) return null;
  const tok = tokens[index];
  if (tok.isParen) return null;

  const raw = tok.raw;
  const folded = foldTurkishDiacritics(raw);
  const nextRaw = index + 1 < tokens.length && !tokens[index + 1].isParen ? tokens[index + 1].raw : '';
  const nextFolded = foldTurkishDiacritics(nextRaw);

  // Never split malformed numbers like "1,2,3"
  if (MALFORMED_NUMBER_TOKEN_RE.test(raw)) return null;

  // Guard: "yarım yağlı" is a fat-level adjective, never a quantity
  if (folded === 'yarim' && nextFolded.startsWith('yagli')) {
    return null;
  }

  // Guard: "3ü 1 arada" / "üçü bir arada"
  if ((folded === '1' || folded === 'bir') && nextFolded === 'arada') {
    return null;
  }

  // 1. Spaced range: "150 - 200" or "150 g - 200 g"
  if (
    index + 2 < tokens.length &&
    !tokens[index + 1].isParen &&
    !tokens[index + 2].isParen &&
    /^[-–—]$/.test(tokens[index + 1].raw) &&
    STRICT_DECIMAL_RE.test(raw)
  ) {
    const rightRaw = tokens[index + 2].raw;
    const rightGlued = GLUED_WEIGHT_TOKEN_RE.exec(rightRaw);
    if (rightGlued && parseNumberExpr(raw) !== null && parseNumberExpr(rightGlued[1]) !== null) {
      return { tokenCount: 3, includesWeightUnit: true };
    }
    if (STRICT_DECIMAL_RE.test(rightRaw) && parseNumberExpr(raw) !== null && parseNumberExpr(rightRaw) !== null) {
      return { tokenCount: 3, includesWeightUnit: false };
    }
  }

  // 2. Glued range: "150-200", "150-200g", "150g-200g"
  const gluedRange = GLUED_RANGE_WEIGHT_TOKEN_RE.exec(raw);
  if (gluedRange) {
    const a = parseNumberExpr(gluedRange[1]);
    const b = parseNumberExpr(gluedRange[2]);
    if (a !== null && b !== null) {
      return { tokenCount: 1, includesWeightUnit: Boolean(gluedRange[3]) };
    }
  }

  // 3. Mixed fraction: "1 1/2"
  if (
    index + 1 < tokens.length &&
    !tokens[index + 1].isParen &&
    /^\d+$/.test(raw) &&
    /^\d+\/\d+$/.test(tokens[index + 1].raw) &&
    parseNumberExpr(`${raw} ${tokens[index + 1].raw}`) !== null
  ) {
    return { tokenCount: 2, includesWeightUnit: false };
  }

  // 4. Simple fraction: "1/2"
  if (/^\d+\/\d+$/.test(raw) && parseNumberExpr(raw) !== null) {
    return { tokenCount: 1, includesWeightUnit: false };
  }

  // 5. Compound "<int|word> buçuk" or "üç çeyrek"
  if (nextFolded === 'bucuk' && (/^\d+$/.test(raw) || folded in TURKISH_WHOLE_WORDS)) {
    const val = parseNumberExpr(`${raw} ${nextRaw}`);
    if (val !== null) {
      return { tokenCount: 2, includesWeightUnit: false };
    }
  }
  if (folded === 'uc' && nextFolded === 'ceyrek') {
    return { tokenCount: 2, includesWeightUnit: false };
  }

  // 6. Glued number + weight unit: "200g", "150ml", "0,5kg"
  const gluedWeight = GLUED_WEIGHT_TOKEN_RE.exec(raw);
  if (gluedWeight && parseNumberExpr(gluedWeight[1]) !== null) {
    return { tokenCount: 1, includesWeightUnit: true };
  }

  // 7. Standalone decimal/integer: "200", "1,5", "2.5"
  if (STRICT_DECIMAL_RE.test(raw) && parseNumberExpr(raw) !== null) {
    return { tokenCount: 1, includesWeightUnit: false };
  }

  // 8. Turkish quantity words: "yarım", "çeyrek", "bir".."on"
  if (folded in TURKISH_WHOLE_WORDS || folded === 'yarim' || folded === 'ceyrek') {
    return { tokenCount: 1, includesWeightUnit: false };
  }

  return null;
}

/**
 * Splits an unpunctuated multi-item string such as:
 *   "200g tavuk 150g pilav 1 kase yogurt"
 *   "yarim kase yogurt 2 yumurta"
 * into individual food clauses while protecting trailing weights ("tavuk göğsü 180g"),
 * mixed fractions ("1 1/2 porsiyon"), ranges ("150 - 200 g"), parentheticals ("(200 g)"),
 * and Turkish adjectives ("yarım yağlı süt").
 */
function splitUnpunctuatedSegment(segment: string): string[] {
  const tokens = tokenizePreservingParens(segment);
  if (tokens.length <= 2) return [segment];

  const splitIndices: number[] = [];
  let currentStart = 0;
  let hasFoodToken = false;
  let i = 0;

  while (i < tokens.length) {
    const qtySpan = matchQuantitySpanAtTokens(tokens, i);

    if (i === currentStart) {
      if (qtySpan) {
        i += qtySpan.tokenCount;
        if (!qtySpan.includesWeightUnit && i < tokens.length) {
          const multiUnitLen = matchMultiWordUnitAtTokens(tokens, i);
          if (multiUnitLen > 0) {
            i += multiUnitLen;
          } else if (!tokens[i].isParen && matchSingleUnitToken(tokens[i].raw)) {
            i += 1;
          }
        }
        continue;
      }
      if (!tokens[i].isParen) {
        hasFoodToken = true;
      }
      i += 1;
      continue;
    }

    if (hasFoodToken && qtySpan) {
      // Look ahead past quantity + optional unit to confirm a real food word follows.
      let afterQty = i + qtySpan.tokenCount;
      if (!qtySpan.includesWeightUnit && afterQty < tokens.length) {
        const multiUnitLen = matchMultiWordUnitAtTokens(tokens, afterQty);
        if (multiUnitLen > 0) {
          afterQty += multiUnitLen;
        } else if (!tokens[afterQty].isParen && matchSingleUnitToken(tokens[afterQty].raw)) {
          afterQty += 1;
        }
      }

      // Skip optional leading parenthetical after unit (e.g. "1 porsiyon (200 g) pilav")
      if (afterQty < tokens.length && tokens[afterQty].isParen) {
        afterQty += 1;
      }

      // There must be a food token after the quantity+unit — otherwise it is a trailing weight
      // belonging to the current clause (e.g. "tavuk göğsü 180g").
      const hasFollowingFoodWord =
        afterQty < tokens.length &&
        !tokens[afterQty].isParen &&
        matchQuantitySpanAtTokens(tokens, afterQty) === null;

      if (hasFollowingFoodWord) {
        splitIndices.push(i);
        currentStart = i;
        hasFoodToken = false;
        i = afterQty;
        continue;
      }
    }

    if (!tokens[i].isParen) {
      hasFoodToken = true;
    }
    i += 1;
  }

  if (splitIndices.length === 0) {
    return [segment];
  }

  const out: string[] = [];
  let startChar = 0;
  for (const tokIdx of splitIndices) {
    const endChar = tokens[tokIdx].start;
    const slice = segment.slice(startChar, endChar).trim();
    if (slice) out.push(slice);
    startChar = endChar;
  }
  const tail = segment.slice(startChar).trim();
  if (tail) out.push(tail);

  return out;
}

/**
 * Splits a multi-item Turkish meal string on `,`, `;`, newlines, `+`, standalone ` ve `,
 * AND unpunctuated quantity boundaries (`"200g tavuk 150g pilav 1 kase yogurt"`),
 * while preserving Turkish decimal commas (`"1,5 dilim ekmek"`) and keeping malformed
 * numbers like `"1,2,3"` intact so `parseFoodClause` can reject them explicitly.
 */
export function splitMealInput(input: string): string[] {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) return [];

  // Temporarily protect commas inside contiguous numeric chains (e.g. "1,5" AND "1,2,3")
  // so valid Turkish decimals are preserved and malformed "1,2,3" isn't silently split.
  const protectedDecimals = trimmed.replace(/\d+(?:,\d+)+/g, match =>
    match.replace(/,/g, '\uE002')
  );

  const rawParts = protectedDecimals.split(/(?:[,;\r\n+]+|\s+ve\s+)/i);

  const clauses: string[] = [];
  for (const part of rawParts) {
    const restored = part.replace(/\uE002/g, ',').replace(/\s+/g, ' ').trim();
    if (!restored) continue;

    const subClauses = splitUnpunctuatedSegment(restored);
    for (const sub of subClauses) {
      if (sub.length > 0) {
        clauses.push(sub);
        if (clauses.length >= MAX_MEAL_CLAUSES) {
          return clauses;
        }
      }
    }
  }

  return clauses;
}

function matchMultiWordUnit(rest: string): { unit: string; consumedLength: number } | null {
  const foldedRest = foldTurkishDiacritics(rest);
  for (const candidate of MULTI_WORD_UNITS) {
    const foldedCand = foldTurkishDiacritics(candidate);
    const re = new RegExp(`^${escapeRegExp(foldedCand)}(?=$|[\\s.,;:()/-])`, 'i');
    if (re.test(foldedRest)) {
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

interface LeadingQuantityMatch {
  value: number;
  rangeMin?: number;
  rangeMax?: number;
  consumedLength: number;
  preAttachedUnit?: string;
}

const LEADING_MALFORMED_RE =
  /^(\d+(?:[.,]\d+){2,}(?:\s*[-–—]\s*\d+(?:[.,]\d+)*)?)(?=$|[\s.,;:()/-]|[a-zA-ZçğıöşüÇĞİÖŞÜ])/;

const LEADING_RANGE_RE = new RegExp(
  `^(\\d+(?:[.,]\\d+)?)\\s*(?:(${WEIGHT_UNIT_RE_FRAGMENT})(?=[\\s-–—]))?\\s*[-–—]\\s*(\\d+(?:[.,]\\d+)?)\\s*`,
  'i'
);

const LEADING_NUMERIC_QTY_RE =
  /^(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+\s+bu[cç]uk|\d+(?:[.,]\d+)?|[.,]\d+)\s*/i;

const LEADING_WORD_QTY_RE =
  /^(?:(üç|uc)\s+(çeyrek|ceyrek)|(bir|iki|üç|uc|dört|dort|beş|bes|altı|alti|yedi|sekiz|dokuz|on)\s+(buçuk|bucuk)|(yarım|yarim|çeyrek|ceyrek|buçuk|bucuk|bir|iki|üç|uc|dört|dort|beş|bes|altı|alti|yedi|sekiz|dokuz|on))(?=$|[\s.,;:()/-])\s*/i;

function matchLeadingQuantity(rest: string): LeadingQuantityMatch | null {
  // 1. Numeric range: "150-200 g tavuk", "150 - 200g tavuk", "2-3 yumurta", "150g-200g tavuk"
  const rangeMatch = LEADING_RANGE_RE.exec(rest);
  if (rangeMatch) {
    const a = parseNumberExpr(rangeMatch[1]);
    const b = parseNumberExpr(rangeMatch[3]);
    if (a !== null && b !== null) {
      const min = Math.min(a, b);
      const max = Math.max(a, b);
      const midpoint = roundQuantity((min + max) / 2);
      return {
        value: midpoint,
        ...(min !== max ? { rangeMin: min, rangeMax: max } : {}),
        consumedLength: rangeMatch[0].length,
        preAttachedUnit: rangeMatch[2] ? normalizeTurkish(rangeMatch[2]) : undefined,
      };
    }
  }

  // 2. Numeric quantity (mixed fraction, simple fraction, "<n> buçuk", decimal/int)
  const numMatch = LEADING_NUMERIC_QTY_RE.exec(rest);
  if (numMatch) {
    // Reject if immediately followed by another decimal separator + digit (e.g. "1,2,3")
    const afterChar = rest[numMatch[1].length];
    if (afterChar === ',' || afterChar === '.') {
      const following = rest.slice(numMatch[1].length);
      if (/^[.,]\d/.test(following)) {
        return null;
      }
    }
    const val = parseNumberExpr(numMatch[1]);
    if (val !== null) {
      return { value: val, consumedLength: numMatch[0].length };
    }
  }

  // 3. Turkish word quantity ("yarım", "çeyrek", "bir buçuk", "iki", "üç", ...)
  const wordMatch = LEADING_WORD_QTY_RE.exec(rest);
  if (wordMatch) {
    const rawPhrase = wordMatch[0].trim();
    const foldedPhrase = foldTurkishDiacritics(rawPhrase);
    const remainderFolded = foldTurkishDiacritics(rest.slice(wordMatch[0].length));

    // Protect "yarım yağlı ..." (low-fat dairy) and "bir arada"
    if (foldedPhrase === 'yarim' && remainderFolded.startsWith('yagli')) {
      return null;
    }
    if (foldedPhrase === 'bir' && remainderFolded.startsWith('arada')) {
      return null;
    }

    const val = parseNumberExpr(rawPhrase);
    if (val !== null) {
      return { value: val, consumedLength: wordMatch[0].length };
    }
  }

  return null;
}

function isLikelyLiquidFood(foodName: string): boolean {
  const folded = foldTurkishDiacritics(foodName);
  if (!folded) return false;
  if (LIQUID_FOOD_HINTS.has(folded)) return true;
  const words = folded.split(/\s+/);
  return words.some(w => LIQUID_FOOD_HINTS.has(w));
}

/**
 * Parses a single Turkish food clause into structured quantity, unit, range, brand, and state.
 *
 * Examples:
 * - "150 g tavuk göğsü" -> { grams: 150, foodName: "tavuk göğsü", unit: "g" }
 * - "yarım kase yoğurt" -> { count: 0.5, unit: "kase", foodName: "yoğurt" }
 * - "150-200 g tavuk" -> { grams: 175, quantityRange: { min: 150, max: 200, midpoint: 175, kind: "grams" } }
 * - "2 yumurta" -> { count: 2, unit: "adet", foodName: "yumurta" }
 * - "1,2,3 dilim ekmek" -> { grams: null, count: null, invalidQuantity: "1,2,3", foodName: "ekmek" }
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
      quantityRange: null,
      invalidQuantity: null,
    };
  }

  let rest = original;
  let grams: number | null = null;
  let count: number | null = null;
  let unit: string | null = null;
  let gramsPerUnit: number | null = null;
  let isLiquid = false;
  let quantityRange: ParsedQuantityRange | null = null;
  let invalidQuantity: string | null = null;

  // Reject malformed multi-separator leading quantities (e.g. "1,2,3 dilim ekmek", "1.2.3 g tavuk")
  const malformedMatch = LEADING_MALFORMED_RE.exec(rest);
  if (malformedMatch) {
    invalidQuantity = malformedMatch[1].trim();
    rest = rest.slice(malformedMatch[0].length).trim();

    // Consume an immediately following unit token cleanly so foodName stays clean
    const multiAfterBad = matchMultiWordUnit(rest);
    if (multiAfterBad) {
      rest = rest.slice(multiAfterBad.consumedLength).trim();
    } else {
      const unitAfterBad =
        /^([a-zA-ZçğıöşüÇĞİÖŞÜ]+)\.?((?=$|[\s.,;:()/-])\s*)/.exec(rest);
      if (unitAfterBad) {
        const candidateUnit = normalizeTurkish(unitAfterBad[1]);
        if (WEIGHT_UNITS.has(candidateUnit) || COUNT_UNITS.has(candidateUnit)) {
          rest = rest.slice(unitAfterBad[0].length).trim();
        }
      }
    }
  } else {
    const qtyMatch = matchLeadingQuantity(rest);

    if (qtyMatch) {
      const qtyValue = qtyMatch.value;
      const hasRange = qtyMatch.rangeMin !== undefined && qtyMatch.rangeMax !== undefined;
      rest = rest.slice(qtyMatch.consumedLength);

      const multiMatch = matchMultiWordUnit(rest);
      if (multiMatch) {
        unit = multiMatch.unit;
        count = qtyValue;
        if (/bardag|bardağ|fincan/i.test(multiMatch.unit)) isLiquid = true;
        if (hasRange) {
          quantityRange = {
            min: qtyMatch.rangeMin!,
            max: qtyMatch.rangeMax!,
            midpoint: qtyValue,
            kind: 'count',
          };
        }
        rest = rest.slice(multiMatch.consumedLength);
      } else {
        // Unicode-safe single-token unit extraction
        const tokenMatch = /^([a-zA-ZçğıöşüÇĞİÖŞÜ]+)\.?((?=$|[\s.,;:()/-])\s*)/.exec(rest);
        if (tokenMatch) {
          const rawUnit = normalizeTurkish(tokenMatch[1]);
          const weightInfo = WEIGHT_UNITS.get(rawUnit);
          if (weightInfo) {
            unit = rawUnit;
            grams = qtyValue * weightInfo.factor;
            isLiquid = weightInfo.isLiquid;
            if (hasRange) {
              quantityRange = {
                min: Math.round(qtyMatch.rangeMin! * weightInfo.factor * 100) / 100,
                max: Math.round(qtyMatch.rangeMax! * weightInfo.factor * 100) / 100,
                midpoint: Math.round(qtyValue * weightInfo.factor * 100) / 100,
                kind: 'grams',
              };
            }
            rest = rest.slice(tokenMatch[0].length);
          } else if (COUNT_UNITS.has(rawUnit)) {
            unit =
              rawUnit.endsWith('s') && COUNT_UNITS.has(rawUnit.slice(0, -1))
                ? rawUnit.slice(0, -1)
                : rawUnit;
            count = qtyValue;
            if (hasRange) {
              quantityRange = {
                min: qtyMatch.rangeMin!,
                max: qtyMatch.rangeMax!,
                midpoint: qtyValue,
                kind: 'count',
              };
            }
            rest = rest.slice(tokenMatch[0].length);
          } else if (qtyMatch.preAttachedUnit && WEIGHT_UNITS.has(qtyMatch.preAttachedUnit)) {
            const wInfo = WEIGHT_UNITS.get(qtyMatch.preAttachedUnit)!;
            unit = qtyMatch.preAttachedUnit;
            grams = qtyValue * wInfo.factor;
            isLiquid = wInfo.isLiquid;
            if (hasRange) {
              quantityRange = {
                min: Math.round(qtyMatch.rangeMin! * wInfo.factor * 100) / 100,
                max: Math.round(qtyMatch.rangeMax! * wInfo.factor * 100) / 100,
                midpoint: Math.round(qtyValue * wInfo.factor * 100) / 100,
                kind: 'grams',
              };
            }
          } else {
            // Number directly before food name (e.g. "2 yumurta", "çeyrek ekmek")
            count = qtyValue;
            unit = 'adet';
            if (hasRange) {
              quantityRange = {
                min: qtyMatch.rangeMin!,
                max: qtyMatch.rangeMax!,
                midpoint: qtyValue,
                kind: 'count',
              };
            }
          }
        } else if (qtyMatch.preAttachedUnit && WEIGHT_UNITS.has(qtyMatch.preAttachedUnit)) {
          const wInfo = WEIGHT_UNITS.get(qtyMatch.preAttachedUnit)!;
          unit = qtyMatch.preAttachedUnit;
          grams = qtyValue * wInfo.factor;
          isLiquid = wInfo.isLiquid;
          if (hasRange) {
            quantityRange = {
              min: Math.round(qtyMatch.rangeMin! * wInfo.factor * 100) / 100,
              max: Math.round(qtyMatch.rangeMax! * wInfo.factor * 100) / 100,
              midpoint: Math.round(qtyValue * wInfo.factor * 100) / 100,
              kind: 'grams',
            };
          }
        } else {
          count = qtyValue;
          unit = 'adet';
          if (hasRange) {
            quantityRange = {
              min: qtyMatch.rangeMin!,
              max: qtyMatch.rangeMax!,
              midpoint: qtyValue,
              kind: 'count',
            };
          }
        }
      }

      // Leading parenthetical weight/volume right after the unit: e.g. "(200 g)", "(36 g)", "(200 ml)"
      const leadParen = new RegExp(
        `^\\(\\s*(\\d+(?:[.,]\\d+)?)\\s*(${WEIGHT_UNIT_RE_FRAGMENT})\\s*\\)\\s*`,
        'i'
      ).exec(rest);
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
  }

  // Trailing parenthetical weight/volume: e.g. "Eti Form Bisküvi (45 g)"
  const trailParen = new RegExp(
    `\\s*\\(\\s*(\\d+(?:[.,]\\d+)?)\\s*(${WEIGHT_UNIT_RE_FRAGMENT})\\s*\\)\\s*$`,
    'i'
  ).exec(rest);
  if (trailParen) {
    const pVal = parseNumberExpr(trailParen[1]);
    const pUnit = normalizeTurkish(trailParen[2]);
    const wInfo = WEIGHT_UNITS.get(pUnit);
    if (pVal !== null && wInfo && grams === null && !invalidQuantity) {
      grams = pVal * wInfo.factor;
      gramsPerUnit = count !== null && count > 0 ? grams / count : grams;
      isLiquid = wInfo.isLiquid;
    }
    rest = rest.slice(0, rest.length - trailParen[0].length);
  }

  // Trailing bare range or weight/volume without parentheses:
  // e.g. "tavuk göğsü 150 g", "makarna 50g", "tavuk 150-200g"
  if (grams === null && count === null && !invalidQuantity) {
    const trailRange = new RegExp(
      `\\s+(\\d+(?:[.,]\\d+)?)\\s*[-–—]\\s*(\\d+(?:[.,]\\d+)?)\\s*(${WEIGHT_UNIT_RE_FRAGMENT})\\s*$`,
      'i'
    ).exec(rest);
    if (trailRange) {
      const a = parseNumberExpr(trailRange[1]);
      const b = parseNumberExpr(trailRange[2]);
      const pUnit = normalizeTurkish(trailRange[3]);
      const wInfo = WEIGHT_UNITS.get(pUnit);
      if (a !== null && b !== null && wInfo) {
        const min = Math.min(a, b) * wInfo.factor;
        const max = Math.max(a, b) * wInfo.factor;
        const mid = (min + max) / 2;
        unit = pUnit;
        grams = mid;
        isLiquid = wInfo.isLiquid;
        if (min !== max) {
          quantityRange = {
            min: Math.round(min * 100) / 100,
            max: Math.round(max * 100) / 100,
            midpoint: Math.round(mid * 100) / 100,
            kind: 'grams',
          };
        }
        rest = rest.slice(0, rest.length - trailRange[0].length);
      }
    } else {
      const trailBad = new RegExp(
        `\\s+(\\d+(?:[.,]\\d+){2,})\\s*(${WEIGHT_UNIT_RE_FRAGMENT})\\s*$`,
        'i'
      ).exec(rest);
      if (trailBad) {
        invalidQuantity = trailBad[1];
        rest = rest.slice(0, rest.length - trailBad[0].length);
      } else {
        const trailBare = new RegExp(
          `\\s+(\\d+(?:[.,]\\d+)?)\\s*(${WEIGHT_UNIT_RE_FRAGMENT})\\s*$`,
          'i'
        ).exec(rest);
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
    }
  }

  const foodName = rest.replace(/\s+/g, ' ').trim();

  // Infer liquid flag for drink containers like "1 bardak ayran" or "1 şişe kefir"
  if (!isLiquid && unit) {
    const foldedUnit = foldTurkishDiacritics(unit);
    if (
      (foldedUnit === 'bardak' ||
        foldedUnit === 'sise' ||
        foldedUnit === 'kutu' ||
        foldedUnit === 'fincan') &&
      isLikelyLiquidFood(foodName)
    ) {
      isLiquid = true;
    }
  }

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
    ...(quantityRange ? { quantityRange } : {}),
    ...(invalidQuantity ? { invalidQuantity } : {}),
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
