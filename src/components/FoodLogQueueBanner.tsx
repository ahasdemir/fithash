import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import { useI18n } from '../i18n';
import { MealType, OfflineQueueRecord } from '../services/fatsecret';

export interface FoodLogQueueBannerProps {
  records: readonly OfflineQueueRecord[];
  isFlushing: boolean;
  onRetryFlush: () => void;
  onOpenDraft: (record: Extract<OfflineQueueRecord, { kind: 'raw_draft' }>) => void;
  onDeleteRecord: (recordId: string) => void;
}

export const FoodLogQueueBanner: React.FC<FoodLogQueueBannerProps> = ({
  records,
  isFlushing,
  onRetryFlush,
  onOpenDraft,
  onDeleteRecord,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const fullMealLabels: Record<MealType, string> = useMemo(
    () => ({
      Breakfast: pick('Kahvaltı', 'Breakfast'),
      Lunch: pick('Öğle Yemeği', 'Lunch'),
      Dinner: pick('Akşam Yemeği', 'Dinner'),
      Other: pick('Ara Öğün', 'Snack'),
    }),
    [pick]
  );

  if (records.length === 0) return null;

  const resolvedBatches = records.filter(
    (r): r is Extract<OfflineQueueRecord, { kind: 'resolved_batch' }> =>
      r.kind === 'resolved_batch'
  );
  const rawDrafts = records.filter(
    (r): r is Extract<OfflineQueueRecord, { kind: 'raw_draft' }> =>
      r.kind === 'raw_draft'
  );

  const totalResolvedItems = resolvedBatches.reduce((sum, b) => sum + b.items.length, 0);
  const primaryBatchMeal = resolvedBatches[0]
    ? fullMealLabels[resolvedBatches[0].meal]
    : pick('Öğün', 'Meal');

  return (
    <View style={styles.stack}>
      {totalResolvedItems > 0 ? (
        <View style={styles.bannerCard} accessibilityRole="alert">
          <View style={styles.bannerTop}>
            <View style={styles.iconWrap}>
              <Ionicons
                name="cloud-upload-outline"
                size={16}
                color={colors.pastel.amber}
                accessible={false}
                importantForAccessibility="no"
              />
            </View>
            <View style={styles.textCol}>
              <Text style={styles.title}>
                {pick(
                  `Gönderilmeyi bekleyen ${totalResolvedItems} kayıt var`,
                  totalResolvedItems === 1
                    ? '1 entry pending sync'
                    : `${totalResolvedItems} entries pending sync`
                )}
              </Text>
              <Text style={styles.subtitle}>
                {pick(
                  `Bağlantı gelince ${primaryBatchMeal} olarak otomatik gönderilecek.`,
                  `Will auto-sync to ${primaryBatchMeal} once back online.`
                )}
              </Text>
            </View>
          </View>

          <View style={styles.actionsRow}>
            <TouchableOpacity
              style={styles.actionBtn}
              onPress={onRetryFlush}
              disabled={isFlushing}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={pick(
                'Bekleyen kayıtları şimdi göndermeyi dene',
                'Try syncing pending entries now'
              )}
            >
              {isFlushing ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <Text style={styles.actionBtnText}>{pick('Şimdi dene', 'Try now')}</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.ghostDeleteBtn}
              onPress={() => {
                resolvedBatches.forEach(b => onDeleteRecord(b.id));
              }}
              disabled={isFlushing}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel={pick('Bekleyen kayıtları sil', 'Delete pending entries')}
            >
              <Text style={styles.ghostDeleteText}>{pick('Sil', 'Delete')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {rawDrafts.map(draft => {
        const snippet =
          draft.rawText.length > 42
            ? `${draft.rawText.slice(0, 42).trim()}…`
            : draft.rawText;
        return (
          <View key={draft.id} style={styles.bannerCard}>
            <View style={styles.bannerTop}>
              <View style={styles.iconWrap}>
                <Ionicons
                  name="document-text-outline"
                  size={16}
                  color={colors.pastel.amber}
                  accessible={false}
                  importantForAccessibility="no"
                />
              </View>
              <View style={styles.textCol}>
                <Text style={styles.title}>
                  {pick('Çevrimdışı taslak bekliyor', 'Offline draft pending')}
                </Text>
                <Text style={styles.subtitle} numberOfLines={2}>
                  {pick(
                    `"${snippet}" · Bağlantı gelince onaylayıp kaydedebilirsin.`,
                    `"${snippet}" · Review and log once back online.`
                  )}
                </Text>
              </View>
            </View>

            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={styles.actionBtn}
                onPress={() => onOpenDraft(draft)}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel={pick('Çevrimdışı taslağı onayla', 'Review offline draft')}
              >
                <Text style={styles.actionBtnText}>{pick('Onayla', 'Review')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.ghostDeleteBtn}
                onPress={() => onDeleteRecord(draft.id)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={pick('Taslağı sil', 'Delete draft')}
              >
                <Text style={styles.ghostDeleteText}>{pick('Sil', 'Delete')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    stack: {
      gap: 8,
    },
    bannerCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.pastel.amber,
      borderRadius: 10,
      padding: 11,
      gap: 9,
    },
    bannerTop: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 9,
    },
    iconWrap: {
      width: 28,
      height: 28,
      borderRadius: 7,
      backgroundColor: colors.pastel.amberBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    textCol: {
      flex: 1,
      gap: 2,
    },
    title: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    subtitle: {
      fontSize: 11,
      color: colors.textSecondary,
      lineHeight: 16,
    },
    actionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    actionBtn: {
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 7,
      paddingHorizontal: 12,
      paddingVertical: 7,
      minHeight: 34,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    ghostDeleteBtn: {
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    ghostDeleteText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textMuted,
    },
  });
