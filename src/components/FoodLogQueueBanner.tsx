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
import { MealType, OfflineQueueRecord } from '../services/fatsecret';

const FULL_MEAL_LABELS: Record<MealType, string> = {
  Breakfast: 'Kahvaltı',
  Lunch: 'Öğle Yemeği',
  Dinner: 'Akşam Yemeği',
  Other: 'Ara Öğün',
};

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
  const styles = useMemo(() => createStyles(colors), [colors]);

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
    ? FULL_MEAL_LABELS[resolvedBatches[0].meal]
    : 'Öğün';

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
                Gönderilmeyi bekleyen {totalResolvedItems} kayıt var
              </Text>
              <Text style={styles.subtitle}>
                Bağlantı gelince {primaryBatchMeal} olarak otomatik gönderilecek.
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
              accessibilityLabel="Bekleyen kayıtları şimdi göndermeyi dene"
            >
              {isFlushing ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <Text style={styles.actionBtnText}>Şimdi dene</Text>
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
              accessibilityLabel="Bekleyen kayıtları sil"
            >
              <Text style={styles.ghostDeleteText}>Sil</Text>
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
                <Text style={styles.title}>Çevrimdışı taslak bekliyor</Text>
                <Text style={styles.subtitle} numberOfLines={2}>
                  &quot;{snippet}&quot; · Bağlantı gelince onaylayıp kaydedebilirsin.
                </Text>
              </View>
            </View>

            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={styles.actionBtn}
                onPress={() => onOpenDraft(draft)}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel="Çevrimdışı taslağı onayla"
              >
                <Text style={styles.actionBtnText}>Onayla</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.ghostDeleteBtn}
                onPress={() => onDeleteRecord(draft.id)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel="Taslağı sil"
              >
                <Text style={styles.ghostDeleteText}>Sil</Text>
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
