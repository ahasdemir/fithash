import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { AppState, NativeModules, Platform } from 'react-native';
import { AppLanguage, LanguagePreference } from './types';
import {
  getLocaleTag,
  registerNativeLocaleDetector,
  resolveLanguagePreference,
} from './locale';
import {
  getLanguage,
  getLanguagePreference,
  pick,
  refreshSystemLanguage,
  setLanguagePreference,
  subscribeLanguage,
} from './core';

// Register React Native native locale detection on Android / iOS immediately.
registerNativeLocaleDetector(() => {
  if (Platform.OS === 'ios') {
    const settings = NativeModules?.SettingsManager?.settings;
    const appleLocale = settings?.AppleLocale;
    if (typeof appleLocale === 'string' && appleLocale.trim().length > 0) {
      return appleLocale;
    }
    const appleLanguages = settings?.AppleLanguages;
    if (Array.isArray(appleLanguages) && typeof appleLanguages[0] === 'string') {
      return appleLanguages[0];
    }
  }
  if (Platform.OS === 'android') {
    const androidLocale = NativeModules?.I18nManager?.localeIdentifier;
    if (typeof androidLocale === 'string' && androidLocale.trim().length > 0) {
      return androidLocale;
    }
  }
  return undefined;
});

// Re-evaluate initial system language now that the native detector is registered.
refreshSystemLanguage();

export interface I18nContextValue {
  language: AppLanguage;
  preference: LanguagePreference;
  locale: string;
  isTurkish: boolean;
  setPreference: (preference: LanguagePreference) => void;
  pick: <T>(trValue: T, enValue: T) => T;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{
  initialPreference?: LanguagePreference;
  onPreferenceChange?: (preference: LanguagePreference) => void;
  children: React.ReactNode;
}> = ({ initialPreference, onPreferenceChange, children }) => {
  const [state, setState] = useState<{ language: AppLanguage; preference: LanguagePreference }>(
    () => ({
      language: getLanguage(),
      preference: getLanguagePreference(),
    })
  );

  useEffect(() => {
    if (initialPreference && initialPreference !== getLanguagePreference()) {
      setLanguagePreference(initialPreference);
    }
    setState({
      language: getLanguage(),
      preference: getLanguagePreference(),
    });
    const unsubscribe = subscribeLanguage((language, preference) => {
      setState({ language, preference });
    });
    return unsubscribe;
  }, [initialPreference]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        refreshSystemLanguage();
      }
    });
    return () => sub.remove();
  }, []);

  const handleSetPreference = useCallback(
    (nextPref: LanguagePreference) => {
      setLanguagePreference(nextPref);
      if (onPreferenceChange) {
        onPreferenceChange(nextPref);
      }
    },
    [onPreferenceChange]
  );

  const boundPick = useCallback(
    <T,>(trValue: T, enValue: T): T => pick(trValue, enValue, state.language),
    [state.language]
  );

  return React.createElement(
    I18nContext.Provider,
    {
      value: {
        language: state.language,
        preference: state.preference,
        locale: getLocaleTag(state.language),
        isTurkish: state.language === 'tr',
        setPreference: handleSetPreference,
        pick: boundPick,
      },
    },
    children
  );
};

export const useI18n = (): I18nContextValue => {
  const ctx = useContext(I18nContext);
  const [state, setState] = useState<{ language: AppLanguage; preference: LanguagePreference }>(
    () => ({
      language: getLanguage(),
      preference: getLanguagePreference(),
    })
  );

  useEffect(() => {
    if (ctx) return;
    const currentLang = getLanguage();
    const currentPref = getLanguagePreference();
    if (state.language !== currentLang || state.preference !== currentPref) {
      setState({ language: currentLang, preference: currentPref });
    }
    return subscribeLanguage((language, preference) => {
      setState({ language, preference });
    });
  }, [ctx]);

  const setPreference = useCallback((nextPref: LanguagePreference) => {
    setLanguagePreference(nextPref);
  }, []);

  const boundPick = useCallback(
    <T,>(trValue: T, enValue: T): T => pick(trValue, enValue, state.language),
    [state.language]
  );

  if (ctx) {
    return ctx;
  }

  return {
    language: state.language,
    preference: state.preference,
    locale: getLocaleTag(state.language),
    isTurkish: state.language === 'tr',
    setPreference,
    pick: boundPick,
  };
};

export const getResolvedSystemLanguage = (): AppLanguage => resolveLanguagePreference('system');

export * from './types';
export * from './locale';
export * from './core';
export * from './domain';
