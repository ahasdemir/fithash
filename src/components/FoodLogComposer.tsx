import React, { useMemo } from 'react';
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
import { translateMealType, useI18n } from '../i18n';
import {
  COMPOSER_MEAL_ORDER,
  COMPOSER_MIN_TOUCH_TARGET,
  ConfirmItem,
  DiaryEntry,
  MealType,
  buildConfirmItemsFromDiaryEntries,
  computeMacroTotals,
} from '../services/fatsecret';

export const SHORT_MEAL_LABELS: Record<MealType, string> = {
  Lunch: 'Öğle',
  Dinner: 'Akşam',
  Other: 'Ara Öğün',
  Breakfast: 'Kahvaltı',
};

export interface YesterdayMealRepeatPayload {
  meal: MealType;
  items: ConfirmItem[];
  entryCount: number;
  totalCalories: number;
}

/**
 * Pure helper that prepares a per-meal "Dünün aynısı" payload routed strictly
 * through the confirm sheet (NEVER performs a silent write).
 */
export function buildYesterdayMealRepeatPayload(
  meal: MealType,
  yesterdayEntries: readonly DiaryEntry[]
): YesterdayMealRepeatPayload | null {
  if (yesterdayEntries.length === 0) {
    return null;
  }
  const items = buildConfirmItemsFromDiaryEntries(yesterdayEntries, meal);
  const totals = computeMacroTotals(yesterdayEntries);
  return {
    meal,
    items,
    entryCount: yesterdayEntries.length,
    totalCalories: Math.round(totals.calories),
  };
}

export interface MealYesterdayRepeatButtonProps {
  meal: MealType;
  yesterdayEntries: readonly DiaryEntry[];
  /**
   * Called with the meal and pre-built `ConfirmItem[]` so the caller opens
   * `FoodLogConfirmModal` directly (never a silent write).
   */
  onRepeatMeal: (meal: MealType, items: ConfirmItem[]) => void;
  /** Compact pill style for meal section headers. */
  compact?: boolean;
  disabled?: boolean;
}

/**
 * Small per-meal "Dünün aynısı" affordance scoped to a single meal header.
 * Always prepares `ConfirmItem[]` for the confirm sheet — never writes silently.
 */
export const MealYesterdayRepeatButton: React.FC<MealYesterdayRepeatButtonProps> = ({
  meal,
  yesterdayEntries,
  onRepeatMeal,
  compact = true,
  disabled = false,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const totals = useMemo(
    () => (yesterdayEntries.length > 0 ? computeMacroTotals(yesterdayEntries) : null),
    [yesterdayEntries]
  );

  if (yesterdayEntries.length === 0 || !totals) {
    return null;
  }

  const mealShort = translateMealType(meal.toLowerCase(), language);
  const roundedKcal = Math.round(totals.calories);

  const handlePress = () => {
    const payload = buildYesterdayMealRepeatPayload(meal, yesterdayEntries);
    if (!payload) return;
    onRepeatMeal(payload.meal, payload.items);
  };

  return (
    <TouchableOpacity
      style={[
        compact ? styles.headerRepeatPill : styles.yesterdayChip,
        disabled && styles.repeatDisabled,
      ]}
      onPress={handlePress}
      disabled={disabled}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityLabel={pick(
        `Dünün aynısı, ${mealShort} öğünü, ${yesterdayEntries.length} öğe, ${roundedKcal} kalori. Onay ekranında aç.`,
        `Same as yesterday, ${mealShort} meal, ${yesterdayEntries.length} items, ${roundedKcal} calories. Open in review sheet.`
      )}
    >
      <Ionicons
        name="repeat-outline"
        size={compact ? 13 : 15}
        color={colors.textSecondary}
        accessible={false}
        importantForAccessibility="no"
      />
      <Text
        style={compact ? styles.headerRepeatPillText : styles.yesterdayChipText}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {compact
          ? pick(`Dünün aynısı · ${mealShort}`, `Same as yesterday · ${mealShort}`)
          : pick(
              `Dünün aynısı · ${mealShort} (${yesterdayEntries.length} öğe · ${roundedKcal} kcal)`,
              `Same as yesterday · ${mealShort} (${yesterdayEntries.length} items · ${roundedKcal} kcal)`
            )}
      </Text>
      {!compact ? (
        <Ionicons
          name="chevron-forward"
          size={14}
          color={colors.textMuted}
          accessible={false}
          importantForAccessibility="no"
        />
      ) : null}
    </TouchableOpacity>
  );
};

export interface FoodLogComposerProps {
  selectedMeal: MealType;
  onSelectMeal: (meal: MealType) => void;
  text: string;
  onChangeText: (value: string) => void;
  onSubmit: () => void;
  isResolving?: boolean;
  /** Yesterday's entries for `selectedMeal`, if available. */
  yesterdayMealEntries?: readonly DiaryEntry[];
  /** Optional map of yesterday's entries per meal so each meal has its own "Dünün aynısı" trigger. */
  yesterdayMeals?: Partial<Record<MealType, readonly DiaryEntry[]>>;
  /** Today's entries count for `selectedMeal`. */
  todayMealEntryCount: number;
  /** Legacy callback for copying `selectedMeal` from yesterday (routes through confirm sheet). */
  onCopyYesterday?: () => void;
  /** Per-meal callback that receives `(meal, confirmItems)` to open the confirm sheet directly. */
  onCopyYesterdayMeal?: (meal: MealType, items: ConfirmItem[]) => void;
  /** Non-null when the composer targets a past day (e.g. `Dün`), shown as a context chip. */
  activeDateLabel?: string | null;
  inputRef?: React.RefObject<TextInput | null>;
  autoFocus?: boolean;
}

export const FoodLogComposer: React.FC<FoodLogComposerProps> = ({
  selectedMeal,
  onSelectMeal,
  text,
  onChangeText,
  onSubmit,
  isResolving = false,
  yesterdayMealEntries = [],
  yesterdayMeals,
  todayMealEntryCount,
  onCopyYesterday,
  onCopyYesterdayMeal,
  activeDateLabel = null,
  inputRef,
  autoFocus = false,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const trimmed = text.trim();
  const canSubmit = trimmed.length >= 2 && !isResolving;

  const activeYesterdayEntries =
    yesterdayMeals?.[selectedMeal] ?? yesterdayMealEntries;

  const perMealYesterdayOptions = useMemo(() => {
    if (!yesterdayMeals || !onCopyYesterdayMeal) return [];
    return COMPOSER_MEAL_ORDER.filter(
      meal => (yesterdayMeals[meal]?.length ?? 0) > 0
    );
  }, [yesterdayMeals, onCopyYesterdayMeal]);

  // Keep repeat affordances mounted while typing so composer height stays stable
  // with zero layout jump between empty and non-empty text states.
  const showPerMealRepeatRow =
    perMealYesterdayOptions.length > 0 && Boolean(onCopyYesterdayMeal);

  const showSelectedYesterdayChip =
    !showPerMealRepeatRow &&
    activeYesterdayEntries.length > 0 &&
    Boolean(onCopyYesterdayMeal || onCopyYesterday);

  const yesterdayTotals = useMemo(
    () => (showSelectedYesterdayChip ? computeMacroTotals(activeYesterdayEntries) : null),
    [showSelectedYesterdayChip, activeYesterdayEntries]
  );

  const selectedMealShort = translateMealType(selectedMeal.toLowerCase(), language);

  const handlePressSelectedYesterday = () => {
    if (onCopyYesterdayMeal) {
      const payload = buildYesterdayMealRepeatPayload(selectedMeal, activeYesterdayEntries);
      if (payload) {
        onCopyYesterdayMeal(payload.meal, payload.items);
      }
      return;
    }
    onCopyYesterday?.();
  };

  return (
    <View style={styles.card} testID="food-log-composer">
      {/* Explicit active-date context when composing into a past day */}
      {activeDateLabel ? (
        <View style={styles.activeDateChip} accessibilityRole="text">
          <Ionicons
            name="calendar-outline"
            size={13}
            color={colors.pastel.amber}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.activeDateChipText} numberOfLines={1} ellipsizeMode="tail">
            {pick(
              `${activeDateLabel} · ${selectedMealShort} öğününe eklenecek`,
              `${activeDateLabel} · Adding to ${selectedMealShort}`
            )}
          </Text>
        </View>
      ) : null}

      {/* Always-visible meal selector strip (equal visual weight across all 4 meals, >=44px targets) */}
      <View style={styles.mealStrip} accessibilityRole="radiogroup">
        {COMPOSER_MEAL_ORDER.map(meal => {
          const isSelected = meal === selectedMeal;
          const label = translateMealType(meal.toLowerCase(), language);
          return (
            <TouchableOpacity
              key={meal}
              style={[
                styles.mealPill,
                isSelected && styles.mealPillSelected,
              ]}
              onPress={() => onSelectMeal(meal)}
              activeOpacity={0.75}
              accessibilityRole="radio"
              accessibilityLabel={pick(`${label} öğünü`, `${label} meal`)}
              accessibilityState={{ selected: isSelected }}
            >
              <Text
                style={[
                  styles.mealPillText,
                  isSelected && styles.mealPillTextSelected,
                ]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Free-text input */}
      <View style={styles.inputRow}>
        <View style={styles.inputWrap}>
          <Ionicons
            name="create-outline"
            size={16}
            color={colors.textMuted}
            accessible={false}
            importantForAccessibility="no"
            style={styles.inputIcon}
          />
          <TextInput
            ref={inputRef}
            style={styles.textInput}
            placeholder={pick(
              '200g tavuk göğsü 150g basmati pilav, yarım kase yoğurt',
              '200g chicken breast, 150g basmati rice, half cup yogurt'
            )}
            placeholderTextColor={colors.textMuted}
            value={text}
            onChangeText={onChangeText}
            autoFocus={autoFocus}
            multiline
            maxLength={600}
            returnKeyType="done"
            blurOnSubmit
            onSubmitEditing={() => {
              if (canSubmit) onSubmit();
            }}
            autoCorrect={false}
            accessibilityLabel={pick(
              'Yediklerini yaz, örneğin 200 gram tavuk göğsü, 150 gram basmati pilav, yarım kase yoğurt',
              'Type what you ate, for example 200 grams chicken breast, 150 grams basmati rice, half cup yogurt'
            )}
            testID="food-log-composer-input"
          />
          <TouchableOpacity
            onPress={() => onChangeText('')}
            style={[styles.clearBtn, text.length === 0 && styles.clearBtnHidden]}
            disabled={text.length === 0}
            accessibilityRole="button"
            accessibilityLabel={pick('Metni temizle', 'Clear text')}
            accessibilityElementsHidden={text.length === 0}
            importantForAccessibility={text.length > 0 ? 'yes' : 'no-hide-descendants'}
          >
            <Ionicons
              name="close-circle"
              size={18}
              color={colors.textMuted}
              accessible={false}
              importantForAccessibility="no"
            />
          </TouchableOpacity>
        </View>
      </View>

      {/* Permanently mounted primary CTA (stable height — eliminates ~58px layout jump) */}
      <TouchableOpacity
        style={[
          styles.submitBtn,
          !canSubmit && styles.submitBtnDisabled,
        ]}
        onPress={onSubmit}
        disabled={!canSubmit}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={pick('Öğünü çözümle ve kontrol et', 'Analyze and review meal')}
        accessibilityState={{ disabled: !canSubmit }}
        testID="food-log-composer-submit"
      >
        {isResolving ? (
          <ActivityIndicator size="small" color={colors.textMuted} />
        ) : (
          <Ionicons
            name="sparkles-outline"
            size={15}
            color={canSubmit ? colors.primaryText : colors.textMuted}
            accessible={false}
            importantForAccessibility="no"
          />
        )}
        <Text
          style={[
            styles.submitBtnText,
            !canSubmit && styles.submitBtnTextDisabled,
          ]}
        >
          {isResolving ? pick('Çözümleniyor…', 'Analyzing…') : pick('Çözümle', 'Analyze')}
        </Text>
      </TouchableOpacity>

      {/* Per-meal "Dünün aynısı" pills when yesterdayMeals map is provided */}
      {showPerMealRepeatRow && onCopyYesterdayMeal ? (
        <View
          style={[
            styles.perMealRepeatWrap,
            trimmed.length > 0 && styles.repeatDimmedWhileTyping,
          ]}
        >
          {perMealYesterdayOptions.map(meal => (
            <MealYesterdayRepeatButton
              key={meal}
              meal={meal}
              yesterdayEntries={yesterdayMeals?.[meal] ?? []}
              onRepeatMeal={onCopyYesterdayMeal}
              compact
              disabled={isResolving}
            />
          ))}
        </View>
      ) : null}

      {/* Selected-meal "Dünün aynısı" quiet hairline chip (backwards-compatible) */}
      {showSelectedYesterdayChip && yesterdayTotals ? (
        <TouchableOpacity
          style={[
            styles.yesterdayChip,
            trimmed.length > 0 && styles.repeatDimmedWhileTyping,
          ]}
          onPress={handlePressSelectedYesterday}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={pick(
            `Dünün ${selectedMealShort} öğününü kopyala, ${activeYesterdayEntries.length} öğe, ${Math.round(yesterdayTotals.calories)} kalori${
              todayMealEntryCount > 0 ? ', onay ekranında kontrol et' : ''
            }`,
            `Copy yesterday's ${selectedMealShort}, ${activeYesterdayEntries.length} items, ${Math.round(yesterdayTotals.calories)} calories${
              todayMealEntryCount > 0 ? ', review in confirmation sheet' : ''
            }`
          )}
        >
          <Ionicons
            name="repeat-outline"
            size={15}
            color={colors.textSecondary}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.yesterdayChipText} numberOfLines={1} ellipsizeMode="tail">
            {pick(
              `Dünün aynısı · ${selectedMealShort} (${activeYesterdayEntries.length} öğe · ${Math.round(yesterdayTotals.calories)} kcal)`,
              `Same as yesterday · ${selectedMealShort} (${activeYesterdayEntries.length} items · ${Math.round(yesterdayTotals.calories)} kcal)`
            )}
          </Text>
          <Ionicons
            name="chevron-forward"
            size={14}
            color={colors.textMuted}
            accessible={false}
            importantForAccessibility="no"
          />
        </TouchableOpacity>
      ) : null}
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 12,
      gap: 10,
    },
    activeDateChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.pastel.amberBg,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    activeDateChipText: {
      flex: 1,
      fontSize: 11,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
    mealStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    mealPill: {
      flex: 1,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      height: COMPOSER_MIN_TOUCH_TARGET,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    mealPillSelected: {
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.primary,
      borderWidth: 1.5,
    },
    mealPillText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    mealPillTextSelected: {
      color: colors.textPrimary,
      fontWeight: '700',
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    inputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 8,
      paddingLeft: 10,
      paddingRight: 2,
      paddingVertical: 4,
      minHeight: 52,
      gap: 6,
    },
    inputIcon: {
      alignSelf: 'flex-start',
      marginTop: 12,
    },
    textInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 13,
      lineHeight: 19,
      minHeight: 40,
      maxHeight: 96,
      paddingVertical: 6,
    },
    clearBtn: {
      width: COMPOSER_MIN_TOUCH_TARGET,
      height: COMPOSER_MIN_TOUCH_TARGET,
      minWidth: COMPOSER_MIN_TOUCH_TARGET,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
    },
    clearBtnHidden: {
      opacity: 0,
    },
    submitBtn: {
      minHeight: 48,
      height: 48,
      borderRadius: 8,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
    },
    submitBtnDisabled: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
    },
    submitBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.primaryText,
    },
    submitBtnTextDisabled: {
      color: colors.textMuted,
    },
    perMealRepeatWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 6,
    },
    repeatDimmedWhileTyping: {
      opacity: 0.65,
    },
    headerRepeatPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 8,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
    },
    headerRepeatPillText: {
      fontSize: 11.5,
      fontWeight: '600',
      color: colors.textPrimary,
    },
    repeatDisabled: {
      opacity: 0.5,
    },
    yesterdayChip: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 8,
    },
    yesterdayChipText: {
      flex: 1,
      fontSize: 12,
      fontWeight: '600',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
  });
