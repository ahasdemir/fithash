import { AppLanguage, LanguagePreference } from './types';
import {
  getLocaleTag,
  normalizeLanguagePreference,
  resolveLanguagePreference,
} from './locale';

type LanguageListener = (language: AppLanguage, preference: LanguagePreference) => void;

let currentPreference: LanguagePreference = 'system';
let currentLanguage: AppLanguage = resolveLanguagePreference('system');
const listeners = new Set<LanguageListener>();

const notifyListeners = () => {
  listeners.forEach(listener => listener(currentLanguage, currentPreference));
};

export const getLanguagePreference = (): LanguagePreference => currentPreference;

export const getLanguage = (): AppLanguage => currentLanguage;

export const isTurkishLanguage = (): boolean => currentLanguage === 'tr';

export const getActiveLocaleTag = (): string => getLocaleTag(currentLanguage);

export const setLanguagePreference = (preference: LanguagePreference): AppLanguage => {
  const normalized = normalizeLanguagePreference(preference);
  const nextLanguage = resolveLanguagePreference(normalized);
  const changed = normalized !== currentPreference || nextLanguage !== currentLanguage;
  currentPreference = normalized;
  currentLanguage = nextLanguage;
  if (changed) {
    notifyListeners();
  }
  return currentLanguage;
};

/**
 * Re-evaluates the system locale when the user preference is `'system'`.
 * Useful when the app returns to foreground after an OS language change.
 */
export const refreshSystemLanguage = (): AppLanguage => {
  if (currentPreference !== 'system') {
    return currentLanguage;
  }
  const nextLanguage = resolveLanguagePreference('system');
  if (nextLanguage !== currentLanguage) {
    currentLanguage = nextLanguage;
    notifyListeners();
  }
  return currentLanguage;
};

export const subscribeLanguage = (listener: LanguageListener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Picks the localized value for the active language (or an explicit override).
 * Keeps both Turkish and English variants co-located and type-checked.
 */
export const pick = <T,>(trValue: T, enValue: T, lang?: AppLanguage): T =>
  (lang ?? currentLanguage) === 'tr' ? trValue : enValue;

export const formatLocaleNumber = (
  value: number,
  options?: Intl.NumberFormatOptions,
  lang?: AppLanguage
): string => value.toLocaleString(getLocaleTag(lang ?? currentLanguage), options);
