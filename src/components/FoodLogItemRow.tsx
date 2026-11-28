import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  ConfirmItem,
  ResolvedFoodCandidate,
  computeMacrosForAmount,
  formatResolvedServingHumanLabel,
  gramToUnits,
  isGramBasedServing,
  resolveConfirmRangeBoundValue,
} from '../services/fatsecret';
import { FoodCandidateChips, getQualifierColors } from './FoodCandidateChips';

export interface FoodLogItemRowProps {
  item: ConfirmItem;
  isDuplicatePhase?: boolean;
  /** When true (or `item.autoFocusAmount`), focuses & selects the amount field on open. */
  autoFocusAmount?: boolean;
  onChangeAmount: (itemId: string, value: number) => void;
  onSelectRangeBound?: (itemId: string, bound: 'min' | 'midpoint' | 'max') => void;
  onSelectCandidate: (itemId: string, candidateIndex: number) => void;
  onOpenManualSearch: (itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
  onToggleSkipDuplicate?: (itemId: string) => void;
  onSaveCustomBrand?: (
    itemId: string,
    candidate: ResolvedFoodCandidate
  ) => Promise<void> | void;
}

function formatDecimalInput(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatMacro(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

export const FoodLogItemRow: React.FC<FoodLogItemRowProps> = ({
  item,
  isDuplicatePhase = false,
  autoFocusAmount = false,
  onChangeAmount,
  onSelectRangeBound,
  onSelectCandidate,
  onOpenManualSearch,
  onRemoveItem,
  onToggleSkipDuplicate,
  onSaveCustomBrand,
}) => {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const candidate = item.candidates[item.selectedCandidateIndex];
  const isWeightMode = item.inputMode === 'grams';
  const activeNumericValue = isWeightMode ? item.grams : item.count;
  const shouldAutoFocus = Boolean(autoFocusAmount || item.autoFocusAmount);

  const amountInputRef = useRef<TextInput | null>(null);
  const [inputText, setInputText] = useState<string>(formatDecimalInput(activeNumericValue));
  const [manuallyExpanded, setManuallyExpanded] = useState<boolean>(false);
  const [isSavingCustomBrand, setIsSavingCustomBrand] = useState<boolean>(false);

  useEffect(() => {
    const parsedLocal = Number(inputText.replace(',', '.'));
    if (!Number.isFinite(parsedLocal) || Math.abs(parsedLocal - activeNumericValue) > 0.001) {
      setInputText(formatDecimalInput(activeNumericValue));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNumericValue]);

  useEffect(() => {
    if (!shouldAutoFocus) return;
    if (
      item.status === 'removed' ||
      item.status === 'written' ||
      item.status === 'writing' ||
      item.status === 'unresolved'
    ) {
      return;
    }
    const timer = setTimeout(() => {
      amountInputRef.current?.focus();
    }, 80);
    return () => clearTimeout(timer);
  }, [shouldAutoFocus, item.id, item.status]);

  const unitLabel = isWeightMode
    ? candidate?.isMlBased && !candidate.supportsGrams
      ? 'ml'
      : 'g'
    : candidate?.serving.measurementDescription || 'adet';

  const humanServingLabel = useMemo(
    () => formatResolvedServingHumanLabel(candidate, item.servingAssumption),
    [candidate, item.servingAssumption]
  );

  const countConversionHint = useMemo(() => {
    if (!candidate || !isWeightMode || isGramBasedServing(candidate.serving)) {
      return null;
    }
    try {
      const units = gramToUnits(item.grams, candidate.serving);
      const unitDesc = candidate.serving.measurementDescription || 'porsiyon';
      return `≈ ${formatMacro(units)} ${unitDesc}`;
    } catch {
      return null;
    }
  }, [candidate, isWeightMode, item.grams]);

  const rangeChips = useMemo(() => {
    const range = item.clause.quantityRange;
    if (!range) return null;
    const displayUnit =
      range.kind === 'grams'
        ? item.clause.isLiquid || (candidate?.isMlBased && !candidate.supportsGrams)
          ? 'ml'
          : 'g'
        : item.servingAssumption?.unitLabel || item.clause.unit || 'adet';

    const bounds: Array<{
      bound: 'min' | 'midpoint' | 'max';
      rawValue: number;
      resolvedAmount: number;
      label: string;
    }> = [];

    for (const bound of ['min', 'midpoint', 'max'] as const) {
      const resolvedAmount = resolveConfirmRangeBoundValue(item, bound);
      if (resolvedAmount === null) continue;
      const rawValue = range[bound];
      const baseLabel = `${formatMacro(rawValue)} ${displayUnit}`;
      bounds.push({
        bound,
        rawValue,
        resolvedAmount,
        label: bound === 'midpoint' ? `${baseLabel} (orta)` : baseLabel,
      });
    }
    return bounds.length >= 2 ? bounds : null;
  }, [item, candidate]);

  if (item.status === 'removed') {
    return null;
  }

  const macros = candidate
    ? computeMacrosForAmount(candidate.serving, activeNumericValue, item.inputMode)
    : { calories: 0, protein: 0, carbs: 0, fat: 0 };

  const handleAmountTextChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.,]/g, '');
    setInputText(cleaned);
    const normalized = cleaned.replace(',', '.');
    const parsed = Number(normalized);
    if (cleaned === '') {
      onChangeAmount(item.id, 0);
    } else if (Number.isFinite(parsed) && parsed >= 0) {
      onChangeAmount(item.id, parsed);
    }
  };

  const handlePressRangeBound = (bound: 'min' | 'midpoint' | 'max', resolvedAmount: number) => {
    if (onSelectRangeBound) {
      onSelectRangeBound(item.id, bound);
    } else {
      onChangeAmount(item.id, resolvedAmount);
    }
  };

  // --- Locked Written Row ---
  if (item.status === 'written') {
    const isCustomWritten = candidate?.foodType === CUSTOM_FOOD_TYPE;
    return (
      <View style={[styles.rowCard, styles.rowWritten]}>
        <View style={styles.topLine}>
          <Ionicons
            name="checkmark-circle"
            size={15}
            color={colors.pastel.green}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.foodTitle} numberOfLines={1}>
            {candidate?.name ?? item.clause.foodName} · {formatMacro(activeNumericValue)} {unitLabel}
          </Text>
          {isCustomWritten ? (
            <View style={[styles.statusPill, { backgroundColor: colors.pastel.lavenderBg }]}>
              <Text style={[styles.statusPillText, { color: colors.pastel.lavender }]}>
                {CUSTOM_FOOD_UI_COPY.badgeLabel}
              </Text>
            </View>
          ) : null}
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.greenBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.green }]}>
              Kaydedildi
            </Text>
          </View>
        </View>
        <View style={styles.writtenMetaRow}>
          <Text style={styles.mutedMeta}>
            {macros.calories} kcal · P {formatMacro(macros.protein)} · K {formatMacro(macros.carbs)} · Y{' '}
            {formatMacro(macros.fat)}
          </Text>
        </View>
      </View>
    );
  }

  // --- Duplicate Skipped / Overridable Row ---
  if (item.duplicateMatch && (isDuplicatePhase || item.status === 'skipped_duplicate')) {
    const isSkipped = item.status === 'skipped_duplicate';
    return (
      <View
        style={[
          styles.rowCard,
          isSkipped ? styles.rowSkipped : styles.rowNeedsReview,
        ]}
      >
        <View style={styles.topLine}>
          <Ionicons
            name="copy-outline"
            size={14}
            color={colors.pastel.amber}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text
            style={[styles.foodTitle, isSkipped && styles.strikethroughText]}
            numberOfLines={1}
          >
            {candidate?.name ?? item.clause.foodName} · {formatMacro(activeNumericValue)} {unitLabel}
          </Text>
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.amberBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.amber }]}>
              {isSkipped ? 'Zaten kayıtlı' : 'Yine de ekle'}
            </Text>
          </View>
        </View>

        <View style={styles.dupFooterRow}>
          <Text style={styles.mutedMeta} numberOfLines={1}>
            Günlükte mevcut ({formatMacro(item.duplicateMatch.existingUnits)}{' '}
            {item.duplicateMatch.existingServingDescription || unitLabel})
          </Text>
          {onToggleSkipDuplicate && isDuplicatePhase ? (
            <TouchableOpacity
              style={styles.dupToggleBtn}
              onPress={() => onToggleSkipDuplicate(item.id)}
              activeOpacity={0.75}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel={isSkipped ? 'Yine de ekle' : 'Atla'}
            >
              <Text style={styles.dupToggleText}>
                {isSkipped ? 'Yine de ekle' : 'Atla'}
              </Text>
            </TouchableOpacity>
          ) : (
            <View style={[styles.statusPill, { backgroundColor: colors.surfaceSubtle }]}>
              <Text style={[styles.statusPillText, { color: colors.textMuted }]}>Atlandı</Text>
            </View>
          )}
        </View>
      </View>
    );
  }

  // --- Unresolved Row (0 candidates or invalid amount) ---
  if (item.status === 'unresolved' || !candidate) {
    return (
      <View style={[styles.rowCard, styles.rowUnresolved]}>
        <View style={styles.topLine}>
          <Ionicons
            name="alert-circle"
            size={15}
            color={colors.pastel.rose}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.foodTitle} numberOfLines={1}>
            {item.clause.foodName || item.clause.raw}
          </Text>
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.roseBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.rose }]}>
              Eşleşme yok
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => onRemoveItem(item.id)}
            style={styles.removeBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={`${item.clause.foodName || item.clause.raw} öğesini listeden çıkar`}
          >
            <Ionicons
              name="close"
              size={16}
              color={colors.textMuted}
              accessible={false}
              importantForAccessibility="no"
            />
          </TouchableOpacity>
        </View>

        <View style={styles.unresolvedActionsRow}>
          <Text style={styles.mutedMeta}>
            {item.noBrandMatchHint ?? 'FatSecret aramasında uygun besin bulunamadı.'}
          </Text>
          <TouchableOpacity
            style={styles.manualSearchBtn}
            onPress={() => onOpenManualSearch(item.id)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel="Başka besin ara"
          >
            <Ionicons
              name="search-outline"
              size={13}
              color={colors.textPrimary}
              accessible={false}
              importantForAccessibility="no"
            />
            <Text style={styles.manualSearchBtnText}>Başka ara…</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // --- Active Editable Row (`needs_review`, `auto_accepted`, `user_confirmed`, `writing`, `failed`) ---
  const isWriting = item.status === 'writing';
  const isFailed = item.status === 'failed';
  const isNeedsReview = item.status === 'needs_review';
  const isCustomCandidate = candidate.foodType === CUSTOM_FOOD_TYPE;
  const isExpanded = isNeedsReview || manuallyExpanded;
  const qualTone = isCustomCandidate
    ? { fg: colors.pastel.lavender, bg: colors.pastel.lavenderBg }
    : getQualifierColors(candidate.qualifier.kind, colors);
  const qualifierLabel = isCustomCandidate
    ? CUSTOM_FOOD_UI_COPY.badgeLabel
    : candidate.qualifier.label;

  const showNoBrandCustomCta =
    !isCustomCandidate &&
    !isWriting &&
    Boolean(
      item.noBrandMatchHint ||
        (item.reviewReasonCode === 'BRAND_MISMATCH' && item.clause.matchedBrand)
    );

  const handlePressSaveCustomBrand = async () => {
    if (!onSaveCustomBrand || isSavingCustomBrand) return;
    setIsSavingCustomBrand(true);
    try {
      await onSaveCustomBrand(item.id, candidate);
    } finally {
      setIsSavingCustomBrand(false);
    }
  };

  return (
    <View
      style={[
        styles.rowCard,
        isFailed
          ? styles.rowFailed
          : isNeedsReview
            ? styles.rowNeedsReview
            : styles.rowNormal,
      ]}
    >
      {/* Top Line */}
      <View style={styles.topLine}>
        {isFailed ? (
          <Ionicons
            name="alert-circle"
            size={15}
            color={colors.pastel.rose}
            accessible={false}
            importantForAccessibility="no"
          />
        ) : !isNeedsReview ? (
          <Ionicons
            name="checkmark-circle"
            size={14}
            color={colors.pastel.green}
            accessible={false}
            importantForAccessibility="no"
          />
        ) : null}

        <Text style={styles.foodTitle} numberOfLines={1}>
          {isNeedsReview ? item.clause.foodName || candidate.name : candidate.name}
        </Text>

        {isNeedsReview && item.reviewReasonLabel ? (
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.amberBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.amber }]}>
              {item.reviewReasonLabel}
            </Text>
          </View>
        ) : (
          <View style={[styles.statusPill, { backgroundColor: qualTone.bg }]}>
            <Text style={[styles.statusPillText, { color: qualTone.fg }]} numberOfLines={1}>
              {qualifierLabel}
            </Text>
          </View>
        )}

        {isWriting ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Text style={styles.kcalText}>{macros.calories} kcal</Text>
        )}

        {!isWriting ? (
          <TouchableOpacity
            onPress={() => onRemoveItem(item.id)}
            style={styles.removeBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={`${candidate.name} öğesini listeden çıkar`}
          >
            <Ionicons
              name="close"
              size={15}
              color={colors.textMuted}
              accessible={false}
              importantForAccessibility="no"
            />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Failed Error Reason Pill */}
      {isFailed && item.errorReason ? (
        <View style={styles.errorReasonRow}>
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.roseBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.rose }]}>
              {item.errorReason}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Malformed quantity warning (e.g. "1,2,3") */}
      {item.clause.invalidQuantity ? (
        <Text style={styles.invalidQuantityHint}>
          &quot;{item.clause.invalidQuantity}&quot; geçerli bir miktar değil; lütfen gram veya adet değerini kontrol et.
        </Text>
      ) : null}

      {/* Brand missing from FatSecret: honest notice + custom branded food CTA */}
      {showNoBrandCustomCta ? (
        <View style={styles.noBrandRowBox}>
          <Text style={styles.noBrandRowText}>
            {item.noBrandMatchHint ?? CUSTOM_FOOD_UI_COPY.noBrandResultHint}
          </Text>
          {onSaveCustomBrand ? (
            <TouchableOpacity
              style={styles.saveCustomBrandBtn}
              onPress={handlePressSaveCustomBrand}
              disabled={isSavingCustomBrand}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={CUSTOM_FOOD_UI_COPY.createCtaLabel}
            >
              {isSavingCustomBrand ? (
                <ActivityIndicator size="small" color={colors.pastel.amber} />
              ) : (
                <Ionicons
                  name="bookmark-outline"
                  size={12}
                  color={colors.pastel.amber}
                  accessible={false}
                  importantForAccessibility="no"
                />
              )}
              <Text style={styles.saveCustomBrandBtnText}>
                {CUSTOM_FOOD_UI_COPY.createCtaLabel}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      {/* Middle / Input Line with human serving reference next to gram field */}
      <View style={styles.middleLine}>
        <View style={styles.amountInputBox}>
          <TextInput
            ref={amountInputRef}
            style={styles.amountInput}
            value={inputText}
            onChangeText={handleAmountTextChange}
            keyboardType="decimal-pad"
            returnKeyType="done"
            autoFocus={shouldAutoFocus}
            selectTextOnFocus
            editable={!isWriting}
            accessibilityLabel={`${candidate.name} miktarı, ${isWeightMode ? unitLabel : 'adet'}`}
          />
          <Text style={styles.amountUnit}>{unitLabel}</Text>
        </View>

        <View style={styles.densityCol}>
          {humanServingLabel ? (
            <Text style={styles.servingAssumptionText} numberOfLines={1}>
              {humanServingLabel}
            </Text>
          ) : null}

          {isExpanded ? (
            <Text style={styles.macroLine} numberOfLines={1}>
              P {formatMacro(macros.protein)} · K {formatMacro(macros.carbs)} · Y{' '}
              {formatMacro(macros.fat)}
              {countConversionHint ? ` · ${countConversionHint}` : ''}
            </Text>
          ) : (
            <Text style={styles.macroLine} numberOfLines={1}>
              {candidate.kcalPer100g !== null
                ? `${candidate.kcalPer100g} kcal/100g`
                : candidate.serving.description}
              {!humanServingLabel && countConversionHint ? ` · ${countConversionHint}` : ''}
            </Text>
          )}
        </View>

        {!isNeedsReview && !isWriting ? (
          <TouchableOpacity
            onPress={() => setManuallyExpanded(prev => !prev)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={`${candidate.name} adayını değiştir`}
          >
            <Text style={styles.swapLink}>
              {manuallyExpanded ? 'Gizle ▴' : 'Değiştir ▾'}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Range quick-select bound chips (e.g. "150-200 g tavuk" -> 150 g | 175 g (orta) | 200 g) */}
      {rangeChips && !isWriting ? (
        <View style={styles.rangeRow} accessibilityRole="radiogroup">
          <Text style={styles.rangeLabel}>Aralık:</Text>
          <View style={styles.rangeChipsWrap}>
            {rangeChips.map(chip => {
              const isSelected = Math.abs(activeNumericValue - chip.resolvedAmount) < 0.05;
              return (
                <TouchableOpacity
                  key={chip.bound}
                  style={[styles.rangeChip, isSelected && styles.rangeChipSelected]}
                  onPress={() => handlePressRangeBound(chip.bound, chip.resolvedAmount)}
                  activeOpacity={0.75}
                  hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`Miktarı ${chip.label} olarak seç`}
                >
                  <Text
                    style={[styles.rangeChipText, isSelected && styles.rangeChipTextSelected]}
                    numberOfLines={1}
                  >
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Raw vs Cooked transparency line when food has both raw/dry and cooked options */}
      {item.preparationChoice ? (
        <TouchableOpacity
          style={styles.prepChoiceRow}
          onPress={() => {
            if (!isNeedsReview && !isWriting) {
              setManuallyExpanded(prev => !prev);
            }
          }}
          disabled={isNeedsReview || isWriting}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={item.preparationChoice.summary}
        >
          <Ionicons
            name="information-circle-outline"
            size={13}
            color={qualTone.fg}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.prepChoiceText} numberOfLines={2}>
            {item.preparationChoice.summary}
          </Text>
        </TouchableOpacity>
      ) : null}

      {/* Candidate Chips Strip (Expanded mode) */}
      {isExpanded ? (
        <FoodCandidateChips
          candidates={item.candidates}
          selectedIndex={item.selectedCandidateIndex}
          onSelectCandidate={candIdx => {
            onSelectCandidate(item.id, candIdx);
            setManuallyExpanded(false);
          }}
          onOpenManualSearch={() => onOpenManualSearch(item.id)}
          disabled={isWriting}
        />
      ) : null}
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    rowCard: {
      backgroundColor: colors.surfaceElevated,
      borderRadius: 10,
      borderWidth: 1,
      padding: 10,
      gap: 7,
    },
    rowNormal: {
      borderColor: colors.border,
    },
    rowNeedsReview: {
      borderColor: colors.pastel.amber,
    },
    rowUnresolved: {
      borderColor: colors.pastel.rose,
    },
    rowFailed: {
      borderColor: colors.pastel.rose,
    },
    rowWritten: {
      borderColor: colors.pastel.green,
      opacity: 0.9,
    },
    rowSkipped: {
      borderColor: colors.border,
      opacity: 0.72,
    },
    topLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 22,
    },
    foodTitle: {
      flex: 1,
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    strikethroughText: {
      textDecorationLine: 'line-through',
      color: colors.textSecondary,
    },
    statusPill: {
      borderRadius: 5,
      paddingHorizontal: 6,
      paddingVertical: 2,
      maxWidth: 140,
    },
    statusPillText: {
      fontSize: 10,
      fontWeight: '700',
    },
    kcalText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    removeBtn: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: -4,
    },
    errorReasonRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    invalidQuantityHint: {
      fontSize: 11,
      color: colors.pastel.amber,
      lineHeight: 15,
    },
    noBrandRowBox: {
      backgroundColor: colors.pastel.amberBg,
      borderRadius: 7,
      paddingHorizontal: 8,
      paddingVertical: 6,
      gap: 6,
    },
    noBrandRowText: {
      fontSize: 10.5,
      color: colors.pastel.amber,
      lineHeight: 15,
    },
    saveCustomBrandBtn: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      borderWidth: 1,
      borderColor: colors.pastel.amber,
      backgroundColor: colors.surface,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    saveCustomBrandBtnText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
    middleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    amountInputBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 7,
      height: 36,
      minWidth: 76,
      paddingHorizontal: 8,
      gap: 4,
    },
    amountInput: {
      minWidth: 42,
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      textAlign: 'right',
      paddingVertical: 0,
    },
    amountUnit: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textMuted,
    },
    densityCol: {
      flex: 1,
      gap: 1,
    },
    servingAssumptionText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    macroLine: {
      fontSize: 11,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    swapLink: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    rangeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    rangeLabel: {
      fontSize: 10.5,
      fontWeight: '600',
      color: colors.textMuted,
    },
    rangeChipsWrap: {
      flex: 1,
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 5,
    },
    rangeChip: {
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    rangeChipSelected: {
      borderColor: colors.primary,
      backgroundColor: colors.surface,
    },
    rangeChipText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    rangeChipTextSelected: {
      color: colors.textPrimary,
      fontWeight: '700',
    },
    prepChoiceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    prepChoiceText: {
      flex: 1,
      fontSize: 10.5,
      fontWeight: '600',
      color: colors.textSecondary,
      lineHeight: 14,
    },
    writtenMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    dupFooterRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    dupToggleBtn: {
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 6,
      paddingHorizontal: 9,
      paddingVertical: 5,
    },
    dupToggleText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    mutedMeta: {
      flex: 1,
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    unresolvedActionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    manualSearchBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 7,
    },
    manualSearchBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
  });
