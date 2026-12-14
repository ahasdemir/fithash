/**
 * Pure view-state helpers for the nutrition tab.
 *
 * Kept framework-free so the honesty-critical paths are unit-testable:
 * - stale/offline diary state (a failed refresh must never render as fresh truth),
 * - nutrition targets read from user settings (never a hardcoded 1600 kcal guess),
 * - per-date diary caching for the date stepper,
 * - one-shot composer auto-focus handoff when navigating from Home's "+ Ekle".
 */

import { pick } from '../../i18n/core';
import { formatLocalTimeHM } from './date';
import { TurkishErrorCopy, mapFatSecretErrorToTurkish } from './logQueue';
import { DiaryDay } from './types';

/** Minimum interactive hit-target size (Apple HIG / Material) enforced in nutrition composer UI. */
export const COMPOSER_MIN_TOUCH_TARGET = 44;

// --- One-shot Home "+ Ekle" -> NutritionTab composer auto-focus handoff ---

let pendingComposerAutoFocus = false;

/** Marks that the next NutritionTab mount/focus should focus the meal composer input. */
export function requestNutritionComposerAutoFocus(): void {
  pendingComposerAutoFocus = true;
}

/** Clears any pending composer auto-focus request (e.g. navigating to Nutrition diary normally). */
export function clearNutritionComposerAutoFocus(): void {
  pendingComposerAutoFocus = false;
}

/** Reads whether a composer auto-focus request is currently pending without clearing it. */
export function peekNutritionComposerAutoFocus(): boolean {
  return pendingComposerAutoFocus;
}

/** Consumes the one-shot composer auto-focus request, returning true once if pending. */
export function consumeNutritionComposerAutoFocus(): boolean {
  if (!pendingComposerAutoFocus) return false;
  pendingComposerAutoFocus = false;
  return true;
}

// --- Stale / offline diary state ---

export interface DiaryViewStateInput {
  /** Diary currently rendered (may be cached data). */
  day: DiaryDay | null;
  /** True when the store served stale cache after a failed refresh. */
  stale: boolean;
  /** Error thrown by the refresh, or `result.error` from a non-throwing stale read. */
  error: unknown;
  /** Epoch ms of the last successful sync for this date, if known. */
  lastSyncedAt: number | null;
}

export interface DiaryViewState {
  /** No verified diary exists at all (show the full error card). */
  isUnverified: boolean;
  /** Cached diary is displayed because the refresh failed. */
  isOffline: boolean;
  /** Localized copy for the failure; ALWAYS preserved when `isOffline` is true. */
  errorCopy: TurkishErrorCopy | null;
  /** Auth failures need reconnection, not a plain retry. */
  isAuthError: boolean;
  /** Compact opaque label, e.g. `Çevrimdışı · son güncelleme 14:32` / `Offline · last sync 14:32`. */
  offlineLabel: string | null;
  /** Banner text, e.g. `FatSecret sunucusuna ulaşılamadı...`. */
  offlineBannerText: string | null;
  /** Label for the retry control. */
  retryLabel: string;
  /** True when the retry control should open nutrition settings instead of refetching. */
  retryOpensSettings: boolean;
}

function toTurkishCopy(error: unknown): TurkishErrorCopy | null {
  if (!error) return null;
  if (
    typeof error === 'object' &&
    error !== null &&
    'isAuthError' in error &&
    'title' in error &&
    'body' in error
  ) {
    return error as TurkishErrorCopy;
  }
  return mapFatSecretErrorToTurkish(error);
}

export function deriveDiaryViewState(input: DiaryViewStateInput): DiaryViewState {
  const { day, stale, error, lastSyncedAt } = input;
  const errorCopy = toTurkishCopy(error);
  const isUnverified =
    Boolean(errorCopy) &&
    (!day || day.verificationStatus === 'unverified') &&
    !(stale && day && day.verificationStatus !== 'unverified');
  const isOffline = Boolean(errorCopy) && Boolean(day) && !isUnverified;

  const syncLabel =
    lastSyncedAt && lastSyncedAt > 0
      ? pick(
          `son güncelleme ${formatLocalTimeHM(new Date(lastSyncedAt))}`,
          `last sync ${formatLocalTimeHM(new Date(lastSyncedAt))}`
        )
      : pick('son güncelleme bilinmiyor', 'last sync unknown');

  const isAuthError = Boolean(errorCopy?.isAuthError);
  const offlineStateLabel = isAuthError
    ? pick('Oturum süresi doldu', 'Session expired')
    : pick('Çevrimdışı', 'Offline');

  return {
    isUnverified,
    isOffline,
    errorCopy,
    isAuthError,
    offlineLabel: isOffline ? `${offlineStateLabel} · ${syncLabel}` : null,
    offlineBannerText: isOffline && errorCopy ? errorCopy.title : null,
    retryLabel: isAuthError
      ? pick('Yeniden bağlan', 'Reconnect')
      : pick('Yenile', 'Refresh'),
    retryOpensSettings: isAuthError,
  };
}

// --- Nutrition targets ---

export interface NutritionTargetSettings {
  dailyKcalTarget?: number;
  dailyProteinTargetG?: number;
  bodyWeightKg?: number;
}

export interface NutritionTargets {
  /** `null` when the user has not set a target — never guessed. */
  kcalTarget: number | null;
  proteinTargetG: number | null;
  bodyWeightKg: number | null;
}

function positiveOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Reads nutrition targets from app settings. Absent values stay `null` so the UI can
 * show a "Hedef belirle" / "Set goal" affordance instead of judging the user against a guess.
 */
export function resolveNutritionTargets(
  settings: NutritionTargetSettings | null | undefined
): NutritionTargets {
  return {
    kcalTarget: positiveOrNull(settings?.dailyKcalTarget),
    proteinTargetG: positiveOrNull(settings?.dailyProteinTargetG),
    bodyWeightKg: positiveOrNull(settings?.bodyWeightKg),
  };
}

export interface TargetProgress {
  target: number;
  consumed: number;
  /** `max(0, target - consumed)`; 0 when the target is exceeded. */
  remaining: number;
  /** `max(0, consumed - target)`. */
  over: number;
  /** 0..1 fill ratio for progress bars. */
  ratio: number;
  /** True once consumed reaches the target. */
  reached: boolean;
}

export function computeTargetProgress(consumed: number, target: number | null): TargetProgress | null {
  if (target === null || !Number.isFinite(target) || target <= 0) return null;
  const safeConsumed = Number.isFinite(consumed) && consumed > 0 ? consumed : 0;
  const remaining = Math.max(0, target - safeConsumed);
  const over = Math.max(0, safeConsumed - target);
  return {
    target,
    consumed: safeConsumed,
    remaining,
    over,
    ratio: Math.min(1, safeConsumed / target),
    reached: safeConsumed >= target,
  };
}

// --- Per-date diary cache (date stepper) ---

export interface CachedDiaryDay {
  day: DiaryDay;
  lastSyncedAt: number | null;
  stale: boolean;
  error: unknown;
}

export interface DiaryDayCache {
  get(date: string): CachedDiaryDay | undefined;
  set(date: string, value: CachedDiaryDay): void;
  delete(date: string): void;
  clear(): void;
  size(): number;
}

/**
 * Small per-date cache so switching days never refetches the whole 14-day window:
 * returning to a previously viewed day renders from memory while the store decides
 * whether its own per-day TTL requires a refresh.
 */
export function createDiaryDayCache(maxEntries = 32): DiaryDayCache {
  const entries = new Map<string, CachedDiaryDay>();

  return {
    get(date: string) {
      return entries.get(date);
    },
    set(date: string, value: CachedDiaryDay) {
      entries.delete(date);
      entries.set(date, value);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(date: string) {
      entries.delete(date);
    },
    clear() {
      entries.clear();
    },
    size() {
      return entries.size;
    },
  };
}
