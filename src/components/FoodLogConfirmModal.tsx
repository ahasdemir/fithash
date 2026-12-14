import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeColors, useTheme } from '../theme';
import { AppLanguage, translateMealType, useI18n } from '../i18n';
import {
  COMPOSER_MEAL_ORDER,
  COMPOSER_MIN_TOUCH_TARGET,
  CUSTOM_FOOD_UI_COPY,
  ConfirmItem,
  ConfirmSheetPhase,
  DiaryDay,
  FatSecretClient,
  MealType,
  QueuedResolvedPayload,
  ResolvedFoodCandidate,
  TurkishErrorCopy,
  applyConfirmItemRangeBound,
  bindCustomFoodToCandidate,
  buildQueuedPayloadsFromConfirmItems,
  buildRemainingFailedComposerText,
  computeConfirmRunningTotals,
  confirmItemsReducer,
  customFoodToSearchResult,
  detectDuplicateConfirmItems,
  executeConfirmWrite,
  formatConfirmItemAmount,
  getConfirmItemCounts,
  getConfirmPrimaryCta,
  getNutritionStoreForClient,
  hydrateSearchResultCandidate,
  mapFatSecretErrorToTurkish,
  replaceConfirmItemCandidate,
  selectConfirmItemCandidate,
  toggleConfirmItemDuplicateSkip,
  undoCommittedConfirmItems,
  updateConfirmItemAmount,
} from '../services/fatsecret';
import { FoodLogItemRow } from './FoodLogItemRow';
import { FoodSearchFallbackModal } from './FoodSearchFallbackModal';

function getFullMealLabel(meal: MealType, language: AppLanguage): string {
  if (language === 'en') {
    if (meal === 'Breakfast') return 'Breakfast';
    if (meal === 'Lunch') return 'Lunch';
    if (meal === 'Dinner') return 'Dinner';
    return 'Snack';
  }
  if (meal === 'Breakfast') return 'Kahvaltı';
  if (meal === 'Lunch') return 'Öğle Yemeği';
  if (meal === 'Dinner') return 'Akşam Yemeği';
  return 'Ara Öğün';
}

function formatFractionCount(total: number, part: number, language: AppLanguage): string {
  if (language === 'en') {
    return `${part} of ${total} items logged`;
  }
  const lastDigit = Math.abs(part) % 10;
  let suffix = "'i";
  if (lastDigit === 2 || lastDigit === 7) suffix = "'si";
  else if (lastDigit === 6) suffix = "'sı";
  else if (lastDigit === 9 || lastDigit === 0) suffix = "'u";
  else if (lastDigit === 3 || lastDigit === 4) suffix = "'ü";
  return `${total} öğeden ${part}${suffix} kaydedildi`;
}

function formatMacro(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function toDisplayTitleCase(value: string, locale: string): string {
  return value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toLocaleUpperCase(locale) + word.slice(1))
    .join(' ');
}

export interface FoodLogConfirmModalProps {
  visible: boolean;
  sessionKey: string;
  date: string;
  isToday: boolean;
  meal: MealType;
  onChangeMeal: (meal: MealType) => void;
  rawText: string;
  initialPhase: ConfirmSheetPhase;
  initialItems: ConfirmItem[];
  initialError: TurkishErrorCopy | null;
  /** Optional flag to focus & select the first item's amount input immediately (e.g. one-tap recent re-log). */
  autoFocusFirstAmount?: boolean;
  /** Optional short Turkish info banner (e.g. AI fallback or partial auto-log summary). */
  infoBanner?: string | null;
  client: FatSecretClient;
  onRetryResolve: () => void;
  onDiaryUpdated: (diary: DiaryDay) => void;
  onComplete: (summary: {
    writtenCount: number;
    skippedCount: number;
    writtenEntryIds: string[];
    diary: DiaryDay | null;
  }) => void;
  /** Called on cancel or partial-failure close. Passes remaining failed text if partial writes occurred. */
  onDismiss: (remainingFailedText: string | null) => void;
  onQueueResolved: (payloads: QueuedResolvedPayload[], meal: MealType) => Promise<void>;
  onSaveRawDraft: (rawText: string, meal: MealType) => Promise<void>;
}

export const FoodLogConfirmModal: React.FC<FoodLogConfirmModalProps> = ({
  visible,
  sessionKey,
  date,
  isToday,
  meal,
  onChangeMeal,
  rawText,
  initialPhase,
  initialItems,
  initialError,
  autoFocusFirstAmount = false,
  infoBanner = null,
  client,
  onRetryResolve,
  onDiaryUpdated,
  onComplete,
  onDismiss,
  onQueueResolved,
  onSaveRawDraft,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const cachedClient = useMemo(
    () => getNutritionStoreForClient(client).asCachedClient(),
    [client]
  );

  const [phase, setPhase] = useState<ConfirmSheetPhase>(initialPhase);
  const [itemsState, setItemsState] = useState(() => ({
    items: initialItems,
    pendingAutoDismiss: false,
  }));
  const items = itemsState.items;
  const setItems = useCallback((updater: React.SetStateAction<ConfirmItem[]>) => {
    setItemsState(prev => ({
      ...prev,
      items: typeof updater === 'function' ? updater(prev.items) : updater,
    }));
  }, []);
  const [errorCopy, setErrorCopy] = useState<TurkishErrorCopy | null>(initialError);
  const [customSavedNotice, setCustomSavedNotice] = useState<string | null>(null);
  const [showMealPicker, setShowMealPicker] = useState(false);
  const [manualSearchItemId, setManualSearchItemId] = useState<string | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);
  const [isRefreshingAfterWrite, setIsRefreshingAfterWrite] = useState(false);
  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);

  const preCheckedDiaryRef = useRef<DiaryDay | null>(null);
  const isBusyRef = useRef(false);

  // Sync incoming session / resolve state transitions from parent
  useEffect(() => {
    setPhase(initialPhase);
    setItemsState(prev => confirmItemsReducer(prev, { type: 'RESET', items: initialItems }));
    setErrorCopy(initialError);
    setCustomSavedNotice(null);
    setShowMealPicker(false);
    setManualSearchItemId(null);
    preCheckedDiaryRef.current = null;
    isBusyRef.current = false;
  }, [sessionKey, initialPhase, initialItems, initialError]);

  // Perform auto-dismiss in an effect rather than inside a state updater (React StrictMode safe)
  useEffect(() => {
    if (!itemsState.pendingAutoDismiss) return;
    setItemsState(prev => confirmItemsReducer(prev, { type: 'CLEAR_AUTO_DISMISS' }));
    onDismiss(null);
  }, [itemsState.pendingAutoDismiss, onDismiss]);

  // Android fallback keyboard inset listener inside Modal window
  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) {
      setAndroidKeyboardHeight(0);
      return;
    }
    const showSub = Keyboard.addListener('keyboardDidShow', evt => {
      setAndroidKeyboardHeight(evt.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setAndroidKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  const counts = useMemo(() => getConfirmItemCounts(items), [items]);
  const totals = useMemo(() => computeConfirmRunningTotals(items), [items]);
  const primaryCta = useMemo(
    () =>
      getConfirmPrimaryCta(phase, items, {
        isConfigError: errorCopy?.isConfigError ?? false,
      }),
    [phase, items, errorCopy, language]
  );

  const isLocked =
    phase === 'PARSING_AND_RESOLVING' ||
    phase === 'CHECKING_DUPLICATES' ||
    phase === 'WRITING' ||
    isUndoing ||
    isRefreshingAfterWrite;

  const canChangeMeal =
    !isLocked &&
    counts.writtenCount === 0 &&
    phase !== 'PARTIAL_FAILURE' &&
    phase !== 'REFRESH_FAILED';

  const visibleItems = useMemo(
    () => items.filter(item => item.status !== 'removed'),
    [items]
  );

  const manualSearchItem = useMemo(
    () => items.find(i => i.id === manualSearchItemId) ?? null,
    [items, manualSearchItemId]
  );

  const handleRequestClose = useCallback(() => {
    if (isLocked) return;
    if (phase === 'PARTIAL_FAILURE' || counts.writtenCount > 0) {
      const remaining = buildRemainingFailedComposerText(items);
      onDismiss(remaining);
    } else {
      onDismiss(null);
    }
  }, [isLocked, phase, counts.writtenCount, items, onDismiss]);

  const runBatchWrite = useCallback(
    async (itemsToWrite: ConfirmItem[], preCheckedDiary?: DiaryDay) => {
      if (isBusyRef.current) return;
      isBusyRef.current = true;
      setPhase('WRITING');
      setErrorCopy(null);

      try {
        const result = await executeConfirmWrite({
          sessionKey,
          date,
          meal,
          items: itemsToWrite,
          client,
          preCheckedDiary,
          onItemsUpdated: updated => setItems(updated),
        });

        setItems(result.items);

        if (result.diary) {
          onDiaryUpdated(result.diary);
        }

        if (result.failedCount === 0 && result.diaryRefreshError === null) {
          const writtenEntryIds = result.items
            .filter(i => i.status === 'written' && typeof i.writtenEntryId === 'string' && i.writtenEntryId.trim().length > 0)
            .map(i => i.writtenEntryId!.trim());
          onComplete({
            writtenCount: result.writtenCount,
            skippedCount: result.skippedCount,
            writtenEntryIds,
            diary: result.diary,
          });
          return;
        }

        if (result.failedCount === 0 && result.diaryRefreshError !== null) {
          setErrorCopy(result.diaryRefreshError);
          setPhase('REFRESH_FAILED');
          return;
        }

        if (result.writtenCount > 0 && result.failedCount > 0) {
          setErrorCopy(result.fatalError);
          setPhase('PARTIAL_FAILURE');
          return;
        }

        // 0 written, >= 1 failed (or pre-write GET /diary failed)
        setErrorCopy(result.fatalError ?? mapFatSecretErrorToTurkish(new Error('network')));
        setPhase('PROXY_ERROR');
      } finally {
        isBusyRef.current = false;
      }
    },
    [sessionKey, date, meal, client, onDiaryUpdated, onComplete]
  );

  const handleCheckDuplicatesAndWrite = useCallback(async () => {
    if (isBusyRef.current) return;
    isBusyRef.current = true;
    setPhase('CHECKING_DUPLICATES');
    setErrorCopy(null);

    let liveDiary: DiaryDay;
    try {
      liveDiary = await client.getDiary(date);
    } catch (err) {
      isBusyRef.current = false;
      setErrorCopy(mapFatSecretErrorToTurkish(err));
      setPhase('PROXY_ERROR');
      return;
    }

    const { items: annotated, duplicateCount } = detectDuplicateConfirmItems(
      items,
      meal,
      liveDiary
    );
    preCheckedDiaryRef.current = liveDiary;
    setItems(annotated);
    isBusyRef.current = false;

    if (duplicateCount > 0) {
      setPhase('DUPLICATE_WARNING');
      return;
    }

    await runBatchWrite(annotated, liveDiary);
  }, [client, date, items, meal, runBatchWrite]);

  const handleRefreshAfterWrite = useCallback(async () => {
    if (isRefreshingAfterWrite) return;
    setIsRefreshingAfterWrite(true);
    try {
      const fresh = await client.getDiary(date);
      await getNutritionStoreForClient(client).storeDiaryTruth(fresh);
      onDiaryUpdated(fresh);
      const writtenEntryIds = items
        .filter(i => i.status === 'written' && typeof i.writtenEntryId === 'string' && i.writtenEntryId.trim().length > 0)
        .map(i => i.writtenEntryId!.trim());
      onComplete({
        writtenCount: counts.writtenCount,
        skippedCount: counts.skippedCount,
        writtenEntryIds,
        diary: fresh,
      });
    } catch (err) {
      setErrorCopy(mapFatSecretErrorToTurkish(err));
    } finally {
      setIsRefreshingAfterWrite(false);
    }
  }, [
    isRefreshingAfterWrite,
    client,
    date,
    onDiaryUpdated,
    onComplete,
    items,
    counts.writtenCount,
    counts.skippedCount,
  ]);

  const handleUndoCommitted = useCallback(async () => {
    if (isUndoing) return;
    setIsUndoing(true);
    try {
      const result = await undoCommittedConfirmItems(items, date, client);
      if (result.diary) {
        onDiaryUpdated(result.diary);
      }
      if (result.failedDeleteCount === 0) {
        onDismiss(null);
      } else {
        setErrorCopy({
          title: pick('Bazı kayıtlar geri alınamadı', 'Some entries could not be undone'),
          body: pick(
            `${result.deletedCount} kayıt silindi, ${result.failedDeleteCount} kayıt silinemedi. Günlüğü yenileyip kontrol et.`,
            `${result.deletedCount} entries deleted, ${result.failedDeleteCount} could not be deleted. Refresh the diary and check.`
          ),
          rowBadge: pick('Geri alma hatası', 'Undo error'),
          isAuthError: false,
          isConfigError: false,
          isRateLimited: false,
          isNetworkOrTimeout: true,
        });
      }
    } finally {
      setIsUndoing(false);
    }
  }, [isUndoing, items, date, client, onDiaryUpdated, onDismiss, pick]);

  const handlePrimaryPress = useCallback(() => {
    Keyboard.dismiss();

    if (phase === 'REVIEWING') {
      handleCheckDuplicatesAndWrite();
      return;
    }

    if (phase === 'DUPLICATE_WARNING') {
      runBatchWrite(items, preCheckedDiaryRef.current ?? undefined);
      return;
    }

    if (phase === 'PARTIAL_FAILURE') {
      // Pass undefined preCheckedDiary so retry always fetches fresh GET /diary & reconciles ambiguous writes.
      runBatchWrite(items, undefined);
      return;
    }

    if (phase === 'REFRESH_FAILED') {
      handleRefreshAfterWrite();
      return;
    }

    if (phase === 'PROXY_ERROR') {
      if (visibleItems.length === 0) {
        onRetryResolve();
      } else if (counts.failedCount > 0 || counts.writtenCount > 0) {
        runBatchWrite(items, undefined);
      } else {
        handleCheckDuplicatesAndWrite();
      }
    }
  }, [
    phase,
    items,
    visibleItems.length,
    counts.failedCount,
    counts.writtenCount,
    handleCheckDuplicatesAndWrite,
    runBatchWrite,
    handleRefreshAfterWrite,
    onRetryResolve,
  ]);

  const handleQueuePress = useCallback(async () => {
    const payloads = buildQueuedPayloadsFromConfirmItems(items, date, meal);
    if (payloads.length > 0) {
      await onQueueResolved(payloads, meal);
    } else if (rawText.trim().length > 0) {
      await onSaveRawDraft(rawText.trim(), meal);
    }
  }, [items, date, meal, rawText, onQueueResolved, onSaveRawDraft]);

  const handleChangeAmount = useCallback((itemId: string, value: number) => {
    setItems(prev => updateConfirmItemAmount(prev, itemId, value));
  }, []);

  const handleSelectRangeBound = useCallback(
    (itemId: string, bound: 'min' | 'midpoint' | 'max') => {
      setItems(prev => applyConfirmItemRangeBound(prev, itemId, bound));
    },
    []
  );

  const handleSelectCandidate = useCallback((itemId: string, candIdx: number) => {
    setItems(prev => selectConfirmItemCandidate(prev, itemId, candIdx));
  }, []);

  const handleRemoveItem = useCallback((itemId: string) => {
    setItemsState(prev =>
      confirmItemsReducer(prev, { type: 'REMOVE_ITEM', itemId })
    );
  }, []);

  const handleToggleSkipDuplicate = useCallback((itemId: string) => {
    setItems(prev => toggleConfirmItemDuplicateSkip(prev, itemId));
  }, []);

  const handleManualCandidatePicked = useCallback(
    (candidate: ResolvedFoodCandidate) => {
      if (!manualSearchItemId) return;
      setItems(prev => replaceConfirmItemCandidate(prev, manualSearchItemId, candidate));
      setManualSearchItemId(null);
    },
    [manualSearchItemId]
  );

  const handleSaveCustomBrand = useCallback(
    async (itemId: string, candidate: ResolvedFoodCandidate) => {
      const targetItem = items.find(i => i.id === itemId);
      if (!targetItem) return;

      const rawDisplay = targetItem.clause.foodName || targetItem.clause.raw || candidate.name;
      const rawBrand =
        targetItem.clause.matchedBrand ||
        rawDisplay.split(/\s+/).filter(Boolean)[0] ||
        pick('Özel', 'Custom');

      const displayName = toDisplayTitleCase(rawDisplay, locale);
      const brandName = toDisplayTitleCase(rawBrand, locale);

      const saved = await bindCustomFoodToCandidate({
        displayName,
        brandName,
        aliases: [targetItem.clause.foodName, targetItem.clause.raw].filter(
          (a): a is string => Boolean(a && a.trim())
        ),
        candidate,
      });

      const hydratedCustom = await hydrateSearchResultCandidate(
        customFoodToSearchResult(saved),
        cachedClient,
        targetItem.clause.isLiquid
      );
      if (hydratedCustom) {
        setItems(prev => replaceConfirmItemCandidate(prev, itemId, hydratedCustom));
        setCustomSavedNotice(pick(CUSTOM_FOOD_UI_COPY.savedNotice, 'Custom food saved.'));
      }
    },
    [items, cachedClient, locale, pick]
  );

  const mealFullLabel = getFullMealLabel(meal, language);

  // Duplicate warning banner copy (exact Turkish copy from UI spec §4.2)
  const duplicateBannerBody = useMemo(() => {
    if (phase !== 'DUPLICATE_WARNING') return null;
    const dupItems = visibleItems.filter(i => Boolean(i.duplicateMatch));
    const mealName = getFullMealLabel(meal, language);
    if (dupItems.length === visibleItems.length && dupItems.length > 0) {
      return pick(
        `Bu öğeler ${mealName} öğününde zaten kayıtlı görünüyor. Çift kayıt eklemek istiyor musun?`,
        `These items already appear logged in ${mealName}. Do you want to add duplicates?`
      );
    }
    const first = dupItems[0];
    if (first) {
      const cand = first.candidates[first.selectedCandidateIndex];
      const name = cand?.name ?? first.clause.foodName;
      const amt = formatConfirmItemAmount(first, cand);
      return pick(
        `${mealName} öğününde "${name} (${amt})" zaten kayıtlı. İşaretli ${
          dupItems.length === 1 ? 'öğe atlanacak' : 'öğeler atlanacak'
        }; istersen yine de ekleyebilirsin.`,
        `"${name} (${amt})" is already logged in ${mealName}. Highlighted ${
          dupItems.length === 1 ? 'item will be skipped' : 'items will be skipped'
        }; you can still add ${dupItems.length === 1 ? 'it' : 'them'} if you want.`
      );
    }
    return pick(
      `${mealName} öğününde benzer kayıt zaten var.`,
      `A similar entry already exists in ${mealName}.`
    );
  }, [phase, visibleItems, meal, language, pick]);

  const footerHint = useMemo(() => {
    if (phase === 'WRITING') {
      return pick("FatSecret'a sırayla kaydediliyor…", 'Saving to FatSecret…');
    }
    if (phase === 'CHECKING_DUPLICATES') {
      return pick(
        'Günlükteki mevcut kayıtlar kontrol ediliyor…',
        'Checking existing diary entries…'
      );
    }
    if (phase === 'REVIEWING' && counts.needsReviewCount > 0) {
      return pick(
        'Vurgulanan öğeleri kontrol et veya doğrudan kaydet.',
        'Review highlighted items or save directly.'
      );
    }
    return null;
  }, [phase, counts.needsReviewCount, pick]);

  const hasResolvedQueueableItems = useMemo(
    () => buildQueuedPayloadsFromConfirmItems(items, date, meal).length > 0,
    [items, date, meal]
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleRequestClose}
    >
      <View style={styles.scrim}>
        <TouchableOpacity
          style={styles.scrimBackdrop}
          activeOpacity={1}
          onPress={handleRequestClose}
          disabled={isLocked}
        />

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[
            styles.sheetOuter,
            Platform.OS === 'android' && androidKeyboardHeight > 0
              ? { marginBottom: Math.min(androidKeyboardHeight * 0.15, 48) }
              : null,
          ]}
        >
          <View style={styles.sheet}>
            {/* Drag Handle */}
            <View style={styles.handleWrap}>
              <View style={styles.handle} />
            </View>

            {/* Sticky Header: Meal/Date Chip + Live Running Macro Totals */}
            <View style={styles.stickyHeader}>
              <View style={styles.headerTopRow}>
                <TouchableOpacity
                  style={styles.mealChip}
                  onPress={() => {
                    if (canChangeMeal) setShowMealPicker(prev => !prev);
                  }}
                  disabled={!canChangeMeal}
                  activeOpacity={0.75}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  accessibilityRole="button"
                  accessibilityLabel={pick(
                    `Öğün seçimi: ${mealFullLabel}`,
                    `Meal selection: ${mealFullLabel}`
                  )}
                >
                  <Text style={styles.mealChipText} numberOfLines={1} ellipsizeMode="tail">
                    {mealFullLabel} · {isToday ? pick('Bugün', 'Today') : date}
                  </Text>
                  {canChangeMeal ? (
                    <Ionicons
                      name={showMealPicker ? 'chevron-up' : 'chevron-down'}
                      size={14}
                      color={colors.textSecondary}
                      accessible={false}
                      importantForAccessibility="no"
                    />
                  ) : null}
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handleRequestClose}
                  disabled={isLocked}
                  style={[styles.closeBtn, isLocked && { opacity: 0.35 }]}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                  accessibilityLabel={pick('Onay penceresini kapat', 'Close review sheet')}
                >
                  <Ionicons
                    name="close"
                    size={18}
                    color={colors.textSecondary}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                </TouchableOpacity>
              </View>

              {/* Inline 4-pill meal override strip */}
              {showMealPicker && canChangeMeal ? (
                <View style={styles.inlineMealStrip} accessibilityRole="radiogroup">
                  {COMPOSER_MEAL_ORDER.map(m => {
                    const selected = m === meal;
                    return (
                      <TouchableOpacity
                        key={m}
                        style={[
                          styles.inlineMealPill,
                          selected && styles.inlineMealPillSelected,
                        ]}
                        onPress={() => {
                          onChangeMeal(m);
                          setShowMealPicker(false);
                          if (phase === 'DUPLICATE_WARNING') {
                            setPhase('REVIEWING');
                          }
                        }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                      >
                        <Text
                          style={[
                            styles.inlineMealPillText,
                            selected && styles.inlineMealPillTextSelected,
                          ]}
                          numberOfLines={1}
                          ellipsizeMode="tail"
                        >
                          {translateMealType(m.toLowerCase(), language)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : null}

              {/* Live Running Totals Strip */}
              <View
                style={styles.totalsRow}
                accessibilityRole="summary"
                accessibilityLiveRegion="polite"
                accessibilityLabel={pick(
                  `Toplam ${totals.calories} kalori, ${formatMacro(totals.protein)} gram protein, ${formatMacro(totals.carbs)} gram karbonhidrat, ${formatMacro(totals.fat)} gram yağ`,
                  `Total ${totals.calories} calories, ${formatMacro(totals.protein)} grams protein, ${formatMacro(totals.carbs)} grams carbs, ${formatMacro(totals.fat)} grams fat`
                )}
              >
                <View style={styles.totalKcalGroup}>
                  <Text style={styles.totalKcalValue}>{totals.calories}</Text>
                  <Text style={styles.totalKcalUnit}>kcal</Text>
                </View>

                <View style={styles.macroPillsRow}>
                  <View style={[styles.macroPill, { backgroundColor: colors.pastel.blueBg }]}>
                    <Text style={[styles.macroPillText, { color: colors.pastel.blue }]}>
                      P {formatMacro(totals.protein)}g
                    </Text>
                  </View>
                  <View style={[styles.macroPill, { backgroundColor: colors.pastel.amberBg }]}>
                    <Text style={[styles.macroPillText, { color: colors.pastel.amber }]}>
                      {pick('K', 'C')} {formatMacro(totals.carbs)}g
                    </Text>
                  </View>
                  <View style={[styles.macroPill, { backgroundColor: colors.pastel.roseBg }]}>
                    <Text style={[styles.macroPillText, { color: colors.pastel.rose }]}>
                      {pick('Y', 'F')} {formatMacro(totals.fat)}g
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {/* Scrollable Body */}
            <ScrollView
              style={styles.bodyScroll}
              contentContainerStyle={styles.bodyContent}
              keyboardShouldPersistTaps="handled"
            >
              {/* Optional Info Banner (AI fallback / partial auto-log notice) */}
              {infoBanner ? (
                <View
                  style={[
                    styles.alertBanner,
                    {
                      backgroundColor: colors.pastel.blueBg,
                      borderColor: colors.pastel.blue,
                    },
                  ]}
                  accessibilityLiveRegion="polite"
                >
                  <Ionicons
                    name="information-circle-outline"
                    size={16}
                    color={colors.pastel.blue}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.alertBannerTextCol}>
                    <Text style={styles.alertBannerBody}>{infoBanner}</Text>
                  </View>
                </View>
              ) : null}

              {/* Custom Brand Saved Notice */}
              {customSavedNotice ? (
                <View
                  style={[
                    styles.alertBanner,
                    {
                      backgroundColor: colors.pastel.greenBg,
                      borderColor: colors.pastel.green,
                    },
                  ]}
                  accessibilityLiveRegion="polite"
                >
                  <Ionicons
                    name="checkmark-circle"
                    size={16}
                    color={colors.pastel.green}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.alertBannerTextCol}>
                    <Text style={[styles.alertBannerTitle, { color: colors.pastel.green }]}>
                      {pick(CUSTOM_FOOD_UI_COPY.badgeLabel, 'Custom')}
                    </Text>
                    <Text style={styles.alertBannerBody}>{customSavedNotice}</Text>
                  </View>
                </View>
              ) : null}

              {/* Phase Banner: DUPLICATE_WARNING */}
              {phase === 'DUPLICATE_WARNING' && duplicateBannerBody ? (
                <View
                  style={[
                    styles.alertBanner,
                    {
                      backgroundColor: colors.pastel.amberBg,
                      borderColor: colors.pastel.amber,
                    },
                  ]}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="assertive"
                >
                  <Ionicons
                    name="warning-outline"
                    size={16}
                    color={colors.pastel.amber}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.alertBannerTextCol}>
                    <Text style={[styles.alertBannerTitle, { color: colors.pastel.amber }]}>
                      {pick('Benzer kayıt bugün zaten var', 'Similar entry already logged today')}
                    </Text>
                    <Text style={styles.alertBannerBody}>{duplicateBannerBody}</Text>
                  </View>
                </View>
              ) : null}

              {/* Phase Banner: PARTIAL_FAILURE */}
              {phase === 'PARTIAL_FAILURE' ? (
                <View
                  style={[
                    styles.alertBanner,
                    {
                      backgroundColor: colors.pastel.roseBg,
                      borderColor: colors.pastel.rose,
                    },
                  ]}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="assertive"
                >
                  <Ionicons
                    name="alert-circle-outline"
                    size={16}
                    color={colors.pastel.rose}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.alertBannerTextCol}>
                    <Text style={[styles.alertBannerTitle, { color: colors.pastel.rose }]}>
                      {formatFractionCount(
                        counts.writtenCount + counts.failedCount,
                        counts.writtenCount,
                        language
                      )}
                    </Text>
                    <Text style={styles.alertBannerBody}>
                      {pick(
                        `${counts.failedCount} öğe FatSecret'a yazılamadı. Kaydedilenler günlüğüne eklendi; yalnızca kalan ${
                          counts.failedCount === 1 ? 'öğe' : 'öğeler'
                        } tekrar denenecek.`,
                        `${counts.failedCount} ${
                          counts.failedCount === 1 ? 'item' : 'items'
                        } could not be saved to FatSecret. Saved items are in your diary; only the remaining ${
                          counts.failedCount === 1 ? 'item' : 'items'
                        } will be retried.`
                      )}
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* Phase Banner: REFRESH_FAILED */}
              {phase === 'REFRESH_FAILED' ? (
                <View
                  style={[
                    styles.alertBanner,
                    {
                      backgroundColor: colors.pastel.amberBg,
                      borderColor: colors.pastel.amber,
                    },
                  ]}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="assertive"
                >
                  <Ionicons
                    name="checkmark-done-outline"
                    size={16}
                    color={colors.pastel.amber}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.alertBannerTextCol}>
                    <Text style={[styles.alertBannerTitle, { color: colors.pastel.amber }]}>
                      {pick('Kaydedildi (günlük yenilenemedi)', 'Saved (diary refresh failed)')}
                    </Text>
                    <Text style={styles.alertBannerBody}>
                      {pick(
                        "Kayıtlar FatSecret'a yazıldı ancak güncel günlük henüz okunamadı. Yenile düğmesine dokunarak son halini getirebilirsin.",
                        'Entries were saved to FatSecret, but the updated diary could not be loaded yet. Tap Refresh to fetch the latest state.'
                      )}
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* Phase Banner: PROXY_ERROR */}
              {phase === 'PROXY_ERROR' && errorCopy ? (
                <View
                  style={[
                    styles.alertBanner,
                    {
                      backgroundColor: colors.pastel.roseBg,
                      borderColor: colors.pastel.rose,
                    },
                  ]}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="assertive"
                >
                  <Ionicons
                    name="cloud-offline-outline"
                    size={16}
                    color={colors.pastel.rose}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.alertBannerTextCol}>
                    <Text style={[styles.alertBannerTitle, { color: colors.pastel.rose }]}>
                      {errorCopy.title}
                    </Text>
                    <Text style={styles.alertBannerBody}>{errorCopy.body}</Text>
                  </View>
                </View>
              ) : null}

              {/* Main Content: Loading vs Item List */}
              {phase === 'PARSING_AND_RESOLVING' ? (
                <View
                  style={styles.skeletonWrap}
                  accessibilityLabel={pick('Öğün çözümleniyor', 'Analyzing meal')}
                >
                  <View style={styles.skeletonStatusRow}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <Text style={styles.loadingTitle}>
                      {pick('Öğün çözümleniyor…', 'Analyzing meal…')}
                    </Text>
                  </View>
                  {[0, 1].map(idx => (
                    <View key={idx} style={styles.skeletonRowCard}>
                      <View style={styles.skeletonTopLine}>
                        <View style={[styles.skeletonBar, { width: idx === 0 ? '62%' : '50%', height: 14 }]} />
                        <View style={[styles.skeletonBar, { width: 48, height: 14 }]} />
                      </View>
                      <View style={styles.skeletonBottomLine}>
                        <View style={[styles.skeletonBar, { width: 88, height: 34, borderRadius: 7 }]} />
                        <View style={[styles.skeletonBar, { flex: 1, height: 12 }]} />
                      </View>
                    </View>
                  ))}
                </View>
              ) : visibleItems.length === 0 ? (
                <View style={styles.loadingState}>
                  <Text style={styles.loadingSub}>
                    {pick(
                      'Gösterilecek öğe kalmadı. Metni düzenleyip tekrar deneyebilirsin.',
                      'No items left to show. You can edit the text and try again.'
                    )}
                  </Text>
                </View>
              ) : (
                <View style={styles.itemsList}>
                  {visibleItems.map((item, idx) => (
                    <FoodLogItemRow
                      key={item.id}
                      item={item}
                      isDuplicatePhase={phase === 'DUPLICATE_WARNING'}
                      autoFocusAmount={Boolean(
                        item.autoFocusAmount || (autoFocusFirstAmount && idx === 0)
                      )}
                      onChangeAmount={handleChangeAmount}
                      onSelectRangeBound={handleSelectRangeBound}
                      onSelectCandidate={handleSelectCandidate}
                      onOpenManualSearch={setManualSearchItemId}
                      onRemoveItem={handleRemoveItem}
                      onToggleSkipDuplicate={handleToggleSkipDuplicate}
                      onSaveCustomBrand={handleSaveCustomBrand}
                    />
                  ))}
                </View>
              )}
            </ScrollView>

            {/* Sticky Footer: Single Primary CTA + Calm Secondary Ghost Actions */}
            <View
              style={[
                styles.stickyFooter,
                { paddingBottom: Math.max(insets.bottom, 16) },
              ]}
            >
              {footerHint ? <Text style={styles.footerHint}>{footerHint}</Text> : null}

              {!primaryCta.hidden ? (
                <TouchableOpacity
                  style={[
                    styles.primaryBtn,
                    (primaryCta.disabled || isRefreshingAfterWrite || isUndoing) &&
                      styles.primaryBtnDisabled,
                  ]}
                  onPress={handlePrimaryPress}
                  disabled={primaryCta.disabled || isRefreshingAfterWrite || isUndoing}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel={primaryCta.label}
                >
                  {phase === 'WRITING' ||
                  phase === 'CHECKING_DUPLICATES' ||
                  isRefreshingAfterWrite ? (
                    <ActivityIndicator size="small" color={colors.primaryText} />
                  ) : null}
                  <Text style={styles.primaryBtnText}>{primaryCta.label}</Text>
                </TouchableOpacity>
              ) : null}

              {/* Secondary Ghost Actions */}
              <View style={styles.secondaryRow}>
                {phase === 'PARTIAL_FAILURE' ? (
                  <>
                    <TouchableOpacity
                      style={styles.ghostBtn}
                      onPress={handleRequestClose}
                      disabled={isLocked}
                      hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                      accessibilityRole="button"
                    >
                      <Text style={styles.ghostBtnText}>{pick('Şimdilik kapat', 'Close for now')}</Text>
                    </TouchableOpacity>

                    {counts.writtenCount > 0 ? (
                      <TouchableOpacity
                        style={styles.ghostBtn}
                        onPress={handleUndoCommitted}
                        disabled={isLocked}
                        hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.ghostBtnText, { color: colors.pastel.rose }]}>
                          {isUndoing ? pick('Geri alınıyor…', 'Undoing…') : pick('Kaydedilenleri geri al', 'Undo saved items')}
                        </Text>
                      </TouchableOpacity>
                    ) : null}

                    {hasResolvedQueueableItems ? (
                      <TouchableOpacity
                        style={styles.ghostBtn}
                        onPress={handleQueuePress}
                        disabled={isLocked}
                        hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                        accessibilityRole="button"
                      >
                        <Text style={styles.ghostBtnText}>{pick('Sıraya al', 'Queue for later')}</Text>
                      </TouchableOpacity>
                    ) : null}
                  </>
                ) : phase === 'PROXY_ERROR' ? (
                  <>
                    <TouchableOpacity
                      style={styles.ghostBtn}
                      onPress={handleRequestClose}
                      disabled={isLocked}
                      hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                      accessibilityRole="button"
                    >
                      <Text style={styles.ghostBtnText}>{pick('Vazgeç', 'Cancel')}</Text>
                    </TouchableOpacity>

                    {errorCopy?.isNetworkOrTimeout ? (
                      hasResolvedQueueableItems ? (
                        <TouchableOpacity
                          style={styles.ghostBtn}
                          onPress={handleQueuePress}
                          disabled={isLocked}
                          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                          accessibilityRole="button"
                        >
                          <Text style={styles.ghostBtnText}>{pick('Sıraya al', 'Queue for later')}</Text>
                        </TouchableOpacity>
                      ) : rawText.trim().length > 0 ? (
                        <TouchableOpacity
                          style={styles.ghostBtn}
                          onPress={handleQueuePress}
                          disabled={isLocked}
                          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                          accessibilityRole="button"
                        >
                          <Text style={styles.ghostBtnText}>
                            {pick('Taslak olarak sakla', 'Save as draft')}
                          </Text>
                        </TouchableOpacity>
                      ) : null
                    ) : null}
                  </>
                ) : phase === 'REFRESH_FAILED' ? (
                  <TouchableOpacity
                    style={styles.ghostBtn}
                    onPress={() =>
                      onComplete({
                        writtenCount: counts.writtenCount,
                        skippedCount: counts.skippedCount,
                        writtenEntryIds: items
                          .filter(
                            i =>
                              i.status === 'written' &&
                              typeof i.writtenEntryId === 'string' &&
                              i.writtenEntryId.trim().length > 0
                          )
                          .map(i => i.writtenEntryId!.trim()),
                        diary: null,
                      })
                    }
                    disabled={isRefreshingAfterWrite}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                  >
                    <Text style={styles.ghostBtnText}>{pick('Kapat', 'Close')}</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    style={styles.ghostBtn}
                    onPress={handleRequestClose}
                    disabled={isLocked}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                  >
                    <Text style={styles.ghostBtnText}>{pick('Vazgeç', 'Cancel')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>

        {/* Manual Search Fallback Modal ("Başka ara…") */}
        <FoodSearchFallbackModal
          visible={manualSearchItemId !== null}
          initialQuery={manualSearchItem?.clause.foodName ?? ''}
          preferMl={manualSearchItem?.clause.isLiquid ?? false}
          client={cachedClient}
          onSelectCandidate={handleManualCandidatePicked}
          onClose={() => setManualSearchItemId(null)}
        />
      </View>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    scrim: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.62)',
      justifyContent: 'flex-end',
    },
    scrimBackdrop: {
      flex: 1,
    },
    sheetOuter: {
      width: '100%',
      maxHeight: '90%',
    },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderTopWidth: 1,
      borderColor: colors.border,
      maxHeight: '100%',
      overflow: 'hidden',
    },
    handleWrap: {
      alignItems: 'center',
      paddingTop: 8,
      paddingBottom: 6,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.borderDark,
    },
    stickyHeader: {
      paddingHorizontal: 14,
      paddingBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 8,
    },
    headerTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    mealChip: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 1,
      minWidth: 0,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      gap: 5,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    mealChipText: {
      flexShrink: 1,
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    closeBtn: {
      width: COMPOSER_MIN_TOUCH_TARGET,
      height: COMPOSER_MIN_TOUCH_TARGET,
      minWidth: COMPOSER_MIN_TOUCH_TARGET,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
    },
    inlineMealStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    inlineMealPill: {
      flex: 1,
      minWidth: 0,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
      paddingVertical: 6,
    },
    inlineMealPillSelected: {
      borderColor: colors.primary,
      borderWidth: 1.5,
      backgroundColor: colors.surfaceElevated,
    },
    inlineMealPillText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    inlineMealPillTextSelected: {
      color: colors.textPrimary,
      fontWeight: '700',
    },
    totalsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    totalKcalGroup: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 4,
    },
    totalKcalValue: {
      fontSize: 22,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    totalKcalUnit: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textMuted,
    },
    macroPillsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 5,
    },
    macroPill: {
      borderRadius: 5,
      paddingHorizontal: 7,
      paddingVertical: 3,
    },
    macroPillText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    bodyScroll: {
      flexGrow: 0,
    },
    bodyContent: {
      paddingHorizontal: 14,
      paddingTop: 10,
      paddingBottom: 12,
      gap: 8,
    },
    alertBanner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      borderWidth: 1,
      borderRadius: 9,
      padding: 10,
      gap: 8,
    },
    alertBannerTextCol: {
      flex: 1,
      gap: 2,
    },
    alertBannerTitle: {
      fontSize: 12,
      fontWeight: '700',
    },
    alertBannerBody: {
      fontSize: 11,
      color: colors.textSecondary,
      lineHeight: 16,
    },
    skeletonWrap: {
      gap: 8,
      paddingVertical: 4,
    },
    skeletonStatusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingBottom: 2,
    },
    skeletonRowCard: {
      backgroundColor: colors.surfaceElevated,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      gap: 10,
    },
    skeletonTopLine: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    skeletonBottomLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    skeletonBar: {
      borderRadius: 5,
      backgroundColor: colors.surfaceSubtle,
    },
    loadingState: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 28,
      gap: 8,
    },
    loadingTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    loadingSub: {
      fontSize: 12,
      color: colors.textMuted,
      textAlign: 'center',
    },
    itemsList: {
      gap: 8,
    },
    stickyFooter: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      paddingHorizontal: 14,
      paddingTop: 10,
      gap: 8,
      backgroundColor: colors.surface,
    },
    footerHint: {
      fontSize: 11,
      color: colors.textMuted,
      textAlign: 'center',
    },
    primaryBtn: {
      minHeight: 48,
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: 9,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    primaryBtnDisabled: {
      opacity: 0.45,
    },
    primaryBtnText: {
      flexShrink: 1,
      textAlign: 'center',
      fontSize: 14,
      fontWeight: '700',
      color: colors.primaryText,
    },
    secondaryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      flexWrap: 'wrap',
      gap: 16,
      minHeight: 28,
    },
    ghostBtn: {
      paddingVertical: 4,
      paddingHorizontal: 6,
    },
    ghostBtnText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
    },
  });
