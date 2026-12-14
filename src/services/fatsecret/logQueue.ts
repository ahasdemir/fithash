/**
 * Persistence, duplicate guard, idempotency session ledger, offline queue,
 * and sequential batch writer for the FatSecret confirm-and-log flow.
 *
 * Hard invariants:
 * - Never renders an optimistic local copy as diary truth: always re-reads
 *   `GET /diary` after writes and returns what FatSecret actually stored.
 * - Pre-write duplicate guard reads the day and skips items matching an
 *   existing entry with the same `food_id`, `meal`, and `number_of_units` within 5%.
 * - Client-generated UUIDv4 idempotency keys persisted per confirm session in
 *   `AsyncStorage`; ambiguous network retries reconcile against `GET /diary`
 *   before writing again so network errors never double-write.
 * - Sequential per-item writes report `written` / `failed` / `skipped_duplicate`
 *   honestly; retrying only retries failed items and never re-writes committed ones.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { pick } from '../../i18n/core';
import {
  FatSecretClient,
  FatSecretClientError,
  SILENT_EMPTY_THROTTLE_CODE,
} from './client';
import {
  NUTRITION_DAY_STORAGE_PREFIX,
  getNutritionStoreForClient,
  nutritionStore,
  readPersistedDiaryEnvelope,
} from './store';
import {
  ConfirmItem,
  DiaryDay,
  DiaryEntry,
  DuplicateMatchInfo,
  FoodPreferenceRecord,
  LogFoodRequest,
  MealType,
  OfflineQueueRecord,
  PersistedWriteSession,
  QueuedResolvedPayload,
} from './types';
import { gramToUnits, isGramBasedServing, isMlBasedServing, mlToUnits } from './units';

export const NUTRITION_DIARY_CACHE_PREFIX = NUTRITION_DAY_STORAGE_PREFIX;
export const NUTRITION_WRITE_SESSION_KEY = '@fitness_nutrition_write_session_v1';
export const NUTRITION_LOG_QUEUE_KEY = '@fitness_nutrition_log_queue_v1';
export const NUTRITION_FOOD_PREFS_KEY = '@fitness_nutrition_food_prefs_v1';

/** Duplicate matching tolerance per requirement: same food_id, meal, units within 5%. */
export const DUPLICATE_UNITS_TOLERANCE = 0.05;

/**
 * Generates a RFC 4122 UUIDv4 idempotency key with zero external dependencies.
 */
export function generateIdempotencyKey(): string {
  const gCrypto =
    typeof globalThis !== 'undefined' && 'crypto' in globalThis
      ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
      : undefined;
  if (gCrypto && typeof gCrypto.randomUUID === 'function') {
    return gCrypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// --- Cached Diary Fallback (Read-only intact when proxy unreachable) ---

export async function readCachedDiaryDay(date: string): Promise<DiaryDay | null> {
  const stored = await readPersistedDiaryEnvelope(date);
  return stored ? stored.day : null;
}

export async function writeCachedDiaryDay(diary: DiaryDay): Promise<void> {
  await nutritionStore.storeDiaryTruth(diary);
}

// --- Learned Food Preferences (Gate 6 Fast-Track) ---

export async function readFoodPreferences(): Promise<Record<string, FoodPreferenceRecord>> {
  try {
    const raw = await AsyncStorage.getItem(NUTRITION_FOOD_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, FoodPreferenceRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function recordFoodPreference(
  normalizedClause: string,
  foodId: string,
  servingId: string
): Promise<void> {
  if (!normalizedClause || !foodId || !servingId) return;
  try {
    const prefs = await readFoodPreferences();
    const existing = prefs[normalizedClause];
    const sameMapping =
      existing && existing.foodId === foodId && existing.servingId === servingId;
    prefs[normalizedClause] = {
      normalizedClause,
      foodId,
      servingId,
      count: sameMapping ? existing.count + 1 : 1,
      updatedAt: Date.now(),
    };
    await AsyncStorage.setItem(NUTRITION_FOOD_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Non-fatal preference persistence failure.
  }
}

// --- Write Session Idempotency Store ---

export async function readWriteSession(): Promise<PersistedWriteSession | null> {
  try {
    const raw = await AsyncStorage.getItem(NUTRITION_WRITE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedWriteSession;
    if (!parsed || typeof parsed.sessionKey !== 'string' || !parsed.items) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function saveWriteSession(session: PersistedWriteSession): Promise<void> {
  try {
    await AsyncStorage.setItem(NUTRITION_WRITE_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Non-fatal persistence failure.
  }
}

export async function clearWriteSession(): Promise<void> {
  try {
    await AsyncStorage.removeItem(NUTRITION_WRITE_SESSION_KEY);
  } catch {
    // Ignore cleanup errors.
  }
}

// --- Offline Queue Store ---

export async function readOfflineQueue(): Promise<OfflineQueueRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(NUTRITION_LOG_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OfflineQueueRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function writeOfflineQueue(records: OfflineQueueRecord[]): Promise<void> {
  try {
    if (records.length === 0) {
      await AsyncStorage.removeItem(NUTRITION_LOG_QUEUE_KEY);
    } else {
      await AsyncStorage.setItem(NUTRITION_LOG_QUEUE_KEY, JSON.stringify(records));
    }
  } catch {
    // Non-fatal queue persistence failure.
  }
}

export async function enqueueResolvedBatch(
  date: string,
  meal: MealType,
  items: QueuedResolvedPayload[]
): Promise<OfflineQueueRecord[]> {
  const existing = await readOfflineQueue();
  const record: OfflineQueueRecord = {
    id: generateIdempotencyKey(),
    kind: 'resolved_batch',
    date,
    meal,
    createdAt: Date.now(),
    items,
  };
  const next = [...existing, record];
  await writeOfflineQueue(next);
  return next;
}

export async function enqueueRawDraft(
  date: string,
  meal: MealType,
  rawText: string
): Promise<OfflineQueueRecord[]> {
  const existing = await readOfflineQueue();
  const record: OfflineQueueRecord = {
    id: generateIdempotencyKey(),
    kind: 'raw_draft',
    date,
    meal,
    createdAt: Date.now(),
    rawText: rawText.trim(),
  };
  const next = [...existing, record];
  await writeOfflineQueue(next);
  return next;
}

export async function removeOfflineQueueRecord(recordId: string): Promise<OfflineQueueRecord[]> {
  const existing = await readOfflineQueue();
  const next = existing.filter(r => r.id !== recordId);
  await writeOfflineQueue(next);
  return next;
}

// --- Unit Calculation & Request Building ---

/**
 * Computes the FatSecret `number_of_units` that a `ConfirmItem` will produce
 * on `POST /log`, used for duplicate matching and session reconciliation.
 */
export function computeItemExpectedUnits(item: ConfirmItem): number {
  const candidate = item.candidates[item.selectedCandidateIndex];
  if (!candidate) return 0;

  if (item.inputMode === 'count') {
    return Math.round(item.count * 1000) / 1000;
  }

  if (candidate.isMlBased && !candidate.supportsGrams) {
    return mlToUnits(item.grams, candidate.serving);
  }

  return gramToUnits(item.grams, candidate.serving);
}

/**
 * Builds the `POST /log` request payload for a single confirmed item.
 */
export function buildLogFoodRequest(
  item: ConfirmItem,
  date: string,
  meal: MealType
): LogFoodRequest {
  const candidate = item.candidates[item.selectedCandidateIndex];
  if (!candidate) {
    throw new Error(pick('Seçili besin adayı yok.', 'No food candidate selected.'));
  }

  const base: LogFoodRequest = {
    date,
    meal,
    foodId: candidate.foodId,
    servingId: candidate.serving.servingId,
    entryName: item.entryNameOverride ?? candidate.name,
    idempotencyKey: item.idempotencyKey,
  };

  if (item.inputMode === 'count') {
    // Guard F-03: never send raw numberOfUnits to a gram-based serving
    if (isGramBasedServing(candidate.serving)) {
      base.grams = item.grams;
    } else {
      base.numberOfUnits = item.count;
    }
  } else if (isMlBasedServing(candidate.serving) && !candidate.supportsGrams) {
    base.ml = item.grams;
  } else {
    base.grams = item.grams;
  }

  return base;
}

// --- Duplicate Guard (same food_id + meal + units within 5%) ---

export function unitsWithinTolerance(
  existingUnits: number,
  candidateUnits: number,
  tolerance = DUPLICATE_UNITS_TOLERANCE
): boolean {
  if (
    !Number.isFinite(existingUnits) ||
    !Number.isFinite(candidateUnits) ||
    existingUnits <= 0 ||
    candidateUnits <= 0
  ) {
    return false;
  }
  const base = Math.max(existingUnits, candidateUnits);
  return Math.abs(existingUnits - candidateUnits) / base <= tolerance;
}

export function findDuplicateEntry(
  params: {
    foodId: string;
    meal: MealType;
    units: number;
  },
  diaryEntries: readonly DiaryEntry[],
  tolerance = DUPLICATE_UNITS_TOLERANCE
): DuplicateMatchInfo | null {
  for (const entry of diaryEntries) {
    if (entry.foodId !== params.foodId) continue;
    if (entry.meal !== params.meal) continue;
    if (!unitsWithinTolerance(entry.numberOfUnits, params.units, tolerance)) continue;

    return {
      existingEntryId: entry.entryId,
      existingName: entry.name,
      existingUnits: entry.numberOfUnits,
      existingServingDescription: entry.servingDescription,
      meal: entry.meal,
    };
  }
  return null;
}

/**
 * Annotates confirm items against a live `DiaryDay` for duplicates
 * (same `food_id`, `meal`, and `units` within 5%).
 */
export function detectDuplicateConfirmItems(
  items: readonly ConfirmItem[],
  meal: MealType,
  diary: DiaryDay,
  tolerance = DUPLICATE_UNITS_TOLERANCE
): { items: ConfirmItem[]; duplicateCount: number } {
  let duplicateCount = 0;

  const annotated = items.map(item => {
    if (
      item.status === 'removed' ||
      item.status === 'written' ||
      item.status === 'unresolved'
    ) {
      return item;
    }
    const candidate = item.candidates[item.selectedCandidateIndex];
    if (!candidate) return item;

    let expectedUnits = 0;
    try {
      expectedUnits = computeItemExpectedUnits(item);
    } catch {
      return item;
    }

    const match = findDuplicateEntry(
      { foodId: candidate.foodId, meal, units: expectedUnits },
      diary.entries,
      tolerance
    );

    if (match) {
      duplicateCount += 1;
      return {
        ...item,
        duplicateMatch: match,
        status: item.allowDuplicate ? item.status : ('skipped_duplicate' as const),
      };
    }

    return {
      ...item,
      duplicateMatch: undefined,
    };
  });

  return { items: annotated, duplicateCount };
}

// --- Localized Error Copy Mapping (UI Spec §4) ---

export interface TurkishErrorCopy {
  title: string;
  body: string;
  rowBadge: string;
  isAuthError: boolean;
  isConfigError: boolean;
  isRateLimited: boolean;
  isNetworkOrTimeout: boolean;
}

export function mapFatSecretErrorToTurkish(err: unknown): TurkishErrorCopy {
  if (err instanceof FatSecretClientError) {
    if (err.code === 'CONFIG_ERROR') {
      return {
        title: pick('FatSecret hesabı bağlı değil', 'FatSecret account not connected'),
        body: pick(
          "Besin kaydı için Ayarlar'dan FatSecret hesabınızı bağlayın.",
          'Connect your FatSecret account in Settings to log food.'
        ),
        rowBadge: pick('Yazılamadı · Hesap bağlı değil', 'Not saved · Account disconnected'),
        isAuthError: false,
        isConfigError: true,
        isRateLimited: false,
        isNetworkOrTimeout: false,
      };
    }
    if (err.code === 'TIMEOUT') {
      return {
        title: pick('FatSecret sunucusuna ulaşılamadı', 'Could not reach FatSecret'),
        body: pick(
          'FatSecret şu an yanıt vermiyor. Biraz sonra tekrar dene; yazdıkların silinmedi.',
          "FatSecret isn't responding right now. Try again shortly; your entry wasn't lost."
        ),
        rowBadge: pick('Yazılamadı · Bağlantı zaman aşımı', 'Not saved · Connection timed out'),
        isAuthError: false,
        isConfigError: false,
        isRateLimited: false,
        isNetworkOrTimeout: true,
      };
    }
    if (err.code === 'NETWORK_ERROR') {
      return {
        title: pick('FatSecret sunucusuna ulaşılamadı', 'Could not reach FatSecret'),
        body: pick(
          'FatSecret şu an yanıt vermiyor. Biraz sonra tekrar dene; yazdıkların silinmedi.',
          "FatSecret isn't responding right now. Try again shortly; your entry wasn't lost."
        ),
        rowBadge: pick('Yazılamadı · Ağ bağlantısı yok', 'Not saved · No network connection'),
        isAuthError: false,
        isConfigError: false,
        isRateLimited: false,
        isNetworkOrTimeout: true,
      };
    }
    if (err.status === 401 || err.serverCode === 'UPSTREAM_AUTH_ERROR' || err.serverCode === 'UNAUTHORIZED') {
      return {
        title: pick('FatSecret oturumu geçersiz, yeniden bağlan', 'FatSecret session expired, reconnect'),
        body: pick(
          "FatSecret erişim jetonu veya imzası geçersiz. Ayarlar'dan hesabınızı yeniden bağlayın.",
          'Your FatSecret access token or signature is invalid. Reconnect your account in Settings.'
        ),
        rowBadge: pick('Yazılamadı · Oturum hatası', 'Not saved · Session error'),
        isAuthError: true,
        isConfigError: false,
        isRateLimited: false,
        isNetworkOrTimeout: false,
      };
    }
    if (err.serverCode === SILENT_EMPTY_THROTTLE_CODE) {
      return {
        title: pick('Bu gün doğrulanamadı', 'Could not verify this day'),
        body: pick(
          'FatSecret eksik yanıt döndürdü (istek sınırı). Birkaç saniye sonra tekrar yenile.',
          'FatSecret returned an incomplete response (rate limit). Refresh again in a few seconds.'
        ),
        rowBadge: pick('Doğrulanamadı · Eksik yanıt', 'Unverified · Incomplete response'),
        isAuthError: false,
        isConfigError: false,
        isRateLimited: true,
        isNetworkOrTimeout: false,
      };
    }
    if (err.status === 429 || err.serverCode === 'RATE_LIMITED') {
      return {
        title: pick('Çok fazla istek gönderildi', 'Too many requests'),
        body: pick(
          'FatSecret geçici sınırına ulaşıldı. Birkaç saniye bekleyip tekrar dene.',
          'FatSecret temporary limit reached. Wait a few seconds and try again.'
        ),
        rowBadge: pick('Yazılamadı · İstek sınırı', 'Not saved · Rate limit'),
        isAuthError: false,
        isConfigError: false,
        isRateLimited: true,
        isNetworkOrTimeout: false,
      };
    }
    if (err.status === 400) {
      return {
        title: pick('Geçersiz porsiyon bilgisi', 'Invalid serving details'),
        body: pick(
          'Seçili porsiyon veya miktar FatSecret tarafından kabul edilmedi.',
          'The selected serving or amount was rejected by FatSecret.'
        ),
        rowBadge: pick('Yazılamadı · Geçersiz porsiyon', 'Not saved · Invalid serving'),
        isAuthError: false,
        isConfigError: false,
        isRateLimited: false,
        isNetworkOrTimeout: false,
      };
    }
    return {
      title: pick('FatSecret sunucusuna ulaşılamadı', 'Could not reach FatSecret'),
      body: pick(
        'FatSecret şu an yanıt vermiyor. Biraz sonra tekrar dene; yazdıkların silinmedi.',
        "FatSecret isn't responding right now. Try again shortly; your entry wasn't lost."
      ),
      rowBadge: pick('Yazılamadı · Sunucu hatası', 'Not saved · Server error'),
      isAuthError: false,
      isConfigError: false,
      isRateLimited: false,
      isNetworkOrTimeout: err.status !== undefined && err.status >= 500,
    };
  }

  return {
    title: pick('FatSecret sunucusuna ulaşılamadı', 'Could not reach FatSecret'),
    body: pick(
      'FatSecret şu an yanıt vermiyor. Biraz sonra tekrar dene; yazdıkların silinmedi.',
      "FatSecret isn't responding right now. Try again shortly; your entry wasn't lost."
    ),
    rowBadge: pick('Yazılamadı · Sunucu hatası', 'Not saved · Server error'),
    isAuthError: false,
    isConfigError: false,
    isRateLimited: false,
    isNetworkOrTimeout: true,
  };
}

// --- Sequential Batch Writer with Idempotency, Reconciliation & Post-Write Truth ---

export interface ExecuteConfirmWriteParams {
  sessionKey: string;
  date: string;
  meal: MealType;
  items: ConfirmItem[];
  client: FatSecretClient;
  /** Optional already-fetched live diary from CHECKING_DUPLICATES; if omitted, fetches fresh GET /diary. */
  preCheckedDiary?: DiaryDay;
  /** Callback fired as each row transitions (`writing` -> `written` | `failed` | `skipped_duplicate`). */
  onItemsUpdated?: (items: ConfirmItem[]) => void;
  signal?: AbortSignal;
}

export interface ExecuteConfirmWriteResult {
  items: ConfirmItem[];
  writtenCount: number;
  failedCount: number;
  skippedCount: number;
  /** Authoritative post-write diary returned by `GET /diary`. Null if re-read failed or 0 items written. */
  diary: DiaryDay | null;
  /** Set when writes succeeded (`writtenCount > 0`) but post-write `GET /diary` failed. */
  diaryRefreshError: TurkishErrorCopy | null;
  /** Set when 0 items were written due to a fatal proxy/auth error. */
  fatalError: TurkishErrorCopy | null;
}

function isAmbiguousWriteError(err: unknown): boolean {
  if (err instanceof FatSecretClientError) {
    if (err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR') return true;
    if (err.serverCode === 'WRITE_UNCERTAIN') return true;
    if (err.status !== undefined && err.status >= 500) return true;
  }
  return false;
}

/**
 * Writes every accepted item sequentially through `POST /log`, reconciling any
 * ambiguous retries and enforcing the 5% duplicate guard against `GET /diary`,
 * then re-reads `GET /diary` as the single source of truth.
 */
export async function executeConfirmWrite(
  params: ExecuteConfirmWriteParams
): Promise<ExecuteConfirmWriteResult> {
  const { sessionKey, date, meal, client, onItemsUpdated, signal } = params;
  let workingItems = params.items.map(item => ({ ...item }));

  const existingSession = await readWriteSession();
  const session: PersistedWriteSession =
    existingSession && existingSession.sessionKey === sessionKey
      ? existingSession
      : {
          sessionKey,
          date,
          meal,
          createdAt: Date.now(),
          items: {},
        };

  // Step 1: Read fresh diary before writing for duplicate guard + ambiguous retry reconciliation.
  const hasAmbiguous =
    workingItems.some(i => i.writeAmbiguous) ||
    Object.values(session.items).some(s => s.status === 'ambiguous' || s.status === 'in_flight');

  let liveDiary: DiaryDay;
  if (params.preCheckedDiary && !hasAmbiguous) {
    liveDiary = params.preCheckedDiary;
  } else {
    try {
      liveDiary = await client.getDiary(date, { signal });
    } catch (err) {
      return {
        items: workingItems,
        writtenCount: workingItems.filter(i => i.status === 'written').length,
        failedCount: workingItems.filter(i => i.status === 'failed').length,
        skippedCount: workingItems.filter(i => i.status === 'skipped_duplicate').length,
        diary: null,
        diaryRefreshError: null,
        fatalError: mapFatSecretErrorToTurkish(err),
      };
    }
  }

  let newlyCommittedCount = 0;
  let fatalAuthError: TurkishErrorCopy | null = null;
  let lastErrorCopy: TurkishErrorCopy | null = null;

  for (let idx = 0; idx < workingItems.length; idx++) {
    const item = workingItems[idx];

    // Never re-send removed, already written, skipped duplicates, or unresolved rows.
    if (
      item.status === 'removed' ||
      item.status === 'written' ||
      item.status === 'skipped_duplicate' ||
      item.status === 'unresolved'
    ) {
      continue;
    }

    const candidate = item.candidates[item.selectedCandidateIndex];
    if (!candidate) {
      workingItems[idx] = {
        ...item,
        status: 'failed',
        errorReason: pick('Yazılamadı · Seçili besin yok', 'Not saved · No food selected'),
      };
      onItemsUpdated?.([...workingItems]);
      continue;
    }

    let expectedUnits: number;
    let request: LogFoodRequest;
    try {
      expectedUnits = computeItemExpectedUnits(item);
      request = buildLogFoodRequest(item, date, meal);
    } catch {
      workingItems[idx] = {
        ...item,
        status: 'failed',
        errorReason: pick('Yazılamadı · Geçersiz porsiyon', 'Not saved · Invalid serving'),
      };
      onItemsUpdated?.([...workingItems]);
      continue;
    }

    const persistedRecord = session.items[item.id];

    // Step 2a: Reconcile ambiguous retry against live diary before writing again!
    const wasAmbiguous =
      item.writeAmbiguous ||
      persistedRecord?.status === 'ambiguous' ||
      persistedRecord?.status === 'in_flight';

    if (persistedRecord?.status === 'written' && persistedRecord.entryId) {
      workingItems[idx] = {
        ...item,
        status: 'written',
        writtenEntryId: persistedRecord.entryId,
        writeAmbiguous: false,
        errorReason: undefined,
      };
      onItemsUpdated?.([...workingItems]);
      continue;
    }

    const existingMatch = findDuplicateEntry(
      { foodId: candidate.foodId, meal, units: expectedUnits },
      liveDiary.entries,
      DUPLICATE_UNITS_TOLERANCE
    );

    if (wasAmbiguous && existingMatch) {
      // Previous ambiguous write actually landed in FatSecret! Reconcile without double-writing.
      workingItems[idx] = {
        ...item,
        status: 'written',
        writtenEntryId: existingMatch.existingEntryId,
        writeAmbiguous: false,
        errorReason: undefined,
      };
      session.items[item.id] = {
        itemId: item.id,
        idempotencyKey: item.idempotencyKey,
        foodId: candidate.foodId,
        servingId: candidate.serving.servingId,
        numberOfUnits: expectedUnits,
        grams: request.grams,
        status: 'written',
        entryId: existingMatch.existingEntryId,
      };
      await saveWriteSession(session);
      newlyCommittedCount += 1;
      onItemsUpdated?.([...workingItems]);
      continue;
    }

    // Step 2b: Duplicate guard — skip if already present in live diary unless explicitly overridden.
    if (existingMatch && !item.allowDuplicate) {
      workingItems[idx] = {
        ...item,
        status: 'skipped_duplicate',
        duplicateMatch: existingMatch,
        errorReason: undefined,
      };
      session.items[item.id] = {
        itemId: item.id,
        idempotencyKey: item.idempotencyKey,
        foodId: candidate.foodId,
        servingId: candidate.serving.servingId,
        numberOfUnits: expectedUnits,
        grams: request.grams,
        status: 'skipped_duplicate',
      };
      await saveWriteSession(session);
      onItemsUpdated?.([...workingItems]);
      continue;
    }

    // If an earlier item hit 401 auth error, mark remaining items failed without hammering upstream.
    if (fatalAuthError) {
      workingItems[idx] = {
        ...item,
        status: 'failed',
        errorReason: fatalAuthError.rowBadge,
      };
      onItemsUpdated?.([...workingItems]);
      continue;
    }

    // Step 3: Transition row to `writing` and persist `in_flight` state before network call.
    workingItems[idx] = {
      ...item,
      status: 'writing',
      errorReason: undefined,
    };
    onItemsUpdated?.([...workingItems]);

    session.items[item.id] = {
      itemId: item.id,
      idempotencyKey: item.idempotencyKey,
      foodId: candidate.foodId,
      servingId: candidate.serving.servingId,
      numberOfUnits: expectedUnits,
      grams: request.grams,
      status: 'in_flight',
    };
    await saveWriteSession(session);

    try {
      const response = await client.logFood(request, { signal });
      workingItems[idx] = {
        ...item,
        status: 'written',
        writtenEntryId: response.entryId,
        writeAmbiguous: false,
        errorReason: undefined,
      };
      session.items[item.id] = {
        ...session.items[item.id],
        status: 'written',
        entryId: response.entryId,
      };
      await saveWriteSession(session);
      await recordFoodPreference(
        item.clause.normalizedClause,
        candidate.foodId,
        candidate.serving.servingId
      );
      newlyCommittedCount += 1;
      onItemsUpdated?.([...workingItems]);
    } catch (err) {
      const copy = mapFatSecretErrorToTurkish(err);
      lastErrorCopy = copy;
      const ambiguous = isAmbiguousWriteError(err);

      workingItems[idx] = {
        ...item,
        status: 'failed',
        writeAmbiguous: ambiguous,
        errorReason: copy.rowBadge,
      };
      session.items[item.id] = {
        ...session.items[item.id],
        status: ambiguous ? 'ambiguous' : 'failed',
      };
      await saveWriteSession(session);
      onItemsUpdated?.([...workingItems]);

      if (copy.isAuthError) {
        fatalAuthError = copy;
      }
    }
  }

  const writtenCount = workingItems.filter(i => i.status === 'written').length;
  const failedCount = workingItems.filter(i => i.status === 'failed').length;
  const skippedCount = workingItems.filter(i => i.status === 'skipped_duplicate').length;

  // Clear persisted write session when every non-removed item is cleanly settled.
  if (failedCount === 0) {
    await clearWriteSession();
  }

  // Step 4: Post-write truth — ALWAYS re-read GET /diary after any write!
  let refreshedDiary: DiaryDay | null = null;
  let diaryRefreshError: TurkishErrorCopy | null = null;

  if (writtenCount > 0 || newlyCommittedCount > 0) {
    const store = getNutritionStoreForClient(client);
    await store.invalidateDay(date);
    try {
      refreshedDiary = await client.getDiary(date, { signal });
      await store.storeDiaryTruth(refreshedDiary);
    } catch (err) {
      diaryRefreshError = mapFatSecretErrorToTurkish(err);
    }
  }

  const fatalError =
    writtenCount === 0 && failedCount > 0 ? fatalAuthError ?? lastErrorCopy : null;

  return {
    items: workingItems,
    writtenCount,
    failedCount,
    skippedCount,
    diary: refreshedDiary,
    diaryRefreshError,
    fatalError,
  };
}

/**
 * Flushes resolved offline batches from `@fitness_nutrition_log_queue_v1`,
 * running the 5% duplicate check before writing each queued entry.
 */
export async function flushOfflineResolvedQueue(
  client: FatSecretClient
): Promise<{
  flushedEntries: number;
  skippedDuplicates: number;
  remainingRecords: OfflineQueueRecord[];
  affectedDates: string[];
}> {
  const queue = await readOfflineQueue();
  if (queue.length === 0) {
    return { flushedEntries: 0, skippedDuplicates: 0, remainingRecords: [], affectedDates: [] };
  }

  const remaining: OfflineQueueRecord[] = [];
  const affectedDates = new Set<string>();
  let flushedEntries = 0;
  let skippedDuplicates = 0;
  const diaryByDate = new Map<string, DiaryDay>();

  for (const record of queue) {
    if (record.kind === 'raw_draft') {
      // Never silently auto-resolve/auto-log raw Turkish drafts!
      remaining.push(record);
      continue;
    }

    let dayDiary = diaryByDate.get(record.date);
    if (!dayDiary) {
      try {
        dayDiary = await client.getDiary(record.date);
        diaryByDate.set(record.date, dayDiary);
      } catch {
        remaining.push(record);
        continue;
      }
    }

    const failedItems: QueuedResolvedPayload[] = [];
    for (const queuedItem of record.items) {
      // Duplicate protection MUST compare like with like: FatSecret returns
      // `numberOfUnits` (serving-relative), so raw grams/ml never match a
      // non-1g serving (e.g. 90 g of a "1 bar (45 g)" serving is 2 units).
      const units =
        typeof queuedItem.expectedUnits === 'number' &&
        Number.isFinite(queuedItem.expectedUnits) &&
        queuedItem.expectedUnits > 0
          ? queuedItem.expectedUnits
          : queuedItem.request.numberOfUnits ??
            queuedItem.request.grams ??
            queuedItem.request.ml ??
            0;
      const dup = findDuplicateEntry(
        { foodId: queuedItem.request.foodId, meal: queuedItem.request.meal, units },
        dayDiary.entries,
        DUPLICATE_UNITS_TOLERANCE
      );
      if (dup) {
        skippedDuplicates += 1;
        continue;
      }

      try {
        await client.logFood(queuedItem.request);
        flushedEntries += 1;
        affectedDates.add(record.date);
      } catch {
        failedItems.push(queuedItem);
      }
    }

    if (failedItems.length > 0) {
      remaining.push({ ...record, items: failedItems });
    }
  }

  await writeOfflineQueue(remaining);

  // Re-read affected days into cache so truth stays synced.
  const store = getNutritionStoreForClient(client);
  for (const d of affectedDates) {
    await store.invalidateDay(d);
    try {
      const fresh = await client.getDiary(d);
      await store.storeDiaryTruth(fresh);
    } catch {
      // Non-fatal.
    }
  }

  return {
    flushedEntries,
    skippedDuplicates,
    remainingRecords: remaining,
    affectedDates: [...affectedDates],
  };
}
