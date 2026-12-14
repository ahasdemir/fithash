import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import { useI18n } from '../i18n';
import {
  COMPOSER_MIN_TOUCH_TARGET,
  CUSTOM_FOOD_UI_COPY,
  MAX_FAVORITE_FOODS,
  RecentFrequentFood,
} from '../services/fatsecret';

export interface RecentFoodsRowProps {
  items: readonly RecentFrequentFood[];
  /**
   * One-tap re-log handler: opens the confirm sheet directly with the prior amount
   * filled and focused (bypassing the text composer). Takes precedence over `onSelectFood`.
   */
  onQuickRelog?: (item: RecentFrequentFood) => void;
  /**
   * Backwards-compatible composer-prefill handler. When `onQuickRelog` is also supplied
   * this stays reachable as the secondary action on long-press.
   */
  onSelectFood?: (item: RecentFrequentFood) => void;
  /** Pins or unpins a food as a favorite (up to 5 pinned, persisted in AsyncStorage). */
  onToggleFavorite?: (item: RecentFrequentFood) => void;
  /** Optional notice shown when the user tries to pin more than 5 favorites. */
  favoriteLimitMessage?: string | null;
}

export const RecentFoodsRow: React.FC<RecentFoodsRowProps> = ({
  items,
  onQuickRelog,
  onSelectFood,
  onToggleFavorite,
  favoriteLimitMessage,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  if (items.length === 0) {
    return null;
  }

  const customBadgeLabel = pick(CUSTOM_FOOD_UI_COPY.badgeLabel, 'Custom');
  const pinnedCount = items.filter(item => item.isFavorite).length;
  const handlePressChip = (item: RecentFrequentFood) => {
    if (onQuickRelog) {
      onQuickRelog(item);
    } else if (onSelectFood) {
      onSelectFood(item);
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Ionicons
          name={pinnedCount > 0 ? 'star' : 'time-outline'}
          size={12}
          color={pinnedCount > 0 ? colors.pastel.amber : colors.textMuted}
          accessible={false}
          importantForAccessibility="no"
        />
        <Text style={styles.headerLabel}>
          {pinnedCount > 0
            ? pick(
                `FAVORİLER (${pinnedCount}/${MAX_FAVORITE_FOODS}) VE SIK KULLANILANLAR`,
                `FAVORITES (${pinnedCount}/${MAX_FAVORITE_FOODS}) & FREQUENT`
              )
            : pick('SIK VE SON KULLANILANLAR', 'RECENT & FREQUENT')}
        </Text>
      </View>

      {favoriteLimitMessage ? (
        <Text style={styles.limitNotice} accessibilityLiveRegion="polite">
          {favoriteLimitMessage}
        </Text>
      ) : null}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.chipsScrollContent}
      >
        {items.map(item => {
          const isFav = Boolean(item.isFavorite);
          return (
            <View
              key={item.key}
              style={[
                styles.chipShell,
                isFav && styles.chipFavorite,
                item.isCustom && styles.chipCustom,
              ]}
            >
              {onToggleFavorite ? (
                <TouchableOpacity
                  style={styles.starBtn}
                  onPress={() => onToggleFavorite(item)}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isFav
                      ? pick(
                          `${item.name} besinini favorilerden çıkar`,
                          `Remove ${item.name} from favorites`
                        )
                      : pick(
                          `${item.name} besinini favorilere sabitle`,
                          `Pin ${item.name} to favorites`
                        )
                  }
                  accessibilityState={{ selected: isFav }}
                >
                  <Ionicons
                    name={isFav ? 'star' : 'star-outline'}
                    size={15}
                    color={isFav ? colors.pastel.amber : colors.textMuted}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                </TouchableOpacity>
              ) : isFav ? (
                <Ionicons
                  name="star"
                  size={12}
                  color={colors.pastel.amber}
                  style={styles.staticStar}
                  accessible={false}
                  importantForAccessibility="no"
                />
              ) : null}

              <TouchableOpacity
                style={styles.chipMain}
                onPress={() => handlePressChip(item)}
                onLongPress={
                  onQuickRelog && onSelectFood ? () => onSelectFood(item) : undefined
                }
                delayLongPress={350}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel={pick(
                  `${item.chipLabel}${isFav ? ', favori' : ''}${
                    item.isCustom ? `, ${CUSTOM_FOOD_UI_COPY.badgeLabel}` : ''
                  }. ${
                    onQuickRelog
                      ? 'Tek dokunuşla onay ekranında aç.'
                      : 'Besini yazı alanına ekle.'
                  }`,
                  `${item.chipLabel}${isFav ? ', favorite' : ''}${
                    item.isCustom ? `, ${customBadgeLabel}` : ''
                  }. ${
                    onQuickRelog
                      ? 'Tap to open in confirmation sheet.'
                      : 'Tap to add to meal input.'
                  }`
                )}
                accessibilityHint={
                  onQuickRelog && onSelectFood
                    ? pick(
                        'Uzun basınca miktarı yazı alanına ekler.',
                        'Long press to insert into meal input.'
                      )
                    : undefined
                }
              >
                <Text style={styles.chipName} numberOfLines={2}>
                  {item.name}
                </Text>
                <Text style={styles.chipSep}>·</Text>
                <Text style={styles.chipAmount} numberOfLines={1}>
                  {item.lastAmountLabel}
                </Text>
                {item.isCustom ? (
                  <View style={styles.customBadge}>
                    <Text style={styles.customBadgeText}>{customBadgeLabel}</Text>
                  </View>
                ) : null}
              </TouchableOpacity>
            </View>
          );
        })}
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
    limitNotice: {
      fontSize: 11,
      color: colors.pastel.amber,
      paddingHorizontal: 2,
    },
    chipsScrollContent: {
      gap: 7,
      paddingRight: 4,
    },
    chipShell: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      maxWidth: 280,
      overflow: 'hidden',
    },
    chipFavorite: {
      borderColor: colors.pastel.amber,
      backgroundColor: colors.surfaceElevated,
    },
    chipCustom: {
      borderColor: colors.pastel.lavender,
      backgroundColor: colors.surfaceElevated,
    },
    starBtn: {
      minWidth: COMPOSER_MIN_TOUCH_TARGET,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
    },
    staticStar: {
      marginLeft: 10,
      marginRight: -2,
    },
    chipMain: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 5,
      flexShrink: 1,
      flexWrap: 'wrap',
      maxWidth: 220,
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
