/**
 * Turkish -> English search normalisation layer for FatSecret queries.
 *
 * Responsibilities:
 * 1. Deterministic Turkish diacritic folding (ı/i/İ/I, ş/s/Ş, ğ/g/Ğ, ü/u/Ü, ö/o/Ö, ç/c/Ç, â/î/û)
 *    independent of host ICU locale support.
 * 2. Stem-preserving Turkish plural and possessive suffix stripping.
 * 3. Curated Turkish -> English food alias map grounded in real Turkish diary items.
 * 4. Query normalisation producing both the English target query and brand-stripped fallback.
 */

import { DEFAULT_TURKISH_FOOD_ALIASES } from '../../constants/fatsecret';
import { KNOWN_BRANDS, classifyBrand, parseFoodClause } from './parser';

const EXPLICIT_TURKISH_FOLD_MAP: Record<string, string> = {
  İ: 'i',
  I: 'i',
  ı: 'i',
  i: 'i',
  Ş: 's',
  ş: 's',
  Ğ: 'g',
  ğ: 'g',
  Ü: 'u',
  ü: 'u',
  Ö: 'o',
  ö: 'o',
  Ç: 'c',
  ç: 'c',
  Â: 'a',
  â: 'a',
  Î: 'i',
  î: 'i',
  Û: 'u',
  û: 'u',
};

const EXPLICIT_TURKISH_LOWER_MAP: Record<string, string> = {
  İ: 'i',
  I: 'ı',
  Ş: 'ş',
  Ğ: 'ğ',
  Ü: 'ü',
  Ö: 'ö',
  Ç: 'ç',
  Â: 'â',
  Î: 'î',
  Û: 'û',
};

/**
 * Deterministic Turkish-aware lowercase conversion that maps `İ -> i` and `I -> ı`
 * consistently even on minimal JS runtimes without full ICU tr-TR tables.
 */
export function normalizeTurkishSearchLower(value: string): string {
  const nfc = String(value ?? '').normalize('NFC');
  const mapped = nfc.replace(/[İIŞĞÜÖÇÂÎÛ]/g, ch => EXPLICIT_TURKISH_LOWER_MAP[ch] ?? ch);
  return mapped
    .replace(/\u0307/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministically folds all Turkish diacritics (uppercase & lowercase:
 * ı/i/İ/I, ş/s/Ş, ğ/g/Ğ, ü/u/Ü, ö/o/Ö, ç/c/Ç, â/î/û) and combining accents
 * into clean ASCII lowercase search text.
 */
export function foldTurkishSearchText(value: string): string {
  const nfc = String(value ?? '').normalize('NFC');
  const mapped = nfc.replace(
    /[İIıiŞşĞğÜüÖöÇçÂâÎîÛû]/g,
    ch => EXPLICIT_TURKISH_FOLD_MAP[ch] ?? ch
  );
  return mapped
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Protected invariant stems & loanwords that naturally end in characters
 * resembling Turkish plural (`-lar`/`-ler`) or possessive (`-i`/`-ı`/`-u`/`-ü`/`-si`)
 * suffixes and must NEVER be truncated.
 */
const PROTECTED_INVARIANT_STEMS = new Set<string>([
  // Turkish words naturally ending in vowel or -si/-su/-lar/-ler
  'susi',
  'sushi',
  'hamsi',
  'kayisi',
  'brokoli',
  'broccoli',
  'biskuvi',
  'leblebi',
  'manti',
  'tiramisu',
  'kivi',
  'kiwi',
  'kahve',
  'bezelye',
  'fasulye',
  'dereotu',
  'tursu',
  'eksi',
  'tatli',
  'aci',
  'tuzlu',
  'sutlu',
  'sade',
  'suzme',
  'kuru',
  'tofu',
  'kinoa',
  'chia',
  'ciya',
  'labne',
  'eriste',
  'kofte',
  'salca',
  'pogaca',
  'baklava',
  'helva',
  'kunefe',
  'salata',
  'corba',
  'makarna',
  'yumurta',
  'elma',
  'hurma',
  'roka',
  'lahana',
  'kiler',
  'dolar',
  'solar',
  'regular',
  'collar',
  'cellular',
  'miller',
  'filler',
  // Common food loanwords / English terms ending in -i/-u/-o/-a
  'basmati',
  'spagetti',
  'spaghetti',
  'makaroni',
  'macaroni',
  'ravioli',
  'tahini',
  'chili',
  'chilli',
  'pepsi',
  'eti',
  'mini',
  'crispy',
  'spicy',
  'skinny',
  'sriracha',
  'tortilla',
  'nutella',
  'barilla',
  'activia',
  'danone',
  'alpro',
  'haribo',
  'nudo',
  'sushico',
  'bomonti',
  'avokado',
  'avocado',
  'mango',
  'kakao',
  'cacao',
  'espresso',
  'latte',
  'americano',
  'cappuccino',
  'zero',
  'extra',
  'double',
  'single',
  'combo',
  'kombo',
  'benimo',
  'taco',
  'burrito',
  'nacho',
  'pesto',
  'mayo',
  'miso',
  'edamame',
  'wakame',
  'gyoza',
  'ramen',
  'udon',
  'soba',
  'curry',
  'kori',
]);

/**
 * Known stems ending in `s` where `stem + i/ı/u/ü` looks like `-si/-sı/-su/-sü`
 * (e.g. `patatesi` = `patates + i`, NOT `patate + si`).
 */
const KNOWN_S_ENDING_STEMS = new Set<string>([
  'patates',
  'domates',
  'sos',
  'sosis',
  'humus',
  'kuskus',
  'ananas',
  'gogus',
  'maydanoz',
]);

/**
 * Irregular Turkish consonant-mutation & vowel-drop possessive stems (folded -> folded stem).
 */
const IRREGULAR_STEM_MAP: Record<string, string> = {
  gogsu: 'gogus',
  gogsum: 'gogus',
  gogsun: 'gogus',
  ekmegi: 'ekmek',
  ekmegim: 'ekmek',
  bardagi: 'bardak',
  kasigi: 'kasik',
  baligi: 'balik',
  fistigi: 'fistik',
  findigi: 'findik',
  patlagi: 'patlak',
  cekirdegi: 'cekirdek',
  aycekirdegi: 'aycekirdek',
  sucugu: 'sucuk',
  tavugu: 'tavuk',
  kabagi: 'kabak',
  ispanagi: 'ispanak',
  sarimsagi: 'sarimsak',
  yagi: 'yag',
  zeytinyagi: 'zeytinyag',
  tereyagi: 'tereyag',
  yogurdu: 'yogurt',
  sutu: 'sut',
  pirinci: 'pirinc',
  havucu: 'havuc',
  boregi: 'borek',
  coregi: 'corek',
  suyu: 'su',
  eti: 'et',
};

const TURKISH_BACK_VOWELS = new Set(['a', 'ı', 'o', 'u']);
const TURKISH_FRONT_VOWELS = new Set(['e', 'i', 'ö', 'ü']);
const ALL_VOWELS_FOLDED = new Set(['a', 'e', 'i', 'o', 'u']);

function getLastVowel(text: string): string | null {
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];
    if (
      TURKISH_BACK_VOWELS.has(ch) ||
      TURKISH_FRONT_VOWELS.has(ch) ||
      ALL_VOWELS_FOLDED.has(ch)
    ) {
      return ch;
    }
  }
  return null;
}

function isPluralHarmonic(lowerStem: string, suffix: 'lar' | 'ler'): boolean {
  const lastVowel = getLastVowel(lowerStem);
  if (!lastVowel) return false;
  if (TURKISH_BACK_VOWELS.has(lastVowel)) {
    return suffix === 'lar';
  }
  if (TURKISH_FRONT_VOWELS.has(lastVowel)) {
    // Folded ASCII 'i' may stand for 'ı' or 'i'
    if (lastVowel === 'i') return true;
    return suffix === 'ler';
  }
  return true;
}

function restoreConsonantSoftening(foldedStem: string): string[] {
  const variants: string[] = [foldedStem];
  if (foldedStem.endsWith('g') && foldedStem.length >= 3) {
    variants.push(`${foldedStem.slice(0, -1)}k`);
  }
  if (foldedStem.endsWith('d') && foldedStem.length >= 4) {
    variants.push(`${foldedStem.slice(0, -1)}t`);
  }
  if (foldedStem.endsWith('b') && foldedStem.length >= 4) {
    variants.push(`${foldedStem.slice(0, -1)}p`);
  }
  return variants;
}

/**
 * Strips Turkish plural (`-lar`, `-ler`, `-ları`, `-leri`, `-ların`, `-lerin`)
 * and possessive (`-sı/-si/-su/-sü`, `-ı/-i/-u/-ü`, `-mız/-miz/-muz/-müz`)
 * suffixes cleanly without corrupting invariant stems or loanwords.
 *
 * Returns a diacritic-folded stem suitable for search and alias lookup.
 */
export function stripTurkishSuffixes(token: string): string {
  const trLower = normalizeTurkishSearchLower(token);
  const folded = foldTurkishSearchText(token);

  if (!folded || folded.length < 4) return folded;
  if (PROTECTED_INVARIANT_STEMS.has(folded)) return folded;
  if (IRREGULAR_STEM_MAP[folded]) return IRREGULAR_STEM_MAP[folded];

  // 1. Plural + possessive: -ları / -leri / -ların / -lerin
  const pluralPossMatch = /^(.*)(lar|ler)(i|in)$/.exec(folded);
  if (pluralPossMatch) {
    const rawStemFolded = pluralPossMatch[1];
    const pluralPart = pluralPossMatch[2] as 'lar' | 'ler';
    const rawStemLower = trLower.slice(0, rawStemFolded.length);
    if (
      rawStemFolded.length >= 3 &&
      isPluralHarmonic(rawStemLower, pluralPart) &&
      !PROTECTED_INVARIANT_STEMS.has(folded)
    ) {
      return IRREGULAR_STEM_MAP[rawStemFolded] ?? rawStemFolded;
    }
  }

  // 2. Plain plural: -lar / -ler
  const pluralMatch = /^(.*)(lar|ler)$/.exec(folded);
  if (pluralMatch) {
    const rawStemFolded = pluralMatch[1];
    const pluralPart = pluralMatch[2] as 'lar' | 'ler';
    const rawStemLower = trLower.slice(0, rawStemFolded.length);
    if (
      rawStemFolded.length >= 3 &&
      isPluralHarmonic(rawStemLower, pluralPart)
    ) {
      return IRREGULAR_STEM_MAP[rawStemFolded] ?? rawStemFolded;
    }
  }

  // 3. 1st/2nd person plural possessive: -ımız/-imiz/-umuz/-ümüz, -mız/-miz/-muz/-müz, -ınız/-iniz/-unuz/-ünüz
  const longPossMatch = /^(.*?)([iu]?[mn][iu]z)$/.exec(folded);
  if (longPossMatch && longPossMatch[1].length >= 3) {
    const stem = longPossMatch[1];
    const candidates = restoreConsonantSoftening(stem);
    return candidates[candidates.length - 1];
  }

  // 4. 3rd person possessive with buffer 's': -sı/-si/-su/-sü (only after vowel-ending stems)
  if (/^.+[aeiou]s[iu]$/.test(folded)) {
    const bareMinusVowel = folded.slice(0, -1);
    if (KNOWN_S_ENDING_STEMS.has(bareMinusVowel)) {
      return bareMinusVowel;
    }
    const minusSi = folded.slice(0, -2);
    if (minusSi.length >= 3 && ALL_VOWELS_FOLDED.has(minusSi[minusSi.length - 1])) {
      return minusSi;
    }
  }

  // 5. Bare 3rd person possessive / accusative: -ı/-i/-u/-ü (after consonant-ending stems)
  if (folded.length >= 4 && /[iu]$/.test(folded)) {
    const stem = folded.slice(0, -1);
    const lastStemChar = stem[stem.length - 1];
    if (
      stem.length >= 3 &&
      !ALL_VOWELS_FOLDED.has(lastStemChar) &&
      getLastVowel(stem) !== null
    ) {
      if (stem.endsWith('g') && stem !== 'yag' && !stem.endsWith('yag')) {
        return `${stem.slice(0, -1)}k`;
      }
      return stem;
    }
  }

  return folded;
}

/**
 * Generates ordered candidate stems (most specific first) for dictionary-guided
 * Turkish alias lookup, including irregular mutations, plurals, possessives,
 * and `-lı/-li/-lu/-lü` derivational adjectives.
 */
export function generateTurkishStemCandidates(token: string): string[] {
  const folded = foldTurkishSearchText(token);
  if (!folded) return [];

  const seen = new Set<string>();
  const add = (candidate: string) => {
    if (candidate.length >= 2 && !seen.has(candidate)) {
      seen.add(candidate);
    }
  };

  add(folded);
  if (IRREGULAR_STEM_MAP[folded]) {
    add(IRREGULAR_STEM_MAP[folded]);
  }

  const stripped = stripTurkishSuffixes(token);
  add(stripped);

  if (PROTECTED_INVARIANT_STEMS.has(folded)) {
    return [...seen];
  }

  for (const variant of restoreConsonantSoftening(stripped)) {
    add(variant);
  }

  if (folded.length >= 4 && /[iu]$/.test(folded)) {
    const bare = folded.slice(0, -1);
    add(bare);
    for (const variant of restoreConsonantSoftening(bare)) {
      add(variant);
    }
  }

  // Try 1st/2nd singular possessive (-im/-um/-in/-un) ONLY for dictionary-guided lookup
  if (folded.length >= 5 && /[iu][mn]$/.test(folded)) {
    const stem = folded.slice(0, -2);
    if (stem.length >= 3) {
      add(stem);
      for (const variant of restoreConsonantSoftening(stem)) {
        add(variant);
      }
    }
  }

  // Try -li/-lu ("with X") adjective suffix for dictionary-guided lookup
  if (folded.length >= 5 && /l[iu]$/.test(folded)) {
    const stem = folded.slice(0, -2);
    if (stem.length >= 3) {
      add(stem);
    }
  }

  return [...seen];
}

/**
 * Curated Turkish -> English food alias map grounded in real Turkish diary items,
 * merged on top of `DEFAULT_TURKISH_FOOD_ALIASES`.
 */
export const CURATED_TURKISH_FOOD_ALIASES: Readonly<Record<string, string>> = {
  ...DEFAULT_TURKISH_FOOD_ALIASES,

  // Real diary staples & user-specific foods
  'chia tohumu': 'chia seeds',
  'çiya tohumu': 'chia seeds',
  'çiya tohumlu': 'chia seed',
  'chia tohumlu': 'chia seed',
  chia: 'chia seeds',
  çiya: 'chia seeds',
  'keten tohumu': 'flaxseed',
  'kabak çekirdeği': 'pumpkin seeds',
  susam: 'sesame seeds',
  haşhaş: 'poppy seeds',
  haşhaşlı: 'poppy seed',

  // Poultry & meats (diary: Tavuk Göğüs Eti, Haşlanmış Tavuk Göğsü, Tavuk Dürüm)
  'tavuk göğüs eti': 'chicken breast',
  'tavuk göğüs': 'chicken breast',
  'piliç göğüs eti': 'chicken breast',
  'piliç göğüs': 'chicken breast',
  'haşlanmış tavuk göğsü': 'boiled chicken breast',
  'izgara tavuk göğsü': 'grilled chicken breast',
  'tavuk dürüm': 'chicken wrap',
  'soslu tavuk dürüm': 'chicken wrap',
  'tavuk aromalı noodle': 'chicken noodle',
  'tavuk sote': 'sauteed chicken',
  'ızgara köfte': 'grilled meatballs',
  'çiğ köfte': 'bulgur kofte',
  'mercimek köftesi': 'lentil kofte',
  'kuru fasulye': 'white bean stew',
  'taze fasulye': 'green beans',
  barbunya: 'pinto beans',
  sucuk: 'beef sausage',
  pastırma: 'pastrami',
  sosis: 'frankfurter sausage',
  salam: 'salami',

  // Dairy & desserts (diary: Sütlaç, Sek Light Kaymaksız Yoğurt, İçim Rahat Laktozsuz Labne, Sütaş Ayran)
  sütlaç: 'rice pudding',
  'fırın sütlaç': 'baked rice pudding',
  'kaymaksız yoğurt': 'nonfat plain yogurt',
  'light kaymaksız yoğurt': 'nonfat plain yogurt',
  'yağsız yoğurt': 'nonfat yogurt',
  'yarım yağlı yoğurt': 'low fat yogurt',
  'tam yağlı yoğurt': 'whole milk yogurt',
  'yoğurt çorbası': 'yogurt soup',
  'yayla çorbası': 'yogurt rice soup',
  'laktozsuz labne': 'lactose free cream cheese',
  'rahat laktozsuz labne': 'lactose free cream cheese',
  labne: 'labne cream cheese',
  kefir: 'kefir',
  kaymak: 'clotted cream',
  'laktozsuz süt': 'lactose free milk',
  'yarım yağlı süt': 'low fat milk',
  'tam yağlı süt': 'whole milk',
  'yağsız süt': 'skim milk',
  'yulaf sütü': 'oat milk',
  'badem sütü': 'almond milk',
  'soya sütü': 'soy milk',
  cacık: 'tzatziki cucumber yogurt',

  // Grains, pasta, rice & bakery (diary: Pirinç Pilavı, Erişte, Salçalı Makarna, Pirinç Patlağı, Lavaş)
  'pirinç pilavı': 'rice pilaf',
  erişte: 'egg noodles',
  'salçalı makarna': 'pasta with tomato sauce',
  'etsiz spagetti sosu': 'marinara spaghetti sauce',
  'spagetti sosu': 'spaghetti sauce',
  spagetti: 'spaghetti',
  'pirinç patlağı': 'rice cake',
  'pirinç patlak': 'rice cake',
  'meksika usulü lavaş': 'flour tortilla',
  lavaş: 'lavash flatbread',
  'çikolatalı kruvasan': 'chocolate croissant',
  kruvasan: 'croissant',
  'sarımsaklı ekmek': 'garlic bread',
  'pizza çörek': 'pizza bun',
  çörek: 'sweet roll',
  'peynirli poğaça': 'cheese pastry',
  poğaça: 'turkish pastry',
  börek: 'cheese borek pastry',
  mantı: 'beef dumplings',
  kısır: 'bulgur salad',
  'haşhaşlı kraker': 'poppy seed crackers',
  kraker: 'crackers',
  gofret: 'wafer cookie',
  tost: 'grilled cheese sandwich',
  'kaşarlı tost': 'grilled cheese sandwich',
  menemen: 'scrambled eggs with tomato',
  omlet: 'omelet',

  // Soups (diary: Tarhana Çorbası, Şehriye Çorbası)
  'tarhana çorbası': 'tarhana soup',
  tarhana: 'tarhana soup',
  'şehriye çorbası': 'chicken noodle soup',
  'tel şehriye çorbası': 'noodle soup',
  'arpa şehriye': 'orzo pasta',
  şehriye: 'vermicelli noodles',
  'domates çorbası': 'tomato soup',
  'ezogelin çorbası': 'red lentil soup',
  'tavuk suyu çorbası': 'chicken broth soup',

  // Vegetables & herbs (diary: Domatesler, Salatalık, Havuç, Dereotu, Maydanoz, Bezelye, Kapya Biber)
  dereotu: 'dill',
  maydanoz: 'parsley',
  havuç: 'carrot',
  'dondurulmuş bezelye': 'frozen green peas',
  bezelye: 'green peas',
  'kapya biber': 'red bell pepper',
  'kırmızı biber': 'red bell pepper',
  'yeşil biber': 'green bell pepper',
  sarımsak: 'garlic',
  soğan: 'onion',
  karnabahar: 'cauliflower',
  kabak: 'zucchini',
  patlıcan: 'eggplant',
  lahana: 'cabbage',
  marul: 'lettuce',
  roka: 'arugula',
  mantar: 'mushrooms',
  mısır: 'sweet corn',
  enginar: 'artichoke',
  pırasa: 'leek',
  kereviz: 'celery',
  turp: 'radish',

  // Oils, condiments & sauces (diary: Ayçiçek Yağı, Salça, Soya Sosu, Barbekü Sosu, Acı Sos, Ketçap)
  'ayçiçek yağı': 'sunflower oil',
  'mısır yağı': 'corn oil',
  'hindistan cevizi yağı': 'coconut oil',
  'domates salçası': 'tomato paste',
  'biber salçası': 'red pepper paste',
  salça: 'tomato paste',
  'soya sosu': 'soy sauce',
  'barbekü sosu': 'barbecue sauce',
  'acı sos': 'hot sauce',
  'chipotle sos': 'chipotle sauce',
  ketçap: 'ketchup',
  mayonez: 'mayonnaise',
  hardal: 'mustard',
  sirke: 'vinegar',
  'nar ekşisi': 'pomegranate molasses',
  sos: 'sauce',
  tahin: 'tahini',
  pekmez: 'grape molasses',
  humus: 'hummus',

  // Jams, sweets & snacks (diary: Ayva Reçeli, Lokum)
  'ayva reçeli': 'quince jam',
  'çilek reçeli': 'strawberry jam',
  'vişne reçeli': 'cherry jam',
  'kayısı reçeli': 'apricot jam',
  reçel: 'fruit jam',
  ayva: 'quince',
  lokum: 'turkish delight',
  helva: 'halva',
  baklava: 'baklava',
  künefe: 'kunefe',

  // Fruits & nuts
  portakal: 'orange',
  mandalina: 'tangerine',
  armut: 'pear',
  üzüm: 'grapes',
  karpuz: 'watermelon',
  kavun: 'melon',
  şeftali: 'peach',
  kayısı: 'apricot',
  kiraz: 'cherry',
  vişne: 'sour cherry',
  nar: 'pomegranate',
  kivi: 'kiwi',
  hurma: 'dates',
  incir: 'fig',
  'kuru üzüm': 'raisins',
  'kuru kayısı': 'dried apricots',
  'kuru incir': 'dried figs',
  kaju: 'cashews',

  // Drinks & misc (diary: Limonata, Şalgam Suyu, Suşi)
  limonata: 'lemonade',
  'şalgam suyu': 'turnip juice',
  şalgam: 'turnip juice',
  'portakallı oralet': 'orange drink mix',
  suşi: 'sushi',
  dürüm: 'wrap',
  'protein tozu': 'whey protein powder',
  'whey protein': 'whey protein',
  'türk kahvesi': 'turkish coffee',
  'filtre kahve': 'brewed coffee',
  kahve: 'coffee',
  çay: 'black tea',
  'maden suyu': 'sparkling mineral water',
  su: 'water',

  // Modifiers & qualifiers
  kaymaksız: 'nonfat',
  yağsız: 'fat free',
  'yarım yağlı': 'low fat',
  'tam yağlı': 'whole',
  laktozsuz: 'lactose free',
  şekersiz: 'sugar free',
  dondurulmuş: 'frozen',
  taze: 'fresh',
  sade: 'plain',
  çilekli: 'strawberry',
  çilek: 'strawberry',
  muzlu: 'banana',
  vanilyalı: 'vanilla',
  portakallı: 'orange',
  sarımsaklı: 'garlic',
  salçalı: 'tomato sauce',
  soslu: 'with sauce',
  tohum: 'seeds',
  tohumu: 'seeds',
  sote: 'sauteed',
  buharda: 'steamed',
  tavada: 'pan fried',
  fırında: 'baked',
  'orta boy': 'medium',
  'büyük boy': 'large',
  'küçük boy': 'small',
  'normal dilim': 'regular',
};

const TURKISH_SEARCH_STOP_WORDS = new Set<string>([
  've',
  'veya',
  'ile',
  'ya',
  'da',
  'de',
  'bir',
  'icin',
]);

/**
 * Dish names or phrases that contain a word identical to a Turkish brand name
 * (e.g. "Yayla çorbası" is soup, not brand "Yayla"; "Tavuk göğüs eti" is meat, not brand "Eti").
 */
const BRAND_NAME_DISH_EXCEPTIONS: ReadonlyArray<{ brand: string; pattern: RegExp }> = [
  { brand: 'yayla', pattern: /\byayla\s+corba/i },
  {
    brand: 'eti',
    pattern:
      /\b(tavuk|pilic|hindi|dana|kuzu|koyun|balik|gogus|but|bonfile|antrikot|kusbasi|kiyma|kirmizi|beyaz)\s+eti\b/i,
  },
  { brand: 'tat', pattern: /\btatli\b/i },
  { brand: 'sek', pattern: /\bseker/i },
];

export interface NormalizeSearchQueryOptions {
  /** Extra Turkish -> English aliases merged on top of `CURATED_TURKISH_FOOD_ALIASES`. */
  extraAliases?: Record<string, string>;
  /** Override base alias map completely if provided. */
  baseAliases?: Record<string, string>;
}

export interface NormalizedSearchQuery {
  /** Original raw input trimmed. */
  rawQuery: string;
  /** Query with leading/trailing quantity expressions removed (e.g. "200 g domatesler" -> "domatesler"). */
  cleanedTurkishQuery: string;
  /** Diacritic-folded lowercase Turkish query. */
  foldedTurkishQuery: string;
  /** Folded Turkish query with plural/possessive suffixes stripped on each token. */
  stemmedTurkishQuery: string;
  /** Normalised English query (preserving detected brand if present; equals cleanedTurkishQuery if no alias fired). */
  englishQuery: string;
  /** Normalised English query with known Turkish retail brand stripped for generic fallback. */
  brandStrippedEnglishQuery: string;
  /** Raw Turkish query with known brand stripped (if brand was present). */
  brandStrippedTurkishQuery: string;
  /** Detected known brand, or null for generic queries. */
  matchedBrand: string | null;
  /** Aliases that matched during translation. */
  matchedAliases: Array<{ tr: string; en: string }>;
  /** True when the English translation differs from the folded Turkish query. */
  wasTranslated: boolean;
  /** True when the entire query is just a known brand name (e.g. "pınar", "sütaş"). */
  isStandaloneBrandQuery: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface CompiledAliasIndex {
  multiWord: Array<{ foldedKey: string; tr: string; en: string }>;
  singleFolded: Map<string, { tr: string; en: string }>;
}

function compileAliasIndex(aliases: Record<string, string>): CompiledAliasIndex {
  const multiWord: Array<{ foldedKey: string; tr: string; en: string }> = [];
  const singleFolded = new Map<string, { tr: string; en: string }>();
  const seenMulti = new Set<string>();

  for (const [rawKey, rawTarget] of Object.entries(aliases)) {
    const tr = normalizeTurkishSearchLower(rawKey);
    const en = String(rawTarget ?? '').trim();
    if (!tr || !en) continue;

    const foldedKey = foldTurkishSearchText(tr);
    if (!foldedKey) continue;

    if (foldedKey.includes(' ')) {
      if (!seenMulti.has(foldedKey)) {
        seenMulti.add(foldedKey);
        multiWord.push({ foldedKey, tr, en });
      }
    } else {
      singleFolded.set(foldedKey, { tr, en });
    }
  }

  multiWord.sort((a, b) => b.foldedKey.length - a.foldedKey.length);
  return { multiWord, singleFolded };
}

const DEFAULT_COMPILED_ALIASES = compileAliasIndex(CURATED_TURKISH_FOOD_ALIASES);

function detectSearchBrand(cleanedQuery: string): string | null {
  const folded = foldTurkishSearchText(cleanedQuery);
  const { matchedBrand } = classifyBrand(cleanedQuery, cleanedQuery);
  if (!matchedBrand) return null;

  const foldedBrand = foldTurkishSearchText(matchedBrand);
  for (const exc of BRAND_NAME_DISH_EXCEPTIONS) {
    if (exc.brand === foldedBrand && exc.pattern.test(folded)) {
      return null;
    }
  }
  return matchedBrand;
}

/**
 * Removes a detected brand phrase from a query string cleanly.
 */
export function stripBrandFromQuery(query: string, brand: string | null): string {
  if (!brand) return query.trim();
  const brandTokens = foldTurkishSearchText(brand)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (brandTokens.length === 0) return query.trim();

  const rawTokens = query.trim().split(/\s+/).filter(Boolean);
  const foldedTokens = rawTokens.map(t =>
    foldTurkishSearchText(t).replace(/[^a-z0-9]/g, '')
  );

  const keep = new Array<boolean>(rawTokens.length).fill(true);
  for (let i = 0; i <= foldedTokens.length - brandTokens.length; i++) {
    let matches = true;
    for (let j = 0; j < brandTokens.length; j++) {
      if (foldedTokens[i + j] !== brandTokens[j]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      for (let j = 0; j < brandTokens.length; j++) {
        keep[i + j] = false;
      }
    }
  }

  return rawTokens
    .filter((_, idx) => keep[idx])
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isStandaloneBrand(cleanedQuery: string, matchedBrand: string | null): boolean {
  if (!matchedBrand) return false;
  const remainder = stripBrandFromQuery(cleanedQuery, matchedBrand);
  return remainder.length === 0;
}

function translateTurkishPhrase(
  text: string,
  index: CompiledAliasIndex,
  brandTokensFolded: Set<string>
): { translated: string; matchedAliases: Array<{ tr: string; en: string }> } {
  const folded = foldTurkishSearchText(text)
    .replace(/[,/()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!folded) return { translated: '', matchedAliases: [] };

  const matchedAliases: Array<{ tr: string; en: string }> = [];
  const placeholders: string[] = [];
  let working = folded;

  // Step 1: Multi-word phrases longest-first with placeholder protection
  for (const entry of index.multiWord) {
    const re = new RegExp(
      `(^|[^a-z0-9])${escapeRegExp(entry.foldedKey)}(?=$|[^a-z0-9])`,
      'g'
    );
    const next = working.replace(re, (_m, prefix: string) => {
      const idx = placeholders.length;
      placeholders.push(entry.en);
      matchedAliases.push({ tr: entry.tr, en: entry.en });
      return `${prefix}__PH${idx}__`;
    });
    working = next;
  }

  // Step 2: Token-by-token translation with stem fallback
  const tokens = working.split(/\s+/).filter(Boolean);
  const outTokens: string[] = [];

  for (const rawTok of tokens) {
    const phMatch = /^__PH(\d+)__$/.exec(rawTok);
    if (phMatch) {
      outTokens.push(placeholders[Number(phMatch[1])]);
      continue;
    }

    const cleanTok = rawTok.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (!cleanTok) continue;

    if (TURKISH_SEARCH_STOP_WORDS.has(cleanTok)) {
      continue;
    }

    if (brandTokensFolded.has(cleanTok)) {
      outTokens.push(cleanTok);
      continue;
    }

    const exactHit = index.singleFolded.get(cleanTok);
    if (exactHit) {
      outTokens.push(exactHit.en);
      matchedAliases.push({ tr: exactHit.tr, en: exactHit.en });
      continue;
    }

    let stemmedHit: { tr: string; en: string } | null = null;
    for (const stem of generateTurkishStemCandidates(cleanTok)) {
      const hit = index.singleFolded.get(stem);
      if (hit) {
        stemmedHit = hit;
        break;
      }
    }

    if (stemmedHit) {
      outTokens.push(stemmedHit.en);
      matchedAliases.push({ tr: `${cleanTok}->${stemmedHit.tr}`, en: stemmedHit.en });
      continue;
    }

    outTokens.push(cleanTok);
  }

  // Step 3: Deduplicate adjacent repeated words
  const flatWords = outTokens.join(' ').split(/\s+/).filter(Boolean);
  const deduped: string[] = [];
  for (const word of flatWords) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== word) {
      deduped.push(word);
    }
  }

  return {
    translated: deduped.join(' ').trim(),
    matchedAliases,
  };
}

/**
 * Strips leading/trailing weight or count expressions if the caller passed a
 * clause like `"200 g tavuk göğsü"` directly into search.
 */
function stripQuantityExpressions(rawQuery: string): string {
  const trimmed = String(rawQuery ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  const parsed = parseFoodClause(trimmed);
  if (parsed.foodName && (parsed.grams !== null || parsed.count !== null)) {
    return parsed.foodName;
  }
  return trimmed;
}

/**
 * Full Turkish -> English search normalisation pipeline.
 * Produces clean folded Turkish, stemmed Turkish, translated English, and
 * brand-stripped generic English query variants for downstream augmentation.
 */
export function normalizeSearchQuery(
  rawQuery: string,
  options: NormalizeSearchQueryOptions = {}
): NormalizedSearchQuery {
  const trimmed = String(rawQuery ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return {
      rawQuery: '',
      cleanedTurkishQuery: '',
      foldedTurkishQuery: '',
      stemmedTurkishQuery: '',
      englishQuery: '',
      brandStrippedEnglishQuery: '',
      brandStrippedTurkishQuery: '',
      matchedBrand: null,
      matchedAliases: [],
      wasTranslated: false,
      isStandaloneBrandQuery: false,
    };
  }

  const index =
    options.baseAliases || options.extraAliases
      ? compileAliasIndex({
          ...(options.baseAliases ?? CURATED_TURKISH_FOOD_ALIASES),
          ...(options.extraAliases ?? {}),
        })
      : DEFAULT_COMPILED_ALIASES;

  const cleanedTurkishQuery = stripQuantityExpressions(trimmed);
  const foldedTurkishQuery = foldTurkishSearchText(cleanedTurkishQuery);
  const stemmedTurkishQuery = cleanedTurkishQuery
    .split(/\s+/)
    .map(tok => stripTurkishSuffixes(tok))
    .filter(Boolean)
    .join(' ');

  const matchedBrand = detectSearchBrand(cleanedTurkishQuery);
  const brandTokensFolded = new Set<string>(
    matchedBrand
      ? foldTurkishSearchText(matchedBrand)
          .split(/[^a-z0-9]+/)
          .filter(Boolean)
      : []
  );

  const brandStrippedTurkishQuery = stripBrandFromQuery(
    cleanedTurkishQuery,
    matchedBrand
  );
  const standaloneBrand = isStandaloneBrand(cleanedTurkishQuery, matchedBrand);

  const fullTranslation = translateTurkishPhrase(
    cleanedTurkishQuery,
    index,
    brandTokensFolded
  );

  const genericTranslation = matchedBrand
    ? translateTurkishPhrase(brandStrippedTurkishQuery, index, new Set())
    : fullTranslation;

  const wasTranslated =
    fullTranslation.matchedAliases.length > 0 &&
    foldTurkishSearchText(fullTranslation.translated) !== foldedTurkishQuery;

  // Preserve raw Turkish expression when no English alias matched so untranslated
  // brands (e.g. "Pınar", "Sütaş") are not silently mutated into unrelated ASCII words.
  const englishQuery = wasTranslated
    ? fullTranslation.translated
    : cleanedTurkishQuery;

  const brandStrippedEnglishQuery = matchedBrand
    ? genericTranslation.matchedAliases.length > 0
      ? genericTranslation.translated
      : brandStrippedTurkishQuery
    : englishQuery;

  return {
    rawQuery: trimmed,
    cleanedTurkishQuery,
    foldedTurkishQuery,
    stemmedTurkishQuery,
    englishQuery,
    brandStrippedEnglishQuery,
    brandStrippedTurkishQuery,
    matchedBrand,
    matchedAliases: fullTranslation.matchedAliases,
    wasTranslated,
    isStandaloneBrandQuery: standaloneBrand,
  };
}

/**
 * Checks whether a raw query matches a known brand (exported helper for negative brand caching).
 */
export function isKnownBrandName(name: string): boolean {
  const folded = foldTurkishSearchText(name);
  if (!folded) return false;
  return KNOWN_BRANDS.some(b => foldTurkishSearchText(b) === folded);
}
