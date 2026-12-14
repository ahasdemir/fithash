/**
 * Pure state helpers and actions for the confirm-and-log bottom sheet.
 * Kept framework-free so every state transition, running macro total,
 * CTA gate, partial-failure text preservation, range chip selection,
 * and undo path can be unit-tested.
 */

import { pick } from '../../i18n/core';
import { FatSecretClient } from './client';
import { buildLogFoodRequest, computeItemExpectedUnits } from './logQueue';
import {
  describePreparationChoice,
  resolveServingAssumption,
} from './resolver';
import { CUSTOM_FOOD_TYPE } from './searchCustomFoods';
import { getNutritionStoreForClient } from './store';
import {
  ConfirmItem,
  DiaryDay,
  MacroTotals,
  MealType,
  QueuedResolvedPayload,
  ResolvedFoodCandidate,
} from './types';
import { computeMacrosForAmount } from './units';

export type ConfirmSheetPhase =
  | 'PARSING_AND_RESOLVING'
  | 'REVIEWING'
  | 'CHECKING_DUPLICATES'
  | 'DUPLICATE_WARNING'
  | 'WRITING'
  | 'PARTIAL_FAILURE'
  | 'REFRESH_FAILED'
  | 'PROXY_ERROR';

export interface ConfirmItemCounts {
  /** Non-removed items shown in the sheet. */
  visibleCount: number;
  /** Items that will be sent to POST /log on submit (active, non-written, non-skipped, non-unresolved). */
  writeableCount: number;
  /** Items with no candidate match. */
  unresolvedCount: number;
  /** Items still flagged as needs_review. */
  needsReviewCount: number;
  /** Items with zero/negative amount. */
  invalidAmountCount: number;
  /** Items already committed to FatSecret. */
  writtenCount: number;
  /** Items whose write failed. */
  failedCount: number;
  /** Items skipped due to duplicate detection. */
  skippedCount: number;
  /** Duplicate items explicitly overridden to "Yine de ekle". */
  overriddenDuplicateCount: number;
}

export function getConfirmItemAmount(item: ConfirmItem): number {
  return item.inputMode === 'count' ? item.count : item.grams;
}

export function isItemWriteable(item: ConfirmItem): boolean {
  if (
    item.status === 'removed' ||
    item.status === 'written' ||
    item.status === 'skipped_duplicate' ||
    item.status === 'unresolved'
  ) {
    return false;
  }
  const candidate = item.candidates[item.selectedCandidateIndex];
  if (!candidate) return false;
  return getConfirmItemAmount(item) > 0;
}

export function getConfirmItemCounts(items: readonly ConfirmItem[]): ConfirmItemCounts {
  let visibleCount = 0;
  let writeableCount = 0;
  let unresolvedCount = 0;
  let needsReviewCount = 0;
  let invalidAmountCount = 0;
  let writtenCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let overriddenDuplicateCount = 0;

  for (const item of items) {
    if (item.status === 'removed') continue;
    visibleCount += 1;

    if (item.status === 'written') {
      writtenCount += 1;
      continue;
    }
    if (item.status === 'skipped_duplicate') {
      skippedCount += 1;
      continue;
    }
    if (item.status === 'unresolved' || !item.candidates[item.selectedCandidateIndex]) {
      unresolvedCount += 1;
      continue;
    }
    if (item.status === 'needs_review') {
      needsReviewCount += 1;
    }
    if (item.status === 'failed') {
      failedCount += 1;
    }
    if (item.duplicateMatch && item.allowDuplicate) {
      overriddenDuplicateCount += 1;
    }

    const amount = getConfirmItemAmount(item);
    if (!Number.isFinite(amount) || amount <= 0) {
      invalidAmountCount += 1;
    } else {
      writeableCount += 1;
    }
  }

  return {
    visibleCount,
    writeableCount,
    unresolvedCount,
    needsReviewCount,
    invalidAmountCount,
    writtenCount,
    failedCount,
    skippedCount,
    overriddenDuplicateCount,
  };
}

/**
 * Computes live running macro totals across all included items (written + writeable).
 * Skipped duplicates, removed rows, and unresolved rows are excluded.
 */
export function computeConfirmRunningTotals(items: readonly ConfirmItem[]): MacroTotals {
  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  for (const item of items) {
    if (
      item.status === 'removed' ||
      item.status === 'skipped_duplicate' ||
      item.status === 'unresolved'
    ) {
      continue;
    }
    const candidate = item.candidates[item.selectedCandidateIndex];
    if (!candidate) continue;

    const amount = getConfirmItemAmount(item);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const macros = computeMacrosForAmount(candidate.serving, amount, item.inputMode);
    calories += macros.calories;
    protein += macros.protein;
    carbs += macros.carbs;
    fat += macros.fat;
  }

  return {
    calories: Math.round(calories),
    protein: Math.round(protein * 10) / 10,
    carbs: Math.round(carbs * 10) / 10,
    fat: Math.round(fat * 10) / 10,
  };
}

export interface PrimaryCtaState {
  label: string;
  disabled: boolean;
  hidden?: boolean;
}

/**
 * Derives the single primary CTA button label and disabled state for the current sheet phase.
 */
export function getConfirmPrimaryCta(
  phase: ConfirmSheetPhase,
  items: readonly ConfirmItem[],
  options?: { isConfigError?: boolean }
): PrimaryCtaState {
  const counts = getConfirmItemCounts(items);

  if (phase === 'PARSING_AND_RESOLVING') {
    return { label: pick('Çözümleniyor…', 'Resolving…'), disabled: true };
  }

  if (phase === 'CHECKING_DUPLICATES') {
    return { label: pick('Kontrol ediliyor…', 'Checking…'), disabled: true };
  }

  if (phase === 'WRITING') {
    return { label: pick('Kaydediliyor…', 'Saving…'), disabled: true };
  }

  if (phase === 'REFRESH_FAILED') {
    return { label: pick('Yenile', 'Refresh'), disabled: false };
  }

  if (phase === 'PROXY_ERROR') {
    if (options?.isConfigError) {
      return { label: pick('Tekrar dene', 'Try again'), disabled: true, hidden: true };
    }
    return { label: pick('Tekrar dene', 'Try again'), disabled: false };
  }

  if (phase === 'PARTIAL_FAILURE') {
    const remaining = counts.failedCount;
    return {
      label:
        remaining > 0
          ? pick(
              `Kalan ${remaining} öğeyi tekrar dene`,
              remaining === 1 ? 'Retry remaining 1 item' : `Retry remaining ${remaining} items`
            )
          : pick('Kalan öğeleri tekrar dene', 'Retry remaining items'),
      disabled: remaining === 0 || counts.invalidAmountCount > 0,
    };
  }

  if (phase === 'DUPLICATE_WARNING') {
    if (counts.unresolvedCount > 0 || counts.invalidAmountCount > 0) {
      return { label: pick('Eksik öğeyi tamamla', 'Complete missing item'), disabled: true };
    }
    if (counts.writeableCount === 0) {
      return { label: pick('Kaydedilecek yeni öğe yok', 'No new items to save'), disabled: true };
    }
    // If all writeable items are explicitly overridden duplicates:
    if (counts.overriddenDuplicateCount === counts.writeableCount && counts.overriddenDuplicateCount > 0) {
      return {
        label: pick(`Yine de kaydet (${counts.writeableCount})`, `Save anyway (${counts.writeableCount})`),
        disabled: false,
      };
    }
    if (counts.skippedCount > 0) {
      return {
        label: pick(
          `Yalnızca yeni öğeleri kaydet (${counts.writeableCount})`,
          `Save new items only (${counts.writeableCount})`
        ),
        disabled: false,
      };
    }
    return {
      label: pick(`Yine de kaydet (${counts.writeableCount})`, `Save anyway (${counts.writeableCount})`),
      disabled: false,
    };
  }

  // REVIEWING
  if (counts.unresolvedCount > 0 || counts.invalidAmountCount > 0) {
    return { label: pick('Eksik öğeyi tamamla', 'Complete missing item'), disabled: true };
  }
  if (counts.writeableCount === 0) {
    return { label: pick('Kaydet', 'Save'), disabled: true };
  }
  return {
    label: pick(
      counts.writeableCount === 1
        ? 'Kaydet · 1 öğe'
        : `Kaydet · ${counts.writeableCount} öğe`,
      counts.writeableCount === 1
        ? 'Save · 1 item'
        : `Save · ${counts.writeableCount} items`
    ),
    disabled: false,
  };
}

export function updateConfirmItemAmount(
  items: readonly ConfirmItem[],
  itemId: string,
  value: number
): ConfirmItem[] {
  const safeVal = Number.isFinite(value) && value >= 0 ? value : 0;
  return items.map(item => {
    if (item.id !== itemId || item.status === 'written') return item;
    if (item.inputMode === 'count') {
      return {
        ...item,
        count: safeVal,
        duplicateMatch: undefined,
      };
    }
    return {
      ...item,
      grams: safeVal,
      duplicateMatch: undefined,
    };
  });
}

/**
 * Computes the numeric amount corresponding to a parsed range bound (`min`, `midpoint`, `max`)
 * in the item's active input mode (`grams` or `count`).
 */
export function resolveConfirmRangeBoundValue(
  item: ConfirmItem,
  bound: 'min' | 'midpoint' | 'max'
): number | null {
  const range = item.clause.quantityRange;
  if (!range) return null;
  const rawValue = range[bound];
  if (!Number.isFinite(rawValue) || rawValue <= 0) return null;

  if (range.kind === 'grams') {
    return Math.round(rawValue * 10) / 10;
  }

  // Range is in count units (e.g. "2-3 yumurta")
  if (item.inputMode === 'count') {
    return Math.round(rawValue * 100) / 100;
  }

  const gramsPerUnit = item.servingAssumption?.gramsPerUnit;
  if (gramsPerUnit && gramsPerUnit > 0) {
    return Math.round(rawValue * gramsPerUnit * 10) / 10;
  }

  return Math.round(rawValue * 10) / 10;
}

/**
 * Applies a range bound chip selection (`min`, `midpoint`, or `max`) to a confirm item.
 */
export function applyConfirmItemRangeBound(
  items: readonly ConfirmItem[],
  itemId: string,
  bound: 'min' | 'midpoint' | 'max'
): ConfirmItem[] {
  const target = items.find(i => i.id === itemId);
  if (!target) return [...items];
  const value = resolveConfirmRangeBoundValue(target, bound);
  if (value === null) return [...items];
  return updateConfirmItemAmount(items, itemId, value);
}

export function selectConfirmItemCandidate(
  items: readonly ConfirmItem[],
  itemId: string,
  candidateIndex: number
): ConfirmItem[] {
  return items.map(item => {
    if (item.id !== itemId || item.status === 'written') return item;
    const candidate = item.candidates[candidateIndex];
    if (!candidate) return item;
    const isCustom = candidate.foodType === CUSTOM_FOOD_TYPE;
    const nextInputMode: 'grams' | 'count' =
      candidate.supportsGrams || candidate.isMlBased ? 'grams' : 'count';
    const { assumption } = resolveServingAssumption(item.clause, candidate);
    const preparationChoice = describePreparationChoice({
      candidates: item.candidates,
      selectedIndex: candidateIndex,
      selectionReason: 'user_selected',
    });

    return {
      ...item,
      selectedCandidateIndex: candidateIndex,
      inputMode: nextInputMode,
      grams: nextInputMode === 'grams' && item.grams <= 0 ? 100 : item.grams,
      count: nextInputMode === 'count' && item.count <= 0 ? 1 : item.count,
      status: item.status === 'failed' ? 'failed' : 'user_confirmed',
      reviewReasonCode: undefined,
      reviewReasonLabel: undefined,
      noBrandMatchHint: isCustom ? undefined : item.noBrandMatchHint,
      entryNameOverride: isCustom ? candidate.name : undefined,
      servingAssumption: assumption ?? item.servingAssumption ?? null,
      selectionReason: 'user_selected',
      preparationChoice,
      duplicateMatch: undefined,
      allowDuplicate: false,
      errorReason: undefined,
    };
  });
}

export function replaceConfirmItemCandidate(
  items: readonly ConfirmItem[],
  itemId: string,
  candidate: ResolvedFoodCandidate
): ConfirmItem[] {
  return items.map(item => {
    if (item.id !== itemId || item.status === 'written') return item;
    const isCustom = candidate.foodType === CUSTOM_FOOD_TYPE;
    const existingIdx = item.candidates.findIndex(c => c.foodId === candidate.foodId);
    let nextCandidates: ResolvedFoodCandidate[];
    let nextSelectedIdx: number;
    if (isCustom) {
      // Saved custom foods always rank first at index 0.
      const others = item.candidates.filter(c => c.foodId !== candidate.foodId);
      nextCandidates = [candidate, ...others.slice(0, 2)];
      nextSelectedIdx = 0;
    } else if (existingIdx >= 0) {
      nextCandidates = item.candidates.map((c, idx) => (idx === existingIdx ? candidate : c));
      nextSelectedIdx = existingIdx;
    } else {
      nextCandidates = [candidate, ...item.candidates.slice(0, 2)];
      nextSelectedIdx = 0;
    }
    const nextInputMode: 'grams' | 'count' =
      candidate.supportsGrams || candidate.isMlBased ? 'grams' : 'count';
    const { assumption } = resolveServingAssumption(item.clause, candidate);
    const preparationChoice = describePreparationChoice({
      candidates: nextCandidates,
      selectedIndex: nextSelectedIdx,
      selectionReason: 'user_selected',
    });

    return {
      ...item,
      candidates: nextCandidates,
      selectedCandidateIndex: nextSelectedIdx,
      inputMode: nextInputMode,
      grams: nextInputMode === 'grams' && item.grams <= 0 ? 100 : item.grams,
      count: nextInputMode === 'count' && item.count <= 0 ? 1 : item.count,
      status: item.status === 'failed' ? 'failed' : 'user_confirmed',
      reviewReasonCode: undefined,
      reviewReasonLabel: undefined,
      noBrandMatchHint: isCustom ? undefined : item.noBrandMatchHint,
      entryNameOverride: isCustom ? candidate.name : undefined,
      servingAssumption: assumption ?? item.servingAssumption ?? null,
      selectionReason: 'user_selected',
      preparationChoice,
      duplicateMatch: undefined,
      allowDuplicate: false,
      errorReason: undefined,
    };
  });
}

export function toggleConfirmItemDuplicateSkip(
  items: readonly ConfirmItem[],
  itemId: string
): ConfirmItem[] {
  return items.map(item => {
    if (item.id !== itemId || !item.duplicateMatch) return item;
    if (item.status === 'skipped_duplicate') {
      return {
        ...item,
        status: 'user_confirmed',
        allowDuplicate: true,
      };
    }
    return {
      ...item,
      status: 'skipped_duplicate',
      allowDuplicate: false,
    };
  });
}

export function removeConfirmItem(
  items: readonly ConfirmItem[],
  itemId: string
): ConfirmItem[] {
  return items.map(item => {
    if (item.id !== itemId || item.status === 'written') return item;
    return {
      ...item,
      status: 'removed',
    };
  });
}

export interface ConfirmSheetItemsState {
  items: ConfirmItem[];
  pendingAutoDismiss: boolean;
}

export type ConfirmItemsAction =
  | { type: 'RESET'; items: ConfirmItem[] }
  | { type: 'SET'; items: ConfirmItem[] }
  | { type: 'REMOVE_ITEM'; itemId: string }
  | { type: 'CLEAR_AUTO_DISMISS' };

/**
 * Pure transition for removing an item from the confirm sheet.
 * Computes `shouldDismiss` without invoking timers, callbacks, or console writes,
 * so React StrictMode double-invocations remain strictly side-effect-free.
 */
export function reduceRemoveConfirmItem(
  items: readonly ConfirmItem[],
  itemId: string
): { items: ConfirmItem[]; shouldDismiss: boolean } {
  const next = removeConfirmItem(items, itemId);
  const counts = getConfirmItemCounts(next);
  return {
    items: next,
    shouldDismiss: counts.visibleCount === 0 && counts.writtenCount === 0,
  };
}

/**
 * Pure reducer managing confirm-sheet items and auto-dismiss intent.
 */
export function confirmItemsReducer(
  state: ConfirmSheetItemsState,
  action: ConfirmItemsAction
): ConfirmSheetItemsState {
  switch (action.type) {
    case 'RESET':
      return { items: action.items, pendingAutoDismiss: false };
    case 'SET':
      return { items: action.items, pendingAutoDismiss: state.pendingAutoDismiss };
    case 'REMOVE_ITEM': {
      const result = reduceRemoveConfirmItem(state.items, action.itemId);
      return {
        items: result.items,
        pendingAutoDismiss: state.pendingAutoDismiss || result.shouldDismiss,
      };
    }
    case 'CLEAR_AUTO_DISMISS':
      return state.pendingAutoDismiss ? { ...state, pendingAutoDismiss: false } : state;
  }
}

/**
 * Reconstructs composer text containing ONLY failed / unresolved clauses so
 * partial-failure dismissal clears written items and preserves unlogged ones.
 */
export function buildRemainingFailedComposerText(items: readonly ConfirmItem[]): string {
  return items
    .filter(item => item.status === 'failed' || item.status === 'unresolved')
    .map(item => item.clause.raw.trim())
    .filter(Boolean)
    .join(', ');
}

/**
 * Builds resolved offline payloads for items that are ready to write (used when
 * user taps "Sıraya al" during a proxy outage after candidate review).
 */
export function buildQueuedPayloadsFromConfirmItems(
  items: readonly ConfirmItem[],
  date: string,
  meal: MealType
): QueuedResolvedPayload[] {
  const payloads: QueuedResolvedPayload[] = [];
  for (const item of items) {
    if (!isItemWriteable(item)) continue;
    const candidate = item.candidates[item.selectedCandidateIndex];
    if (!candidate) continue;
    try {
      const request = buildLogFoodRequest(item, date, meal);
      let expectedUnits: number | undefined;
      try {
        expectedUnits = computeItemExpectedUnits(item);
      } catch {
        // Fall back to request.numberOfUnits at replay time.
      }
      payloads.push({
        id: item.id,
        idempotencyKey: item.idempotencyKey,
        name: candidate.name,
        request,
        ...(expectedUnits !== undefined && Number.isFinite(expectedUnits) && expectedUnits > 0
          ? { expectedUnits }
          : {}),
      });
    } catch {
      // Skip items with invalid conversion.
    }
  }
  return payloads;
}

export interface UndoCommittedResult {
  deletedCount: number;
  failedDeleteCount: number;
  diary: DiaryDay | null;
}

/**
 * Deletes every `written` entry from the current confirm session via
 * `DELETE /diary/:entryId` and re-reads `GET /diary` as the single source of truth.
 */
export async function undoCommittedConfirmItems(
  items: readonly ConfirmItem[],
  date: string,
  client: FatSecretClient
): Promise<UndoCommittedResult> {
  let deletedCount = 0;
  let failedDeleteCount = 0;

  for (const item of items) {
    if (item.status !== 'written' || !item.writtenEntryId) continue;
    try {
      await client.deleteFoodEntry(item.writtenEntryId);
      deletedCount += 1;
    } catch {
      failedDeleteCount += 1;
    }
  }

  let diary: DiaryDay | null = null;
  if (deletedCount > 0) {
    const store = getNutritionStoreForClient(client);
    await store.invalidateDay(date);
    try {
      diary = await client.getDiary(date);
      await store.storeDiaryTruth(diary);
    } catch {
      diary = null;
    }
  }

  return { deletedCount, failedDeleteCount, diary };
}
