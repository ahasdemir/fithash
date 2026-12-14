import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import { AppLanguage, useI18n } from '../i18n';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  FoodQualifierKind,
  ResolvedFoodCandidate,
} from '../services/fatsecret';

export interface FoodCandidateChipsProps {
  candidates: readonly ResolvedFoodCandidate[];
  selectedIndex: number;
  onSelectCandidate: (index: number) => void;
  onOpenManualSearch: () => void;
  disabled?: boolean;
}

export function getQualifierColors(kind: FoodQualifierKind, colors: ThemeColors) {
  switch (kind) {
    case 'cooked':
      return { fg: colors.pastel.green, bg: colors.pastel.greenBg };
    case 'raw':
      return { fg: colors.pastel.rose, bg: colors.pastel.roseBg };
    case 'dry':
      return { fg: colors.pastel.amber, bg: colors.pastel.amberBg };
    case 'brand':
      return { fg: colors.pastel.cyan, bg: colors.pastel.cyanBg };
    case 'sauce':
      return { fg: colors.pastel.lavender, bg: colors.pastel.lavenderBg };
    default:
      return { fg: colors.textSecondary, bg: colors.surfaceSubtle };
  }
}

export function localizeQualifierLabel(
  qualifier: { kind: FoodQualifierKind; label: string },
  language: AppLanguage
): string {
  if (language === 'tr') return qualifier.label;
  switch (qualifier.kind) {
    case 'cooked':
      return 'Cooked';
    case 'raw':
      return 'Raw';
    case 'dry':
      return 'Dry';
    case 'sauce':
      return 'Sauce';
    case 'brand':
      return qualifier.label === 'Marka' ? 'Brand' : qualifier.label;
    default:
      return qualifier.label === 'Genel' ? 'Generic' : qualifier.label;
  }
}

export const FoodCandidateChips: React.FC<FoodCandidateChipsProps> = ({
  candidates,
  selectedIndex,
  onSelectCandidate,
  onOpenManualSearch,
  disabled = false,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const visibleCandidates = candidates.slice(0, 3);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.row}
    >
      {visibleCandidates.map((cand, idx) => {
        const isSelected = idx === selectedIndex;
        const isCustom = cand.foodType === CUSTOM_FOOD_TYPE;
        const qualTone = isCustom
          ? { fg: colors.pastel.lavender, bg: colors.pastel.lavenderBg }
          : getQualifierColors(cand.qualifier.kind, colors);
        const pillLabel = isCustom
          ? pick(CUSTOM_FOOD_UI_COPY.badgeLabel, 'Custom')
          : localizeQualifierLabel(cand.qualifier, language);
        const kcalText =
          cand.kcalPer100g !== null
            ? `${cand.kcalPer100g} kcal/100g`
            : `${Math.round(cand.serving.calories)} kcal`;
        const proteinText =
          cand.proteinPer100g !== null ? `P ${Math.round(cand.proteinPer100g)}g` : '';

        return (
          <TouchableOpacity
            key={`${cand.foodType}_${cand.foodId}_${cand.serving.servingId}_${idx}`}
            style={[styles.chip, isSelected && styles.chipSelected]}
            onPress={() => onSelectCandidate(idx)}
            disabled={disabled}
            activeOpacity={0.75}
            accessibilityRole="radio"
            accessibilityState={{ selected: isSelected }}
            accessibilityLabel={pick(
              `${cand.name}, ${pillLabel}, 100 gramda ${cand.kcalPer100g ?? Math.round(cand.serving.calories)} kalori${cand.proteinPer100g !== null ? `, ${Math.round(cand.proteinPer100g)} gram protein` : ''}`,
              `${cand.name}, ${pillLabel}, ${cand.kcalPer100g ?? Math.round(cand.serving.calories)} calories per 100g${cand.proteinPer100g !== null ? `, ${Math.round(cand.proteinPer100g)}g protein` : ''}`
            )}
          >
            <View style={styles.chipTopLine}>
              {isSelected ? (
                <Ionicons
                  name="checkmark-circle"
                  size={13}
                  color={colors.primary}
                  accessible={false}
                  importantForAccessibility="no"
                />
              ) : null}
              <Text style={styles.chipName} numberOfLines={1} ellipsizeMode="tail">
                {cand.name}
              </Text>
              <View style={[styles.qualPill, { backgroundColor: qualTone.bg }]}>
                <Text
                  style={[styles.qualText, { color: qualTone.fg }]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {pillLabel}
                </Text>
              </View>
            </View>

            <View style={styles.chipBottomLine}>
              <Text style={styles.chipKcal} numberOfLines={1} ellipsizeMode="tail">
                {kcalText}
              </Text>
              {proteinText ? (
                <Text style={styles.chipProtein} numberOfLines={1} ellipsizeMode="tail">
                  · {proteinText}
                </Text>
              ) : null}
            </View>
          </TouchableOpacity>
        );
      })}

      {/* Trailing manual search ghost chip */}
      <TouchableOpacity
        style={styles.moreChip}
        onPress={onOpenManualSearch}
        disabled={disabled}
        activeOpacity={0.75}
        accessibilityRole="button"
        accessibilityLabel={pick('Başka besin ara', 'Search another food')}
      >
        <Ionicons
          name="search-outline"
          size={14}
          color={colors.textSecondary}
          accessible={false}
          importantForAccessibility="no"
        />
        <Text style={styles.moreChipText} numberOfLines={1}>
          {pick('Başka ara…', 'Search more…')}
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'stretch',
      gap: 6,
      paddingTop: 2,
    },
    chip: {
      minWidth: 136,
      maxWidth: 220,
      minHeight: 50,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surface,
      paddingHorizontal: 9,
      paddingVertical: 6,
      justifyContent: 'space-between',
      gap: 3,
    },
    chipSelected: {
      borderColor: colors.primary,
      borderWidth: 1.5,
      backgroundColor: colors.surfaceSubtle,
    },
    chipTopLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    chipName: {
      flex: 1,
      minWidth: 0,
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    qualPill: {
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
      maxWidth: 84,
      flexShrink: 1,
    },
    qualText: {
      fontSize: 9,
      fontWeight: '700',
    },
    chipBottomLine: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 4,
    },
    chipKcal: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    chipProtein: {
      fontSize: 10,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
      flexShrink: 1,
    },
    moreChip: {
      minHeight: 50,
      minWidth: 96,
      borderRadius: 8,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: colors.borderDark,
      backgroundColor: 'transparent',
      paddingHorizontal: 10,
      paddingVertical: 6,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
    },
    moreChipText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
    },
  });
