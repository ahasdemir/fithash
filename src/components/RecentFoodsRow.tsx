import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import { CUSTOM_FOOD_UI_COPY, RecentFrequentFood } from '../services/fatsecret';

export interface RecentFoodsRowProps {
  items: readonly RecentFrequentFood[];
  onSelectFood: (item: RecentFrequentFood) => void;
}

export const RecentFoodsRow: React.FC<RecentFoodsRowProps> = ({
  items,
  onSelectFood,
}) => {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  if (items.length === 0) {
    return null;
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Ionicons
          name="time-outline"
          size={12}
          color={colors.textMuted}
          accessible={false}
          importantForAccessibility="no"
        />
        <Text style={styles.headerLabel}>SIK VE SON KULLANILANLAR</Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.chipsScrollContent}
      >
        {items.map(item => (
          <TouchableOpacity
            key={item.key}
            style={[styles.chip, item.isCustom && styles.chipCustom]}
            onPress={() => onSelectFood(item)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={`${item.chipLabel}${item.isCustom ? `, ${CUSTOM_FOOD_UI_COPY.badgeLabel}` : ''}. Yazı alanına doldur.`}
          >
            <Text style={styles.chipName} numberOfLines={1}>
              {item.name}
            </Text>
            <Text style={styles.chipSep}>·</Text>
            <Text style={styles.chipAmount} numberOfLines={1}>
              {item.lastAmountLabel}
            </Text>
            {item.isCustom ? (
              <View style={styles.customBadge}>
                <Text style={styles.customBadgeText}>{CUSTOM_FOOD_UI_COPY.badgeLabel}</Text>
              </View>
            ) : null}
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: {
      gap: 6,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 2,
    },
    headerLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.7,
      color: colors.textMuted,
    },
    chipsScrollContent: {
      gap: 7,
      paddingRight: 4,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 7,
      gap: 5,
      maxWidth: 260,
    },
    chipCustom: {
      borderColor: colors.pastel.lavender,
      backgroundColor: colors.surfaceElevated,
    },
    chipName: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textPrimary,
      flexShrink: 1,
    },
    chipSep: {
      fontSize: 12,
      color: colors.textMuted,
    },
    chipAmount: {
      fontSize: 11.5,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    customBadge: {
      backgroundColor: colors.pastel.lavenderBg,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1.5,
      marginLeft: 2,
    },
    customBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      color: colors.pastel.lavender,
    },
  });
