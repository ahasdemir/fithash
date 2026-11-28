/**
 * FatSecret proxy configuration constants.
 *
 * SECURITY: No FatSecret consumer key, consumer secret, or OAuth tokens may
 * ever live in this app. All authenticated requests go through the FitHash
 * proxy server (see docs/fatsecret-proxy.md).
 */

const rawEnvProxyUrl =
  typeof process !== 'undefined' && process.env
    ? process.env.EXPO_PUBLIC_FATSECRET_PROXY_URL
    : undefined;

/**
 * Base URL for the FatSecret proxy service.
 * Override at build/runtime with EXPO_PUBLIC_FATSECRET_PROXY_URL.
 */
export const FATSECRET_PROXY_BASE_URL = (
  rawEnvProxyUrl?.trim() || 'http://localhost:8787'
).replace(/\/+$/, '');

export const FATSECRET_DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Default local calendar timezone used for FatSecret epoch-day calculations.
 * FatSecret diary dates are local calendar days, never UTC.
 */
export const FATSECRET_TIMEZONE = 'Europe/Istanbul';

/**
 * Default Turkish-to-English food alias map.
 * FatSecret's food database indexes English entries far more reliably than
 * Turkish names; callers can extend or override this map via client config.
 */
export const DEFAULT_TURKISH_FOOD_ALIASES: Record<string, string> = {
  'tavuk göğsü': 'chicken breast',
  'tavuk but': 'chicken thigh',
  'hindi göğsü': 'turkey breast',
  'dana kıyma': 'ground beef',
  'kıyma': 'ground beef',
  'dana biftek': 'beef steak',
  'köfte': 'beef meatball',
  'somon': 'salmon',
  'ton balığı': 'tuna',
  'yumurta': 'egg',
  'yumurta beyazı': 'egg white',
  'haşlanmış yumurta': 'boiled egg',
  'yulaf': 'oats',
  'yulaf ezmesi': 'rolled oats',
  'pirinç': 'white rice',
  'pilav': 'cooked white rice',
  'basmati pirinç': 'basmati rice',
  'bulgur': 'bulgur',
  'makarna': 'pasta',
  'tam buğday makarna': 'whole wheat pasta',
  'ekmek': 'bread',
  'tam buğday ekmeği': 'whole wheat bread',
  'patates': 'potato',
  'tatlı patates': 'sweet potato',
  'yoğurt': 'yogurt',
  'süzme yoğurt': 'greek yogurt',
  'ayran': 'ayran yogurt drink',
  'süt': 'milk',
  'peynir': 'cheese',
  'lor peyniri': 'cottage cheese',
  'beyaz peynir': 'feta cheese',
  'kaşar peyniri': 'cheddar cheese',
  'kaşar': 'cheddar cheese',
  'muz': 'banana',
  'elma': 'apple',
  'çilek': 'strawberry',
  'yaban mersini': 'blueberry',
  'avokado': 'avocado',
  'badem': 'almonds',
  'ceviz': 'walnuts',
  'fındık': 'hazelnuts',
  'fıstık ezmesi': 'peanut butter',
  'zeytinyağı': 'olive oil',
  'tereyağı': 'butter',
  'bal': 'honey',
  'mercimek': 'lentils',
  'kırmızı mercimek': 'red lentils',
  'nohut': 'chickpeas',
  'kuru fasulye': 'white beans',
  'brokoli': 'broccoli',
  'ıspanak': 'spinach',
  'domates': 'tomato',
  'salatalık': 'cucumber',
};
