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
import { AppLanguage, useI18n } from '../i18n';
import {
  COMPOSER_MIN_TOUCH_TARGET,
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  ConfirmItem,
  ResolvedFoodCandidate,
  computeMacrosForAmount,
  formatCandidateChipDensity,
  formatConfirmItemAmount,
  formatConfirmItemConversionHint,
  formatResolvedServingHumanLabel,
  localizeServingDescription,
  resolveConfirmItemUnitLabel,
  resolveConfirmRangeBoundValue,
  unitDisplayLabel,
} from '../services/fatsecret';
import {
  FoodCandidateChips,
  getQualifierColors,
  localizeQualifierLabel,
} from './FoodCandidateChips';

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

const REVIEW_REASON_EN_MAP: Record<string, string> = {
  'Eşleşme yok': 'No match',
  'Geçersiz miktar': 'Invalid amount',
  'Miktarı doğrula': 'Verify amount',
  'Yüksek miktar': 'High amount',
  'Marka eşleşmedi': 'Brand mismatch',
  'Kuru / pişmiş?': 'Dry or cooked?',
  'Pişmiş / çiğ?': 'Cooked or raw?',
  'Kalori farkı': 'Calorie mismatch',
  'Porsiyon bilgisi eksik': 'Missing serving',
};

function localizeReviewReasonLabel(
  label: string | undefined,
  language: AppLanguage
): string | undefined {
  if (!label || language === 'tr') return label;
  return REVIEW_REASON_EN_MAP[label] ?? label;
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
  const { pick, locale, language } = useI18n();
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

  const unitLabel = useMemo(
    () => resolveConfirmItemUnitLabel(item, candidate),
    [item, candidate]
  );

  const formattedAmount = useMemo(
    () => formatConfirmItemAmount(item, candidate),
    [item, candidate]
  );

  const humanServingLabel = useMemo(() => {
    const raw = formatResolvedServingHumanLabel(candidate, item.servingAssumption);
    if (!raw) return null;
    return language === 'tr' ? localizeServingDescription(raw) : raw;
  }, [candidate, item.servingAssumption, language]);

  const countConversionHint = useMemo(
    () => formatConfirmItemConversionHint(item, candidate),
    [item, candidate]
  );

  const densityDisplay = useMemo(
    () => (candidate ? formatCandidateChipDensity(candidate) : null),
    [candidate]
  );

  const rangeChips = useMemo(() => {
    const range = item.clause.quantityRange;
    if (!range) return null;
    const displayUnit =
      range.kind === 'grams'
        ? item.clause.isLiquid || (candidate?.isMlBased && !candidate.supportsGrams)
          ? 'ml'
          : 'g'
        : language === 'tr'
          ? unitDisplayLabel(item.servingAssumption?.unitLabel || item.clause.unit) || 'porsiyon'
          : item.servingAssumption?.unitLabel || item.clause.unit || 'serving';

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
        label:
          bound === 'midpoint'
            ? pick(`${baseLabel} (orta)`, `${baseLabel} (mid)`)
            : baseLabel,
      });
    }
    return bounds.length >= 2 ? bounds : null;
  }, [item, candidate, language, pick]);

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
          <Text style={styles.foodTitle} numberOfLines={2}>
            {candidate?.name ?? item.clause.foodName} · {formattedAmount}
          </Text>
        </View>
        <View style={styles.metaLine}>
          <View style={styles.pillsGroup}>
            {isCustomWritten ? (
              <View style={[styles.statusPill, { backgroundColor: colors.pastel.lavenderBg }]}>
                <Text style={[styles.statusPillText, { color: colors.pastel.lavender }]}>
                  {pick(CUSTOM_FOOD_UI_COPY.badgeLabel, 'Custom')}
                </Text>
              </View>
            ) : null}
            <View style={[styles.statusPill, { backgroundColor: colors.pastel.greenBg }]}>
              <Text style={[styles.statusPillText, { color: colors.pastel.green }]}>
                {pick('Kaydedildi', 'Logged')}
              </Text>
            </View>
          </View>
          <Text style={styles.kcalText}>{macros.calories} kcal</Text>
        </View>
        <View style={styles.writtenMetaRow}>
          <Text style={styles.mutedMeta}>
            P {formatMacro(macros.protein)} g · {pick('K', 'C')} {formatMacro(macros.carbs)} g ·{' '}
            {pick('Y', 'F')} {formatMacro(macros.fat)} g
          </Text>
        </View>
      </View>
    );
  }

  // --- Duplicate Skipped / Overridable Row ---
  if (item.duplicateMatch && (isDuplicatePhase || item.status === 'skipped_duplicate')) {
    const isSkipped = item.status === 'skipped_duplicate';
    const existingServingLabel =
      (language === 'tr'
        ? localizeServingDescription(item.duplicateMatch.existingServingDescription)
        : (item.duplicateMatch.existingServingDescription ?? '').trim()) || unitLabel;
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
            numberOfLines={2}
          >
            {candidate?.name ?? item.clause.foodName} · {formattedAmount}
          </Text>
        </View>

        <View style={styles.metaLine}>
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.amberBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.amber }]}>
              {isSkipped ? pick('Zaten kayıtlı', 'Already logged') : pick('Yine de ekle', 'Add anyway')}
            </Text>
          </View>
          <Text style={styles.kcalText}>{macros.calories} kcal</Text>
        </View>

        <View style={styles.dupFooterRow}>
          <Text style={styles.mutedMeta} numberOfLines={2}>
            {pick(
              `Günlükte mevcut (${formatMacro(item.duplicateMatch.existingUnits)} × ${existingServingLabel})`,
              `Already in diary (${formatMacro(item.duplicateMatch.existingUnits)} × ${existingServingLabel})`
            )}
          </Text>
          {onToggleSkipDuplicate && isDuplicatePhase ? (
            <TouchableOpacity
              style={styles.dupToggleBtn}
              onPress={() => onToggleSkipDuplicate(item.id)}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={isSkipped ? pick('Yine de ekle', 'Add anyway') : pick('Atla', 'Skip')}
            >
              <Text style={styles.dupToggleText}>
                {isSkipped ? pick('Yine de ekle', 'Add anyway') : pick('Atla', 'Skip')}
              </Text>
            </TouchableOpacity>
          ) : (
            <View style={[styles.statusPill, { backgroundColor: colors.surfaceSubtle }]}>
              <Text style={[styles.statusPillText, { color: colors.textMuted }]}>
                {pick('Atlandı', 'Skipped')}
              </Text>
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
          <Text style={styles.foodTitle} numberOfLines={2}>
            {item.clause.foodName || item.clause.raw}
          </Text>
          <TouchableOpacity
            onPress={() => onRemoveItem(item.id)}
            style={styles.removeBtn}
            accessibilityRole="button"
            accessibilityLabel={pick(
              `${item.clause.foodName || item.clause.raw} öğesini listeden çıkar`,
              `Remove ${item.clause.foodName || item.clause.raw} from list`
            )}
          >
            <Ionicons
              name="close"
              size={18}
              color={colors.textMuted}
              accessible={false}
              importantForAccessibility="no"
            />
          </TouchableOpacity>
        </View>

        <View style={styles.metaLine}>
          <View style={[styles.statusPill, { backgroundColor: colors.pastel.roseBg }]}>
            <Text style={[styles.statusPillText, { color: colors.pastel.rose }]}>
              {pick('Eşleşme yok', 'No match')}
            </Text>
          </View>
        </View>

        <View style={styles.unresolvedActionsRow}>
          <Text style={styles.mutedMeta}>
            {language === 'tr'
              ? item.noBrandMatchHint ?? 'FatSecret aramasında uygun besin bulunamadı.'
              : item.noBrandMatchHint
                ? 'No exact brand match found in FatSecret.'
                : 'No matching food found in FatSecret search.'}
          </Text>
          <TouchableOpacity
            style={styles.manualSearchBtn}
            onPress={() => onOpenManualSearch(item.id)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={pick('Başka besin ara', 'Search another food')}
          >
            <Ionicons
              name="search-outline"
              size={14}
              color={colors.textPrimary}
              accessible={false}
              importantForAccessibility="no"
            />
            <Text style={styles.manualSearchBtnText}>{pick('Başka ara…', 'Search more…')}</Text>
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
  const isServingMode = !isWeightMode;
  const qualTone = isCustomCandidate
    ? { fg: colors.pastel.lavender, bg: colors.pastel.lavenderBg }
    : getQualifierColors(candidate.qualifier.kind, colors);
  const qualifierLabel = isCustomCandidate
    ? pick(CUSTOM_FOOD_UI_COPY.badgeLabel, 'Custom')
    : localizeQualifierLabel(candidate.qualifier, language);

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
      {/* Line 1: Icon + Full-width Food Title (up to 2 lines) + Remove button */}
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
            size={15}
            color={colors.pastel.green}
            accessible={false}
            importantForAccessibility="no"
          />
        ) : null}

        <Text style={styles.foodTitle} numberOfLines={2}>
          {isNeedsReview ? item.clause.foodName || candidate.name : candidate.name}
        </Text>

        {!isWriting ? (
          <TouchableOpacity
            onPress={() => onRemoveItem(item.id)}
            style={styles.removeBtn}
            accessibilityRole="button"
            accessibilityLabel={pick(
              `${candidate.name} öğesini listeden çıkar`,
              `Remove ${candidate.name} from list`
            )}
          >
            <Ionicons
              name="close"
              size={18}
              color={colors.textMuted}
              accessible={false}
              importantForAccessibility="no"
            />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Line 2: Qualifier / review pill + Calories / spinner (never squeezed onto title line) */}
      <View style={styles.metaLine}>
        <View style={styles.pillsGroup}>
          {isNeedsReview && item.reviewReasonLabel ? (
            <View style={[styles.statusPill, { backgroundColor: colors.pastel.amberBg }]}>
              <Text style={[styles.statusPillText, { color: colors.pastel.amber }]}>
                {localizeReviewReasonLabel(item.reviewReasonLabel, language)}
              </Text>
            </View>
          ) : (
            <View style={[styles.statusPill, { backgroundColor: qualTone.bg }]}>
              <Text style={[styles.statusPillText, { color: qualTone.fg }]} numberOfLines={1}>
                {qualifierLabel}
              </Text>
            </View>
          )}
          {isServingMode ? (
            <View style={[styles.statusPill, { backgroundColor: colors.pastel.amberBg }]}>
              <Text style={[styles.statusPillText, { color: colors.pastel.amber }]}>
                {pick('Porsiyon bazlı', 'Serving-based')}
              </Text>
            </View>
          ) : null}
        </View>

        {isWriting ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Text style={styles.kcalText}>{macros.calories} kcal</Text>
        )}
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
          {pick(
            `"${item.clause.invalidQuantity}" geçerli bir miktar değil; lütfen gram veya porsiyon değerini kontrol et.`,
            `"${item.clause.invalidQuantity}" is not a valid amount; please check the gram or serving value.`
          )}
        </Text>
      ) : null}

      {/* Brand missing from FatSecret: honest notice + custom branded food CTA */}
      {showNoBrandCustomCta ? (
        <View style={styles.noBrandRowBox}>
          <Text style={styles.noBrandRowText}>
            {language === 'tr'
              ? item.noBrandMatchHint ?? CUSTOM_FOOD_UI_COPY.noBrandResultHint
              : 'Exact brand not found in FatSecret. Showing a similar generic match — you can save it as a custom brand.'}
          </Text>
          {onSaveCustomBrand ? (
            <TouchableOpacity
              style={styles.saveCustomBrandBtn}
              onPress={handlePressSaveCustomBrand}
              disabled={isSavingCustomBrand}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={pick(
                CUSTOM_FOOD_UI_COPY.createCtaLabel,
                'Save as custom brand'
              )}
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
                {pick(CUSTOM_FOOD_UI_COPY.createCtaLabel, 'Save as custom brand')}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      {/* Middle / Input Line with unmistakable unit family pill next to amount */}
      <View style={styles.middleLine}>
        <View
          style={[
            styles.amountInputBox,
            isServingMode && styles.amountInputBoxServing,
          ]}
        >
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
            accessibilityLabel={pick(
              `${candidate.name} miktarı, ${unitLabel}`,
              `${candidate.name} amount, ${unitLabel}`
            )}
          />
          <View
            style={[
              styles.amountUnitBadge,
              isServingMode && styles.amountUnitBadgeServing,
            ]}
          >
            <Text
              style={[
                styles.amountUnit,
                isServingMode && styles.amountUnitServing,
              ]}
              numberOfLines={1}
            >
              {unitLabel}
            </Text>
          </View>
        </View>

        <View style={styles.densityCol}>
          {humanServingLabel ? (
            <Text style={styles.servingAssumptionText} numberOfLines={1}>
              {humanServingLabel}
            </Text>
          ) : null}

          {isExpanded ? (
            <Text style={styles.macroLine} numberOfLines={1}>
              P {formatMacro(macros.protein)} g · {pick('K', 'C')} {formatMacro(macros.carbs)} g ·{' '}
              {pick('Y', 'F')} {formatMacro(macros.fat)} g
              {countConversionHint ? ` · ${countConversionHint}` : ''}
            </Text>
          ) : (
            <Text style={styles.macroLine} numberOfLines={1}>
              {densityDisplay?.kcalLabel ??
                (language === 'tr'
                  ? localizeServingDescription(candidate.serving.description)
                  : candidate.serving.description)}
              {!humanServingLabel && countConversionHint ? ` · ${countConversionHint}` : ''}
            </Text>
          )}
        </View>

        {!isNeedsReview && !isWriting ? (
          <TouchableOpacity
            style={styles.swapBtn}
            onPress={() => setManuallyExpanded(prev => !prev)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={pick(
              `${candidate.name} adayını değiştir`,
              `Change match for ${candidate.name}`
            )}
          >
            <Text style={styles.swapLink}>
              {manuallyExpanded ? pick('Gizle ▴', 'Hide ▴') : pick('Değiştir ▾', 'Change ▾')}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Range quick-select bound chips (e.g. "150-200 g tavuk" -> 150 g | 175 g (orta) | 200 g) */}
      {rangeChips && !isWriting ? (
        <View style={styles.rangeRow} accessibilityRole="radiogroup">
          <Text style={styles.rangeLabel}>{pick('Aralık:', 'Range:')}</Text>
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
                  accessibilityLabel={pick(
                    `Miktarı ${chip.label} olarak seç`,
                    `Set amount to ${chip.label}`
                  )}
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
      padding: 11,
      gap: 8,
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
      gap: 7,
      minHeight: 32,
    },
    metaLine: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 6,
    },
    pillsGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 5,
      flexShrink: 1,
    },
    foodTitle: {
      flex: 1,
      fontSize: 13.5,
      fontWeight: '700',
      lineHeight: 18,
      color: colors.textPrimary,
    },
    strikethroughText: {
      textDecorationLine: 'line-through',
      color: colors.textSecondary,
    },
    statusPill: {
      borderRadius: 5,
      paddingHorizontal: 6,
      paddingVertical: 2.5,
      maxWidth: 180,
    },
    statusPillText: {
      fontSize: 10,
      fontWeight: '700',
    },
    kcalText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    removeBtn: {
      width: COMPOSER_MIN_TOUCH_TARGET,
      height: COMPOSER_MIN_TOUCH_TARGET,
      minWidth: COMPOSER_MIN_TOUCH_TARGET,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: -8,
      marginVertical: -6,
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
      paddingHorizontal: 10,
      minHeight: 36,
      paddingVertical: 6,
    },
    saveCustomBrandBtnText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
    middleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    amountInputBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 7,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      minWidth: 92,
      paddingLeft: 8,
      paddingRight: 5,
      gap: 5,
    },
    amountInputBoxServing: {
      borderColor: colors.pastel.amber,
    },
    amountInput: {
      minWidth: 42,
      color: colors.textPrimary,
      fontSize: 14,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      textAlign: 'right',
      paddingVertical: 0,
    },
    amountUnitBadge: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 5,
      paddingHorizontal: 6,
      paddingVertical: 3,
      maxWidth: 92,
    },
    amountUnitBadgeServing: {
      backgroundColor: colors.pastel.amberBg,
      borderColor: colors.pastel.amber,
    },
    amountUnit: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    amountUnitServing: {
      color: colors.pastel.amber,
    },
    densityCol: {
      flex: 1,
      minWidth: 110,
      gap: 2,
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
    swapBtn: {
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      paddingHorizontal: 10,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
    },
    swapLink: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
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
      paddingHorizontal: 9,
      minHeight: 36,
      justifyContent: 'center',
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
      paddingVertical: 6,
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
      paddingHorizontal: 10,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      justifyContent: 'center',
    },
    dupToggleText: {
      fontSize: 11.5,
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
      paddingHorizontal: 12,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
    },
    manualSearchBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
  });
