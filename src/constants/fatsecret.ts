/**
 * FatSecret proxy configuration constants.
 *
 * SECURITY: No FatSecret consumer key, consumer secret, or OAuth tokens may
 * ever live in this app. All authenticated requests go through the FitHash
 * proxy server (see docs/fatsecret-proxy.md).
 *
 * Runtime connection settings in `src/services/settings/nutritionConnection.ts`
 * take precedence over the `EXPO_PUBLIC_*` dev-build fallbacks below.
 */

/**
 * Reads `EXPO_PUBLIC_FATSECRET_PROXY_URL` dynamically (still inlined by Expo
 * at build time when configured for dev builds). Returns empty string if unset.
 */
export function getEnvFatSecretProxyUrl(): string {
  const raw =
    typeof process !== 'undefined' && process.env
      ? process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL
      : undefined;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Reads `EXPO_PUBLIC_FATSECRET_PROXY_API_KEY` dynamically (dev-build fallback).
 * Returns empty string if unset.
 */
export function getEnvFatSecretProxyApiKey(): string {
  const raw =
    typeof process !== 'undefined' && process.env
      ? process.env.EXPO_PUBLIC_FATSECRET_PROXY_API_KEY
      : undefined;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Build-time fallback base URL for the FatSecret proxy service (empty if unset).
 * Prefer `resolveNutritionConnection()` for runtime-configurable access.
 */
export const FATSECRET_PROXY_BASE_URL = getEnvFatSecretProxyUrl().replace(/\/+$/, '');

/** Optional build-time fallback Bearer API key for authenticating against the FitHash nutrition proxy. */
export const FATSECRET_PROXY_API_KEY = getEnvFatSecretProxyApiKey();

export const FATSECRET_DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Write timeout (`POST /log`) strictly exceeds the proxy's worst-case two-hop
 * upstream budget (2 × 10 s + overhead) to prevent client/proxy timeout inversion.
 */
export const FATSECRET_WRITE_TIMEOUT_MS = 28_000;

/**
 * Default local calendar timezone used for FatSecret epoch-day calculations.
 * FatSecret diary dates are local calendar days, never UTC.
 */
export const FATSECRET_TIMEZONE = 'Europe/Istanbul';

/**
 * Unified Turkish-to-English food alias map (merged from default client aliases
 * and the evaluated Turkish diary alias table).
 * FatSecret's food database indexes English entries far more reliably than
 * Turkish names; callers can extend or override this map via client config.
 */
export const DEFAULT_TURKISH_FOOD_ALIASES: Record<string, string> = {
  // Multi-word meats & proteins
  'tavuk göğsü': 'chicken breast',
  'piliç göğsü': 'chicken breast',
  'tavuk but': 'chicken thigh',
  'tavuk kanat': 'chicken wings',
  'tavuk döner': 'chicken doner kebab',
  'et döner': 'beef doner kebab',
  'moğol işi tavuk': 'mongolian chicken',
  'hindi göğsü': 'turkey breast',
  'dana kıyma': 'ground beef',
  'dana biftek': 'beef steak',
  'ton balığı': 'tuna',
  'hamsi tava': 'fried anchovy',
  'yumurta beyazı': 'egg white',
  'haşlanmış yumurta': 'boiled egg',
  'sahanda yumurta': 'fried egg',

  // Multi-word grains, carbs & legumes
  'yulaf ezmesi': 'rolled oats',
  'pirinç pilavı': 'white rice pilaf',
  'bulgur pilavı': 'bulgur pilaf',
  'basmati pirinç': 'basmati rice',
  'tam buğday makarna': 'whole wheat pasta',
  'tam buğday ekmeği': 'whole wheat bread',
  'kepek ekmeği': 'wheat bran bread',
  'tatlı patates': 'sweet potato',
  'patates kızartması': 'french fries',
  'haşlanmış patates': 'boiled potato',
  'haşlanmış nohut': 'boiled chickpeas',
  'mercimek çorbası': 'lentil soup',
  'kırmızı mercimek': 'red lentils',
  'yeşil mercimek': 'green lentils',
  'kuru fasulye': 'white beans',
  'sarı leblebi': 'roasted chickpeas',

  // Multi-word dairy
  'süzme yoğurt': 'greek yogurt',
  'ev yapımı yoğurt': 'plain yogurt',
  'protein süt': 'protein milk',
  'lor peyniri': 'cottage cheese',
  'beyaz peynir': 'feta cheese',
  'kaşar peyniri': 'cheddar cheese',

  // Multi-word nuts, snacks & sweets
  'fıstık ezmesi': 'peanut butter',
  'yer fıstığı': 'peanuts',
  'antep fıstığı': 'pistachios',
  'yaban mersini': 'blueberry',
  'bitter çikolata': 'dark chocolate',
  'sütlü çikolata': 'milk chocolate',
  'çikolatalı gofret': 'chocolate wafer',
  'mısır cipsi': 'corn chips',

  // Multi-word culinary descriptors
  'unlu veya ekmekli': 'breaded',
  'meksika usulü': 'mexican style',
  'ev yapımı': 'homemade',

  // Single-word proteins
  tavuk: 'chicken',
  piliç: 'chicken',
  göğüs: 'breast',
  kıyma: 'ground beef',
  köfte: 'beef meatball',
  döner: 'doner kebab',
  balık: 'fish',
  somon: 'salmon',
  hamsi: 'anchovy',
  mezgit: 'whiting fish',
  yumurta: 'egg',

  // Single-word grains & carbs
  yulaf: 'oats',
  pirinç: 'white rice',
  pilav: 'cooked white rice',
  bulgur: 'bulgur',
  makarna: 'pasta',
  ekmek: 'bread',
  simit: 'sesame bagel',
  tortilla: 'tortilla',
  patates: 'potato',
  mercimek: 'lentils',
  nohut: 'chickpeas',
  leblebi: 'roasted chickpeas',

  // Single-word dairy
  yoğurt: 'yogurt',
  ayran: 'ayran yogurt drink',
  süt: 'milk',
  peynir: 'cheese',
  kaşar: 'cheddar cheese',

  // Single-word fruits, vegetables & fats
  muz: 'banana',
  elma: 'apple',
  çilek: 'strawberry',
  avokado: 'avocado',
  badem: 'almonds',
  ceviz: 'walnuts',
  fındık: 'hazelnuts',
  fıstık: 'peanuts',
  ayçekirdeği: 'sunflower seeds',
  zeytin: 'olives',
  zeytinyağı: 'olive oil',
  tereyağı: 'butter',
  bal: 'honey',
  brokoli: 'broccoli',
  ıspanak: 'spinach',
  domates: 'tomato',
  salatalık: 'cucumber',
  biber: 'pepper',
  çorba: 'soup',
  salata: 'salad',

  // Snacks & drinks
  çikolata: 'chocolate',
  cips: 'potato chips',
  bisküvi: 'biscuit',
  kola: 'cola',
  bira: 'beer',

  // Cooking adjectives
  kızarmış: 'fried',
  haşlanmış: 'boiled',
  ızgara: 'grilled',
  fırın: 'baked',
  pişmiş: 'cooked',
  çiğ: 'raw',
  ekmekli: 'breaded',
  unlu: 'floured',
  kavrulmuş: 'roasted',
  kepekli: 'whole wheat',
  kakaolu: 'chocolate',
  peynirli: 'cheese',
  kabuklu: 'in shell',
};
