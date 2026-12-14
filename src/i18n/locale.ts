import { AppLanguage, LanguagePreference } from './types';

type LocaleDetector = () => string | undefined | null;

let nativeLocaleDetector: LocaleDetector | null = null;

/**
 * Registers a platform-specific system locale detector (e.g. from React Native
 * NativeModules) without forcing a static `react-native` import in pure Node tests.
 */
export const registerNativeLocaleDetector = (detector: LocaleDetector | null): void => {
  nativeLocaleDetector = detector;
};

/**
 * Best-effort detection of the device / browser / runtime system locale.
 * Works across Android, iOS, Web, and Node without requiring extra native modules.
 */
export const detectSystemLocale = (): string | undefined => {
  if (nativeLocaleDetector) {
    try {
      const nativeLocale = nativeLocaleDetector();
      if (typeof nativeLocale === 'string' && nativeLocale.trim().length > 0) {
        return nativeLocale.trim();
      }
    } catch {
      // Fall through to standard runtime APIs.
    }
  }

  try {
    if (typeof navigator !== 'undefined') {
      const navLang =
        (Array.isArray(navigator.languages) && navigator.languages.find(Boolean)) ||
        navigator.language;
      if (typeof navLang === 'string' && navLang.trim().length > 0) {
        return navLang.trim();
      }
    }
  } catch {
    // Ignore environments with restricted navigator access.
  }

  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
      if (typeof intlLocale === 'string' && intlLocale.trim().length > 0) {
        return intlLocale.trim();
      }
    }
  } catch {
    // Ignore Intl errors.
  }

  try {
    if (typeof process !== 'undefined' && process.env) {
      const envLocale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
      if (typeof envLocale === 'string' && envLocale.trim().length > 0) {
        return envLocale.trim();
      }
    }
  } catch {
    // Ignore process env errors.
  }

  return undefined;
};

/**
 * Maps an arbitrary BCP-47 or POSIX locale tag (e.g. `tr-TR`, `tr_TR.UTF-8`, `en-US`, `de-DE`)
 * to a supported app language (`'tr' | 'en'`).
 * Turkish locales resolve to `'tr'`; all other locales fall back to `'en'`.
 */
export const resolveLocaleToLanguage = (locale?: string | null): AppLanguage => {
  if (!locale || typeof locale !== 'string') return 'en';
  const normalized = locale.trim().toLowerCase();
  if (!normalized) return 'en';
  const primarySubtag = normalized.split(/[-_.@]/)[0];
  return primarySubtag === 'tr' ? 'tr' : 'en';
};

export const normalizeLanguagePreference = (value: unknown): LanguagePreference => {
  if (value === 'tr' || value === 'en' || value === 'system') {
    return value;
  }
  return 'system';
};

export const resolveLanguagePreference = (
  preference?: LanguagePreference | null,
  overrideSystemLocale?: string | null
): AppLanguage => {
  if (preference === 'tr' || preference === 'en') {
    return preference;
  }
  const systemLocale =
    overrideSystemLocale !== undefined ? overrideSystemLocale : detectSystemLocale();
  return resolveLocaleToLanguage(systemLocale);
};

export const getLocaleTag = (language: AppLanguage): string =>
  language === 'tr' ? 'tr-TR' : 'en-US';
