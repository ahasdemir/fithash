import React, { useMemo } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import {
  COMPOSER_MEAL_ORDER,
  DiaryEntry,
  MealType,
  computeMacroTotals,
} from '../services/fatsecret';

export const SHORT_MEAL_LABELS: Record<MealType, string> = {
  Lunch: 'Öğle',
  Dinner: 'Akşam',
  Other: 'Ara Öğün',
  Breakfast: 'Kahvaltı',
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
  /** Today's entries count for `selectedMeal` (chip hidden once today has >= 1 entry). */
  todayMealEntryCount: number;
  onCopyYesterday?: () => void;
  inputRef?: React.RefObject<TextInput | null>;
}

export const FoodLogComposer: React.FC<FoodLogComposerProps> = ({
  selectedMeal,
  onSelectMeal,
  text,
  onChangeText,
  onSubmit,
  isResolving = false,
  yesterdayMealEntries = [],
  todayMealEntryCount,
  onCopyYesterday,
  inputRef,
}) => {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const trimmed = text.trim();
  const canSubmit = trimmed.length >= 2 && !isResolving;

  const showYesterdayChip =
    trimmed.length === 0 &&
    todayMealEntryCount === 0 &&
    yesterdayMealEntries.length > 0 &&
    Boolean(onCopyYesterday);

  const yesterdayTotals = useMemo(
    () => (showYesterdayChip ? computeMacroTotals(yesterdayMealEntries) : null),
    [showYesterdayChip, yesterdayMealEntries]
  );

  const selectedMealShort = SHORT_MEAL_LABELS[selectedMeal];

  return (
    <View style={styles.card}>
      {/* Always-visible meal override pill strip (frequency-ordered) */}
      <View style={styles.mealStrip} accessibilityRole="radiogroup">
        {COMPOSER_MEAL_ORDER.map(meal => {
          const isSelected = meal === selectedMeal;
          const isQuietBreakfast = meal === 'Breakfast' && !isSelected;
          const label = SHORT_MEAL_LABELS[meal];
          return (
            <TouchableOpacity
              key={meal}
              style={[
                styles.mealPill,
                isSelected && styles.mealPillSelected,
                isQuietBreakfast && styles.mealPillQuiet,
              ]}
              onPress={() => onSelectMeal(meal)}
              activeOpacity={0.75}
              hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
              accessibilityRole="radio"
              accessibilityLabel={`${label} öğünü`}
              accessibilityState={{ selected: isSelected }}
            >
              <Text
                style={[
                  styles.mealPillText,
                  isSelected && styles.mealPillTextSelected,
                  isQuietBreakfast && styles.mealPillTextQuiet,
                ]}
                numberOfLines={1}
              >
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Free-text input + conditional single primary CTA */}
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
            placeholder="150 g tavuk göğsü, 50 g makarna, 15 g sriracha"
            placeholderTextColor={colors.textMuted}
            value={text}
            onChangeText={onChangeText}
            multiline
            maxLength={600}
            returnKeyType="done"
            blurOnSubmit
            onSubmitEditing={() => {
              if (canSubmit) onSubmit();
            }}
            autoCorrect={false}
            accessibilityLabel="Yediklerini yaz, örneğin 150 gram tavuk göğsü, 50 gram makarna"
          />
          {text.length > 0 ? (
            <TouchableOpacity
              onPress={() => onChangeText('')}
              style={styles.clearBtn}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel="Metni temizle"
            >
              <Ionicons
                name="close-circle"
                size={16}
                color={colors.textMuted}
                accessible={false}
                importantForAccessibility="no"
              />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* Single primary monochrome button revealed ONLY when text >= 2 chars */}
      {trimmed.length >= 2 ? (
        <TouchableOpacity
          style={[styles.submitBtn, isResolving && styles.submitBtnDisabled]}
          onPress={onSubmit}
          disabled={!canSubmit}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Öğünü çözümle ve kontrol et"
        >
          <Ionicons
            name="sparkles-outline"
            size={15}
            color={colors.primaryText}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.submitBtnText}>
            {isResolving ? 'Çözümleniyor…' : 'Çözümle'}
          </Text>
        </TouchableOpacity>
      ) : null}

      {/* Conditional "Dünün aynısı" quiet hairline chip */}
      {showYesterdayChip && yesterdayTotals ? (
        <TouchableOpacity
          style={styles.yesterdayChip}
          onPress={onCopyYesterday}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel={`Dünün ${selectedMealShort} öğününü kopyala, ${yesterdayMealEntries.length} öğe, ${Math.round(yesterdayTotals.calories)} kalori`}
        >
          <Ionicons
            name="repeat-outline"
            size={15}
            color={colors.textSecondary}
            accessible={false}
            importantForAccessibility="no"
          />
          <Text style={styles.yesterdayChipText} numberOfLines={1}>
            Dünün aynısı · {selectedMealShort} ({yesterdayMealEntries.length} öğe ·{' '}
            {Math.round(yesterdayTotals.calories)} kcal)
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
    mealStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    mealPill: {
      flex: 1,
      height: 36,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    mealPillSelected: {
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.primary,
      borderWidth: 1.5,
    },
    mealPillQuiet: {
      opacity: 0.72,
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
    mealPillTextQuiet: {
      color: colors.textMuted,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    inputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'flex-start',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      minHeight: 44,
      gap: 8,
    },
    inputIcon: {
      marginTop: 3,
    },
    textInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 13,
      lineHeight: 19,
      maxHeight: 96,
      paddingVertical: 0,
    },
    clearBtn: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    submitBtn: {
      height: 48,
      borderRadius: 8,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
    },
    submitBtnDisabled: {
      opacity: 0.5,
    },
    submitBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.primaryText,
    },
    yesterdayChip: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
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
