/**
 * Pure domain helpers and write-through actions for day-to-day diary maintenance:
 * 1. Delete a logged entry with per-row state (`siliniyor` / `silindi` / `hata`),
 *    strict cache + analytics window invalidation, and a strict 8-second "Geri al" undo.
 * 2. Edit an entry's amount (and meal) using the exact same serving math as the
 *    logging flow (no free-form macro editing), backed by `food_entry.edit` with
 *    safe create-first -> verify -> delete fallback.
 * 3. Whole confirm-session undo ("Tümünü geri al") deleting ONLY the exact
 *    `food_entry_id`s created by that session.
 */

import {
  FatSecretClient,
  FatSecretClientError,
  foldTurkishDiacritics,
} from './client';
import { formatLocalDate } from './date';
import { TurkishErrorCopy, mapFatSecretErrorToTurkish } from './logQueue';
import { NutritionStore, getNutritionStoreForClient } from './store';
import {
  DiaryDay,
  DiaryEntry,
  EditFoodEntryRequest,
  EditFoodEntryResponse,
  EntryRowMutationStatus,
  FoodDetail,
  LogFoodRequest,
  LogFoodResponse,
  MacroTotals,
  MealType,
  ServingOption,
} from './types';
import {
  computeMacrosForAmount,
  getServingGramsPerUnit,
  gramToUnits,
  isGramBasedServing,
  isMlBasedServing,
  mlToUnits,
  roundUnits,
  selectDefaultServing,
} from './units';

/** Strict 8-second undo window after deleting a single diary entry. */
export const UNDO_DELETE_WINDOW_MS = 8_000;

/** Undo window after completing a confirm-and-log session ("Tümünü geri al"). */
export const UNDO_SESSION_WINDOW_MS = 8_000;

function formatCompactNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

/**
 * Builds the Turkish delete confirmation prompt for a diary entry, e.g.:
 * title: `"Kaydı sil?"`
 * message: `"150 g Tavuk Göğsü - 293 kcal"`
 * fullText: `"Kaydı sil? 150 g Tavuk Göğsü - 293 kcal"`
 */
export function formatDeleteConfirmation(entry: DiaryEntry): {
  title: string;
  message: string;
  fullText: string;
  amountAndName: string;
} {
  const title = 'Kaydı sil?';
  const desc = (entry.servingDescription ?? '').trim();
  const name = (entry.name ?? '').trim();

  let amountAndName: string;
  if (desc && name) {
    const foldedDesc = foldTurkishDiacritics(desc);
    const foldedName = foldTurkishDiacritics(name);
    if (foldedDesc.includes(foldedName)) {
      amountAndName = desc;
    } else {
      amountAndName = `${desc} ${name}`;
    }
  } else if (desc) {
    amountAndName = desc;
  } else if (name) {
    amountAndName = `${formatCompactNumber(entry.numberOfUnits)} ${name}`;
  } else {
    amountAndName = `${formatCompactNumber(entry.numberOfUnits)} kayıt`;
  }

  const kcal = Math.round(Number.isFinite(entry.calories) ? entry.calories : 0);
  const message = `${amountAndName} - ${kcal} kcal`;
  return {
    title,
    message,
    fullText: `${title} ${message}`,
    amountAndName,
  };
}

// --- 1. Single-Entry Delete + 8-Second Undo ---

export interface SingleDeleteUndoRecord {
  kind: 'single_delete';
  entry: DiaryEntry;
  date: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
}

export function createSingleDeleteUndoRecord(
  entry: DiaryEntry,
  date: string,
  now: number = Date.now(),
  windowMs: number = UNDO_DELETE_WINDOW_MS
): SingleDeleteUndoRecord {
  const canonicalDate = formatLocalDate(date);
  return {
    kind: 'single_delete',
    entry,
    date: canonicalDate,
    createdAt: now,
    expiresAt: now + Math.max(0, windowMs),
    consumed: false,
  };
}

export function isUndoRecordActive(
  record: { consumed: boolean; expiresAt: number } | null | undefined,
  now: number = Date.now()
): boolean {
  if (!record || record.consumed) return false;
  return now <= record.expiresAt;
}

export interface DeleteDiaryEntryParams {
  entry: DiaryEntry;
  date: string;
  client: FatSecretClient;
  store?: NutritionStore;
  onRowStateChange?: (status: EntryRowMutationStatus, errorMessage?: string) => void;
  now?: number;
  signal?: AbortSignal;
}

export interface DeleteDiaryEntryResult {
  status: 'silindi' | 'hata';
  /** Authoritative post-delete diary from FatSecret (`null` if delete failed OR follow-up refresh failed). */
  day: DiaryDay | null;
  /** Present when delete succeeded and user can tap "Geri al" within 8 seconds. */
  undoRecord?: SingleDeleteUndoRecord;
  /** Present when `status === 'hata'` (delete itself failed; row stays intact). */
  errorCopy?: TurkishErrorCopy;
  /** Present when delete succeeded on FatSecret but post-delete `getDiary` failed. */
  refreshErrorCopy?: TurkishErrorCopy;
}

/**
 * Deletes a single diary entry with strict per-row state (`siliniyor` -> `silindi` | `hata`).
 * Never optimistically hides a row when the server disagrees. Always invalidates today's
 * cache and any cached analytics window before re-reading the authoritative day.
 */
export async function deleteDiaryEntry(
  params: DeleteDiaryEntryParams
): Promise<DeleteDiaryEntryResult> {
  const { entry, client, onRowStateChange, signal } = params;
  const store = params.store ?? getNutritionStoreForClient(client);
  const canonicalDate = formatLocalDate(params.date);

  onRowStateChange?.('siliniyor');

  try {
    await client.deleteFoodEntry(entry.entryId, { signal });
  } catch (err) {
    const errorCopy = mapFatSecretErrorToTurkish(err);
    onRowStateChange?.('hata', errorCopy.title);
    return {
      status: 'hata',
      day: null,
      errorCopy,
    };
  }

  // Delete confirmed by server -> immediately invalidate today's cache + cached analytics windows.
  await store.invalidateDay(canonicalDate);
  onRowStateChange?.('silindi');

  try {
    const freshDay = await client.getDiary(canonicalDate, { signal });
    const completedAt = params.now ?? Date.now();
    const stored = await store.storeDiaryTruth(freshDay, completedAt);
    const undoRecord = createSingleDeleteUndoRecord(entry, canonicalDate, completedAt);
    return {
      status: 'silindi',
      day: stored.day,
      undoRecord,
    };
  } catch (err) {
    const completedAt = params.now ?? Date.now();
    const undoRecord = createSingleDeleteUndoRecord(entry, canonicalDate, completedAt);
    return {
      status: 'silindi',
      day: null,
      undoRecord,
      refreshErrorCopy: mapFatSecretErrorToTurkish(err),
    };
  }
}

export type UndoDeletedEntryResult =
  | { status: 'expired' }
  | {
      status: 'restored';
      log: LogFoodResponse;
      day: DiaryDay | null;
      refreshErrorCopy?: TurkishErrorCopy;
    }
  | { status: 'failed'; errorCopy: TurkishErrorCopy };

/**
 * Re-creates a recently deleted entry with the exact same `food_id`, `serving_id`,
 * `number_of_units`, `meal`, and `date`.
 *
 * Strict 8-second guard: if called after `record.expiresAt` (or after already consumed),
 * does NOTHING (zero network calls) and never fakes a restore.
 */
export async function undoDeletedEntry(
  record: SingleDeleteUndoRecord,
  client: FatSecretClient,
  options: {
    store?: NutritionStore;
    now?: number;
    signal?: AbortSignal;
  } = {}
): Promise<UndoDeletedEntryResult> {
  const nowMs = options.now ?? Date.now();
  if (!isUndoRecordActive(record, nowMs)) {
    return { status: 'expired' };
  }

  // Consume immediately so double-tap cannot create duplicates.
  record.consumed = true;

  const store = options.store ?? getNutritionStoreForClient(client);
  const { entry, date } = record;

  let servingId = (entry.servingId ?? '').trim();
  let matchedServing: ServingOption | null = null;
  if (!servingId) {
    try {
      const food = await store.getFood(entry.foodId, { signal: options.signal });
      matchedServing = selectDefaultServing(food.servings);
      servingId = matchedServing?.servingId ?? '';
    } catch {
      // Fall through; missing servingId will surface a clean error.
    }
  }

  if (!servingId) {
    return {
      status: 'failed',
      errorCopy: {
        title: 'Kayıt geri alınamadı',
        body: 'Porsiyon kimliği bulunamadığı için kayıt yeniden oluşturulamadı.',
        rowBadge: 'Geri alma hatası',
        isAuthError: false,
        isConfigError: false,
        isRateLimited: false,
        isNetworkOrTimeout: false,
      },
    };
  }

  const baseRequest: LogFoodRequest = {
    date,
    meal: entry.meal,
    foodId: entry.foodId,
    servingId,
    numberOfUnits: entry.numberOfUnits,
    entryName: entry.name,
  };

  let log: LogFoodResponse;
  try {
    log = await client.logFood(baseRequest, { signal: options.signal });
  } catch (err) {
    // Proxy guard F-03 rejects raw `number_of_units` on gram-based servings with
    // `USE_GRAMS_FOR_GRAM_SERVING`. For gram-based servings `number_of_units === grams`,
    // so retrying with `grams: entry.numberOfUnits` reproduces the exact same units!
    if (
      err instanceof FatSecretClientError &&
      err.serverCode === 'USE_GRAMS_FOR_GRAM_SERVING'
    ) {
      try {
        log = await client.logFood(
          {
            date,
            meal: entry.meal,
            foodId: entry.foodId,
            servingId,
            grams: entry.numberOfUnits,
            entryName: entry.name,
          },
          { signal: options.signal }
        );
      } catch (retryErr) {
        return {
          status: 'failed',
          errorCopy: mapFatSecretErrorToTurkish(retryErr),
        };
      }
    } else {
      return {
        status: 'failed',
        errorCopy: mapFatSecretErrorToTurkish(err),
      };
    }
  }

  await store.invalidateDay(date);
  try {
    const freshDay = await client.getDiary(date, { signal: options.signal });
    const stored = await store.storeDiaryTruth(freshDay, nowMs);
    return {
      status: 'restored',
      log,
      day: stored.day,
    };
  } catch (err) {
    return {
      status: 'restored',
      log,
      day: null,
      refreshErrorCopy: mapFatSecretErrorToTurkish(err),
    };
  }
}

// --- 2. Edit Entry Amount & Meal (Using Exact Logging Serving Math) ---

export interface EntryEditModel {
  entry: DiaryEntry;
  serving: ServingOption;
  inputMode: 'grams' | 'count';
  isMlOnly: boolean;
  unitLabel: string;
  /** Prefilled numeric value in the active unit (grams, ml, or serving count). */
  initialAmount: number;
  /** True when `serving` came from authoritative `getFood` metadata rather than synthetic fallback. */
  hasAuthoritativeServing: boolean;
}

function buildSyntheticServingFromEntry(entry: DiaryEntry): ServingOption {
  const desc = (entry.servingDescription ?? '').trim();
  const units = entry.numberOfUnits > 0 ? entry.numberOfUnits : 1;
  const isGramLike =
    /^\s*\d+(?:[.,]\d+)?\s*(?:g|gr|gram|grams)\b/i.test(desc) ||
    desc.toLowerCase() === 'g';
  const isMlLike = /^\s*\d+(?:[.,]\d+)?\s*(?:ml|milliliters?|millilitres?)\b/i.test(desc);

  return {
    servingId: entry.servingId ?? '',
    description: desc || (isGramLike ? `${units} g` : '1 porsiyon'),
    measurementDescription: isGramLike ? 'g' : isMlLike ? 'ml' : undefined,
    metricAmount: isGramLike || isMlLike ? units : undefined,
    metricUnit: isGramLike ? 'g' : isMlLike ? 'ml' : undefined,
    numberOfUnits: units,
    calories: entry.calories,
    protein: entry.protein,
    carbs: entry.carbs,
    fat: entry.fat,
    isGramBased: isGramLike,
    isMlBased: isMlLike,
    supportsGrams: isGramLike,
  };
}

/**
 * Derives the edit-sheet model for a logged `DiaryEntry` using the exact same serving
 * classification and conversion rules as the logging flow (`units.ts`).
 */
export function deriveEntryEditModel(
  entry: DiaryEntry,
  foodDetail: FoodDetail | null
): EntryEditModel {
  const units = entry.numberOfUnits > 0 ? entry.numberOfUnits : 1;
  let serving: ServingOption | undefined;
  let hasAuthoritativeServing = false;

  if (foodDetail && foodDetail.servings.length > 0) {
    if (entry.servingId) {
      serving = foodDetail.servings.find(s => s.servingId === entry.servingId);
    }
    if (serving) {
      hasAuthoritativeServing = true;
    }
  }

  if (!serving) {
    serving = buildSyntheticServingFromEntry(entry);
  }

  if (isGramBasedServing(serving)) {
    return {
      entry,
      serving,
      inputMode: 'grams',
      isMlOnly: false,
      unitLabel: 'g',
      initialAmount: Math.round(units * 10) / 10,
      hasAuthoritativeServing,
    };
  }

  const gramsPerUnit = getServingGramsPerUnit(serving);
  if (gramsPerUnit !== null && gramsPerUnit > 0) {
    const initialGrams = Math.round(units * gramsPerUnit * 10) / 10;
    return {
      entry,
      serving,
      inputMode: 'grams',
      isMlOnly: false,
      unitLabel: 'g',
      initialAmount: initialGrams,
      hasAuthoritativeServing,
    };
  }

  if (isMlBasedServing(serving)) {
    return {
      entry,
      serving,
      inputMode: 'grams',
      isMlOnly: true,
      unitLabel: 'ml',
      initialAmount: Math.round(units * 10) / 10,
      hasAuthoritativeServing,
    };
  }

  return {
    entry,
    serving,
    inputMode: 'count',
    isMlOnly: false,
    unitLabel: serving.measurementDescription || 'porsiyon',
    initialAmount: Math.round(units * 100) / 100,
    hasAuthoritativeServing,
  };
}

/**
 * Recomputes live macros for an edited amount using the exact same serving math
 * as the logging flow (`computeMacrosForAmount`). No free-form macro editing.
 */
export function computeEditedEntryPreview(
  model: EntryEditModel,
  amount: number
): {
  macros: MacroTotals;
  convertedUnits: number | null;
  conversionError: string | null;
} {
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      macros: { calories: 0, protein: 0, carbs: 0, fat: 0 },
      convertedUnits: null,
      conversionError: 'Geçerli bir miktar girin.',
    };
  }

  try {
    let convertedUnits: number;
    if (model.inputMode === 'count') {
      convertedUnits = roundUnits(amount);
    } else if (model.isMlOnly) {
      convertedUnits = mlToUnits(amount, model.serving);
    } else {
      convertedUnits = gramToUnits(amount, model.serving);
    }

    const macros = computeMacrosForAmount(model.serving, amount, model.inputMode);
    return {
      macros,
      convertedUnits,
      conversionError: null,
    };
  } catch (err) {
    return {
      macros: { calories: 0, protein: 0, carbs: 0, fat: 0 },
      convertedUnits: null,
      conversionError:
        err instanceof RangeError
          ? 'Miktar bu porsiyon için çok küçük.'
          : 'Miktar bu porsiyon için dönüştürülemedi.',
    };
  }
}

/**
 * Builds the `EditFoodEntryRequest` payload using the exact same serving-unit mode
 * as `buildLogFoodRequest`.
 */
export function buildEditFoodEntryRequest(params: {
  entry: DiaryEntry;
  model: EntryEditModel;
  amount: number;
  meal: MealType;
  date: string;
}): EditFoodEntryRequest {
  const { entry, model, amount, meal, date } = params;
  const servingId = (entry.servingId || model.serving.servingId || '').trim();
  if (!servingId) {
    throw new Error('Porsiyon kimliği bulunamadı.');
  }

  const base: EditFoodEntryRequest = {
    entryId: entry.entryId,
    date: formatLocalDate(date),
    meal,
    foodId: entry.foodId,
    servingId,
    entryName: entry.name,
  };

  if (model.inputMode === 'count') {
    if (isGramBasedServing(model.serving)) {
      base.grams = amount;
    } else {
      base.numberOfUnits = amount;
    }
  } else if (model.isMlOnly) {
    base.ml = amount;
  } else {
    base.grams = amount;
  }

  return base;
}

export interface EditDiaryEntryParams {
  entry: DiaryEntry;
  model: EntryEditModel;
  amount: number;
  meal: MealType;
  date: string;
  client: FatSecretClient;
  store?: NutritionStore;
  now?: number;
  signal?: AbortSignal;
}

export interface EditDiaryEntryResult {
  edit: EditFoodEntryResponse;
  day: DiaryDay;
  lastSyncedAt: number;
}

/**
 * Executes an entry edit through `nutritionStore.editFoodEntry`, invalidating today's
 * cache and cached analytics windows and returning authoritative server truth.
 */
export async function editDiaryEntry(
  params: EditDiaryEntryParams
): Promise<EditDiaryEntryResult> {
  const store = params.store ?? getNutritionStoreForClient(params.client);
  const request = buildEditFoodEntryRequest({
    entry: params.entry,
    model: params.model,
    amount: params.amount,
    meal: params.meal,
    date: params.date,
  });

  return store.editFoodEntry(request, {
    signal: params.signal,
    now: params.now,
  });
}

// --- 4. Whole Confirm-Session Undo ("Tümünü geri al") ---

export interface SessionSaveUndoRecord {
  kind: 'confirm_session';
  /** Exact `food_entry_id`s created during THIS confirm session (and ONLY these). */
  entryIds: string[];
  date: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
}

export function createSessionSaveUndoRecord(
  entryIds: readonly string[],
  date: string,
  now: number = Date.now(),
  windowMs: number = UNDO_SESSION_WINDOW_MS
): SessionSaveUndoRecord {
  const uniqueIds = [...new Set(entryIds.map(id => id.trim()).filter(Boolean))];
  return {
    kind: 'confirm_session',
    entryIds: uniqueIds,
    date: formatLocalDate(date),
    createdAt: now,
    expiresAt: now + Math.max(0, windowMs),
    consumed: false,
  };
}

export type UndoConfirmSessionResult =
  | { status: 'expired' }
  | {
      status: 'undone' | 'partial' | 'failed';
      deletedEntryIds: string[];
      failedEntryIds: string[];
      day: DiaryDay | null;
      refreshErrorCopy?: TurkishErrorCopy;
    };

/**
 * Deletes ONLY the exact `food_entry_id`s created by a confirm session (never touching
 * any other entry logged today), invalidates today's cache + analytics windows, and
 * re-reads authoritative `GET /diary`.
 */
export async function undoConfirmSession(
  record: SessionSaveUndoRecord,
  client: FatSecretClient,
  options: {
    store?: NutritionStore;
    now?: number;
    signal?: AbortSignal;
  } = {}
): Promise<UndoConfirmSessionResult> {
  const nowMs = options.now ?? Date.now();
  if (!isUndoRecordActive(record, nowMs) || record.entryIds.length === 0) {
    return { status: 'expired' };
  }

  record.consumed = true;

  const store = options.store ?? getNutritionStoreForClient(client);
  const deletedEntryIds: string[] = [];
  const failedEntryIds: string[] = [];

  for (const entryId of record.entryIds) {
    try {
      await client.deleteFoodEntry(entryId, { signal: options.signal });
      deletedEntryIds.push(entryId);
    } catch {
      failedEntryIds.push(entryId);
    }
  }

  if (deletedEntryIds.length === 0) {
    return {
      status: 'failed',
      deletedEntryIds,
      failedEntryIds,
      day: null,
    };
  }

  await store.invalidateDay(record.date);

  let day: DiaryDay | null = null;
  let refreshErrorCopy: TurkishErrorCopy | undefined;
  try {
    const freshDay = await client.getDiary(record.date, { signal: options.signal });
    const stored = await store.storeDiaryTruth(freshDay, nowMs);
    day = stored.day;
  } catch (err) {
    refreshErrorCopy = mapFatSecretErrorToTurkish(err);
  }

  return {
    status: failedEntryIds.length === 0 ? 'undone' : 'partial',
    deletedEntryIds,
    failedEntryIds,
    day,
    ...(refreshErrorCopy ? { refreshErrorCopy } : {}),
  };
}
