import { describe, it, expect, afterEach } from 'vitest';
import {
  registerNativeLocaleDetector,
  resolveLocaleToLanguage,
  resolveLanguagePreference,
  normalizeLanguagePreference,
  getLocaleTag,
} from '../src/i18n/locale';
import {
  getLanguage,
  getLanguagePreference,
  getActiveLocaleTag,
  setLanguagePreference,
  refreshSystemLanguage,
  subscribeLanguage,
  pick,
} from '../src/i18n/core';
import {
  translateCategory,
  translateEquipment,
  translateSubMuscle,
  translateMealType,
  translateExerciseName,
  translateTargetMuscle,
  getMonthsShort,
  getWeekdaysShortMonFirst,
} from '../src/i18n/domain';
import { DEFAULT_SETTINGS, getAppSettings, saveAppSettings } from '../src/services/settings';
import { formatDayMonth, formatDayMonthWeekday } from '../src/utils/turkishDate';
import { buildWeekPulse } from '../src/utils/nextWorkout';
import { buildFreestyleSession } from '../src/utils/sessionBuilder';
import { describeDayStepperLabel } from '../src/services/fatsecret/date';
import { deriveDiaryViewState } from '../src/services/fatsecret/nutritionViewState';
import { validateNutritionConnectionInput } from '../src/services/settings/nutritionConnection';
import { getConfirmPrimaryCta } from '../src/services/fatsecret/confirmFlow';
import { mapFatSecretErrorToTurkish } from '../src/services/fatsecret/logQueue';
import { FatSecretClientError } from '../src/services/fatsecret/client';
import { CUSTOM_FOOD_UI_COPY } from '../src/services/fatsecret/searchCustomFoods';
import { deriveFoodQualifier } from '../src/services/fatsecret/resolver';
import { getWeekdayShortLabels } from '../src/services/fatsecret/detailedAnalytics';
import { getHypertrophyRepBracket } from '../src/services/progressionEngine';
import { getFatSecretAuthInvalidMessage } from '../src/services/fatsecret/oauth1';

afterEach(() => {
  registerNativeLocaleDetector(null);
  setLanguagePreference('tr');
});

describe('i18n locale detection & resolution', () => {
  it('resolves Turkish locale variants to tr', () => {
    expect(resolveLocaleToLanguage('tr')).toBe('tr');
    expect(resolveLocaleToLanguage('tr-TR')).toBe('tr');
    expect(resolveLocaleToLanguage('tr_TR')).toBe('tr');
    expect(resolveLocaleToLanguage('tr_TR.UTF-8')).toBe('tr');
    expect(resolveLocaleToLanguage('TR-CY')).toBe('tr');
  });

  it('resolves English and non-Turkish locales to en', () => {
    expect(resolveLocaleToLanguage('en')).toBe('en');
    expect(resolveLocaleToLanguage('en-US')).toBe('en');
    expect(resolveLocaleToLanguage('en_GB')).toBe('en');
    expect(resolveLocaleToLanguage('de-DE')).toBe('en');
    expect(resolveLocaleToLanguage('fr-FR')).toBe('en');
    expect(resolveLocaleToLanguage('')).toBe('en');
    expect(resolveLocaleToLanguage(undefined)).toBe('en');
    expect(resolveLocaleToLanguage(null)).toBe('en');
  });

  it('normalizes unknown preference values safely to system', () => {
    expect(normalizeLanguagePreference('system')).toBe('system');
    expect(normalizeLanguagePreference('tr')).toBe('tr');
    expect(normalizeLanguagePreference('en')).toBe('en');
    expect(normalizeLanguagePreference('fr')).toBe('system');
    expect(normalizeLanguagePreference(undefined)).toBe('system');
  });

  it('resolves preference using explicit override or system locale', () => {
    expect(resolveLanguagePreference('tr', 'en-US')).toBe('tr');
    expect(resolveLanguagePreference('en', 'tr-TR')).toBe('en');
    expect(resolveLanguagePreference('system', 'tr-TR')).toBe('tr');
    expect(resolveLanguagePreference('system', 'en-US')).toBe('en');
    expect(resolveLanguagePreference(undefined, 'tr_TR')).toBe('tr');
    expect(resolveLanguagePreference(undefined, 'ja-JP')).toBe('en');
  });

  it('uses registered native locale detector and reacts to refreshSystemLanguage()', () => {
    let mockLocale = 'en-US';
    registerNativeLocaleDetector(() => mockLocale);

    setLanguagePreference('system');
    expect(getLanguagePreference()).toBe('system');
    expect(getLanguage()).toBe('en');
    expect(getActiveLocaleTag()).toBe('en-US');

    const notifications: Array<{ lang: string; pref: string }> = [];
    const unsubscribe = subscribeLanguage((lang, pref) => {
      notifications.push({ lang, pref });
    });

    mockLocale = 'tr_TR';
    refreshSystemLanguage();
    expect(getLanguage()).toBe('tr');
    expect(getActiveLocaleTag()).toBe('tr-TR');
    expect(notifications).toEqual([{ lang: 'tr', pref: 'system' }]);

    // Explicit user preference is not overridden by OS locale change
    setLanguagePreference('en');
    mockLocale = 'tr_TR';
    refreshSystemLanguage();
    expect(getLanguage()).toBe('en');
    expect(getLanguagePreference()).toBe('en');

    unsubscribe();
  });

  it('maps AppLanguage to BCP-47 locale tag', () => {
    expect(getLocaleTag('tr')).toBe('tr-TR');
    expect(getLocaleTag('en')).toBe('en-US');
  });
});

describe('AppSettings language persistence', () => {
  it('defaults to system language', async () => {
    expect(DEFAULT_SETTINGS.language).toBe('system');
    const settings = await getAppSettings();
    expect(settings.language).toBe('system');
  });

  it('persists language preference across reads', async () => {
    await saveAppSettings({ language: 'en' });
    expect((await getAppSettings()).language).toBe('en');

    await saveAppSettings({ language: 'tr' });
    expect((await getAppSettings()).language).toBe('tr');

    await saveAppSettings({ language: 'system' });
    expect((await getAppSettings()).language).toBe('system');
  });
});

describe('Domain & utility localization in tr vs en', () => {
  it('translates categories, equipment, sub-muscles, meals, and cardio names', () => {
    setLanguagePreference('en');
    expect(translateCategory('Göğüs')).toBe('Chest');
    expect(translateCategory('Sırt')).toBe('Back');
    expect(translateCategory('Bacak')).toBe('Legs');
    expect(translateCategory('Ön Kol')).toBe('Biceps');
    expect(translateCategory('Arka Kol')).toBe('Triceps');
    expect(translateEquipment('Makine')).toBe('Machine');
    expect(translateEquipment('Vücut Ağırlığı')).toBe('Bodyweight');
    expect(translateSubMuscle('upper-pec')).toBe('Upper Chest');
    expect(translateMealType('breakfast')).toBe('Breakfast');
    expect(translateMealType('other')).toBe('Snack');
    expect(translateExerciseName('Koşu Bandı')).toBe('Treadmill');
    expect(translateTargetMuscle('Üst Göğüs')).toBe('Upper Chest');
    expect(getMonthsShort()[10]).toBe('Nov');
    expect(getWeekdaysShortMonFirst()).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

    setLanguagePreference('tr');
    expect(translateCategory('Göğüs')).toBe('Göğüs');
    expect(translateEquipment('Makine')).toBe('Makine');
    expect(translateSubMuscle('upper-pec')).toBe('Üst Göğüs');
    expect(translateMealType('breakfast')).toBe('Kahvaltı');
    expect(translateExerciseName('Koşu Bandı')).toBe('Koşu Bandı');
    expect(getMonthsShort()[10]).toBe('Kas');
    expect(getWeekdaysShortMonFirst()).toEqual(['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz']);
  });

  it('localizes dates, week pulse, freestyle workout, nutrition stepper, and validation errors', () => {
    setLanguagePreference('en');
    expect(pick('Bugün', 'Today')).toBe('Today');
    expect(formatDayMonth('2026-11-29')).toBe('29 Nov');
    expect(formatDayMonthWeekday('2026-11-29')).toBe('29 Nov · Sun');
    expect(buildWeekPulse('2026-11-29', []).map(c => c.label)).toEqual([
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun',
    ]);
    expect(buildFreestyleSession(1000).name).toBe('Freestyle Workout');
    expect(describeDayStepperLabel('2026-11-29', '2026-11-29').label).toBe('Today');
    expect(describeDayStepperLabel('2026-11-28', '2026-11-29').label).toBe('Yesterday');
    expect(describeDayStepperLabel('2026-11-10', '2026-11-29').label).toBe('10 Nov');

    const validationEn = validateNutritionConnectionInput({ proxyUrl: '' });
    expect(validationEn.ok).toBe(false);
    if (!validationEn.ok) {
      expect(validationEn.error).toBe('Proxy URL cannot be empty.');
    }

    const offlineEn = deriveDiaryViewState({
      day: {
        date: '2026-11-29',
        epochDay: 20786,
        entries: [],
        meals: { Breakfast: [], Lunch: [], Dinner: [], Other: [] },
        totals: { calories: 0, protein: 0, carbs: 0, fat: 0 },
        verificationStatus: 'verified',
      },
      stale: true,
      error: { title: 'Offline', body: 'No network', isAuthError: false },
      lastSyncedAt: null,
    });
    expect(offlineEn.offlineLabel).toBe('Offline · last sync unknown');
    expect(offlineEn.retryLabel).toBe('Refresh');

    setLanguagePreference('tr');
    expect(formatDayMonth('2026-11-29')).toBe('29 Kas');
    expect(buildFreestyleSession(1000).name).toBe('Serbest Antrenman');
    expect(describeDayStepperLabel('2026-11-29', '2026-11-29').label).toBe('Bugün');
  });

  it('localizes nutrition, progression, and custom-food domain services dynamically', () => {
    setLanguagePreference('en');
    expect(getConfirmPrimaryCta('WRITING', []).label).toBe('Saving…');
    expect(getConfirmPrimaryCta('REFRESH_FAILED', []).label).toBe('Refresh');
    expect(CUSTOM_FOOD_UI_COPY.badgeLabel).toBe('Custom');
    expect(
      deriveFoodQualifier({
        name: 'Chicken Breast Grilled',
        kcalPer100g: 165,
      }).label
    ).toBe('Cooked');
    expect(getWeekdayShortLabels()[0]).toBe('Mon');
    expect(getHypertrophyRepBracket('Barbell Bench Press', 'Barbell').archetype).toContain(
      'Heavy Free-Weight Compound'
    );
    expect(getFatSecretAuthInvalidMessage()).toBe('FatSecret session expired, please reconnect');
    expect(
      mapFatSecretErrorToTurkish(new FatSecretClientError('NETWORK_ERROR', 'offline')).title
    ).toBe('Could not reach FatSecret');

    setLanguagePreference('tr');
    expect(getConfirmPrimaryCta('WRITING', []).label).toBe('Kaydediliyor…');
    expect(getConfirmPrimaryCta('REFRESH_FAILED', []).label).toBe('Yenile');
    expect(CUSTOM_FOOD_UI_COPY.badgeLabel).toBe('Özel Kayıt');
    expect(
      deriveFoodQualifier({
        name: 'Chicken Breast Grilled',
        kcalPer100g: 165,
      }).label
    ).toBe('Pişmiş');
    expect(getWeekdayShortLabels()[0]).toBe('Pzt');
    expect(getHypertrophyRepBracket('Barbell Bench Press', 'Barbell').archetype).toContain(
      'Ağır Serbest Bileşik'
    );
    expect(getFatSecretAuthInvalidMessage()).toBe('FatSecret oturumu geçersiz, yeniden bağlan');
    expect(
      mapFatSecretErrorToTurkish(new FatSecretClientError('NETWORK_ERROR', 'offline')).title
    ).toBe('FatSecret sunucusuna ulaşılamadı');
  });
});
