import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, useTheme } from '../theme';
import { DiaryEntry, EntryRowMutationState } from '../services/fatsecret';

const SWIPE_ACTION_WIDTH = 76;
const SWIPE_TRIGGER_THRESHOLD = 44;

export interface DiaryEntryRowProps {
  entry: DiaryEntry;
  isLast: boolean;
  mutationState?: EntryRowMutationState;
  onPressEdit: (entry: DiaryEntry) => void;
  onRequestDelete: (entry: DiaryEntry) => void;
}

function formatGram(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatKcal(value: number): string {
  return `${Math.round(value)}`;
}

export const DiaryEntryRow: React.FC<DiaryEntryRowProps> = ({
  entry,
  isLast,
  mutationState,
  onPressEdit,
  onRequestDelete,
}) => {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const status = mutationState?.status ?? 'idle';
  const isBusy = status === 'siliniyor';
  const isDeletedPendingRefresh = status === 'silindi';
  const isError = status === 'hata';

  const translateX = useRef(new Animated.Value(0)).current;
  const isSwipeOpenRef = useRef(false);
  const [isSwipeRevealed, setIsSwipeRevealed] = useState(false);
  const isSwipeRevealedRef = useRef(false);

  const setSwipeRevealed = (revealed: boolean) => {
    if (isSwipeRevealedRef.current !== revealed) {
      isSwipeRevealedRef.current = revealed;
      setIsSwipeRevealed(revealed);
    }
  };

  const springTo = (toValue: number) => {
    isSwipeOpenRef.current = toValue !== 0;
    if (toValue !== 0) {
      setSwipeRevealed(true);
    }
    Animated.spring(translateX, {
      toValue,
      useNativeDriver: Platform.OS !== 'web',
      bounciness: 0,
      speed: 22,
    }).start(({ finished }) => {
      if (finished && toValue === 0 && !isSwipeOpenRef.current) {
        setSwipeRevealed(false);
      }
    });
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, gesture) => {
          if (isBusy || isDeletedPendingRefresh) return false;
          // Capture only predominantly horizontal swipes so vertical scroll stays smooth.
          return (
            Math.abs(gesture.dx) > 10 &&
            Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.4
          );
        },
        onPanResponderMove: (_evt, gesture) => {
          const baseOffset = isSwipeOpenRef.current ? -SWIPE_ACTION_WIDTH : 0;
          const next = Math.min(0, Math.max(-SWIPE_ACTION_WIDTH - 16, baseOffset + gesture.dx));
          if (next < -2) {
            setSwipeRevealed(true);
          }
          translateX.setValue(next);
        },
        onPanResponderRelease: (_evt, gesture) => {
          const baseOffset = isSwipeOpenRef.current ? -SWIPE_ACTION_WIDTH : 0;
          const projected = baseOffset + gesture.dx;
          if (projected <= -SWIPE_TRIGGER_THRESHOLD || gesture.vx < -0.45) {
            springTo(-SWIPE_ACTION_WIDTH);
          } else {
            springTo(0);
          }
        },
        onPanResponderTerminate: () => {
          springTo(0);
        },
      }),
    [isBusy, isDeletedPendingRefresh, translateX]
  );

  const handleRowPress = () => {
    if (isBusy || isDeletedPendingRefresh) return;
    if (isSwipeOpenRef.current) {
      springTo(0);
      return;
    }
    onPressEdit(entry);
  };

  const handleRowLongPress = () => {
    if (isBusy || isDeletedPendingRefresh) return;
    springTo(0);
    onRequestDelete(entry);
  };

  const handleSwipeDeletePress = () => {
    if (isBusy || isDeletedPendingRefresh) return;
    springTo(0);
    onRequestDelete(entry);
  };

  const handleInlineDeletePress = () => {
    if (isBusy || isDeletedPendingRefresh) return;
    if (isSwipeOpenRef.current) {
      springTo(0);
    }
    onRequestDelete(entry);
  };

  return (
    <View style={[styles.outerWrap, !isLast && styles.outerBorder]}>
      {/* Behind-row Swipe-Left Delete Action (mounted only while swiped so no occluded "Sil" exists at rest) */}
      {isSwipeRevealed ? (
        <View style={styles.swipeActionsBack}>
          <TouchableOpacity
            style={styles.swipeDeleteBtn}
            onPress={handleSwipeDeletePress}
            disabled={isBusy || isDeletedPendingRefresh}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={`${entry.name} kaydını sil`}
          >
            <Ionicons name="trash-outline" size={16} color={colors.pastel.rose} />
            <Text style={styles.swipeDeleteText}>Sil</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Foreground Interactive Entry Row */}
      <Animated.View
        style={[styles.foregroundWrap, { transform: [{ translateX }] }]}
        {...panResponder.panHandlers}
      >
        <View
          style={[
            styles.entryRow,
            isBusy && styles.entryRowBusy,
            isDeletedPendingRefresh && styles.entryRowDeleted,
            isError && styles.entryRowError,
          ]}
        >
          {/* Main row content slot: tap to edit, long-press to delete */}
          <TouchableOpacity
            style={styles.entryMainTouch}
            onPress={handleRowPress}
            onLongPress={handleRowLongPress}
            delayLongPress={380}
            disabled={isBusy || isDeletedPendingRefresh}
            activeOpacity={0.78}
            accessibilityRole="button"
            accessibilityLabel={`${entry.name}, ${entry.servingDescription || ''}, ${formatKcal(entry.calories)} kalori. Düzenlemek için dokun, silmek için basılı tut veya sola kaydır.`}
            testID={`diary-row-edit-${entry.entryId}`}
          >
            <View style={styles.entryLeft}>
              <View style={styles.entryTitleRow}>
                <Text
                  style={[
                    styles.entryName,
                    isDeletedPendingRefresh && styles.strikethroughText,
                  ]}
                  numberOfLines={1}
                >
                  {entry.name}
                </Text>
                {entry.brandName ? (
                  <View style={styles.brandChip}>
                    <Text style={styles.brandChipText} numberOfLines={1}>
                      {entry.brandName}
                    </Text>
                  </View>
                ) : null}
              </View>

              {entry.servingDescription ? (
                <Text style={styles.entryServing} numberOfLines={1}>
                  {entry.servingDescription}
                </Text>
              ) : null}

              {/* Per-row mutation state badge (siliniyor / silindi / hata) */}
              {isBusy ? (
                <View style={styles.stateRow}>
                  <ActivityIndicator size="small" color={colors.pastel.amber} />
                  <Text style={[styles.stateText, { color: colors.pastel.amber }]}>
                    Siliniyor…
                  </Text>
                </View>
              ) : isDeletedPendingRefresh ? (
                <View style={styles.stateRow}>
                  <Ionicons name="checkmark-circle-outline" size={13} color={colors.pastel.green} />
                  <Text style={[styles.stateText, { color: colors.pastel.green }]}>
                    Silindi · günlük yenilenemedi
                  </Text>
                </View>
              ) : isError ? (
                <View style={styles.stateRow}>
                  <Ionicons name="alert-circle-outline" size={13} color={colors.pastel.rose} />
                  <Text style={[styles.stateText, { color: colors.pastel.rose }]} numberOfLines={1}>
                    Hata{mutationState?.errorMessage ? ` · ${mutationState.errorMessage}` : ''}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.entryRight}>
              <Text style={styles.entryKcal}>{formatKcal(entry.calories)} kcal</Text>
              <Text style={styles.entryMacros}>
                P {formatGram(entry.protein)} · K {formatGram(entry.carbs)} · Y{' '}
                {formatGram(entry.fat)}
              </Text>
            </View>
          </TouchableOpacity>

          {/* Trailing delete button slot: independent 44x44 touch target, never swallowed by row edit */}
          <TouchableOpacity
            style={styles.inlineDeleteBtn}
            onPress={handleInlineDeletePress}
            disabled={isBusy || isDeletedPendingRefresh}
            activeOpacity={0.72}
            accessibilityRole="button"
            accessibilityLabel={`${entry.name} kaydını sil`}
            testID={`diary-row-delete-${entry.entryId}`}
          >
            <View style={styles.inlineDeleteIconWrap}>
              <Ionicons name="trash-outline" size={16} color={colors.pastel.rose} />
            </View>
          </TouchableOpacity>
        </View>
      </Animated.View>
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    outerWrap: {
      position: 'relative',
      overflow: 'hidden',
      backgroundColor: colors.surface,
    },
    outerBorder: {
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    swipeActionsBack: {
      ...StyleSheet.absoluteFillObject,
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'stretch',
      backgroundColor: colors.pastel.roseBg,
    },
    swipeDeleteBtn: {
      width: SWIPE_ACTION_WIDTH,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      borderLeftWidth: 1,
      borderLeftColor: colors.border,
    },
    swipeDeleteText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.pastel.rose,
    },
    foregroundWrap: {
      backgroundColor: colors.surface,
    },
    entryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 14,
      paddingRight: 4,
      backgroundColor: colors.surface,
    },
    entryRowBusy: {
      opacity: 0.65,
    },
    entryRowDeleted: {
      opacity: 0.55,
      backgroundColor: colors.surfaceSubtle,
    },
    entryRowError: {
      backgroundColor: colors.pastel.roseBg,
    },
    entryMainTouch: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 11,
      paddingRight: 6,
      gap: 10,
      minHeight: 44,
    },
    inlineDeleteBtn: {
      width: 44,
      height: 44,
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    inlineDeleteIconWrap: {
      width: 32,
      height: 32,
      borderRadius: 8,
      backgroundColor: colors.pastel.roseBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    entryLeft: {
      flex: 1,
      gap: 2,
    },
    entryTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    entryName: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textPrimary,
      flexShrink: 1,
    },
    strikethroughText: {
      textDecorationLine: 'line-through',
      color: colors.textMuted,
    },
    brandChip: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
      maxWidth: 100,
    },
    brandChipText: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.textMuted,
    },
    entryServing: {
      fontSize: 11,
      color: colors.textMuted,
    },
    stateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginTop: 3,
    },
    stateText: {
      fontSize: 11,
      fontWeight: '600',
      flexShrink: 1,
    },
    entryRight: {
      alignItems: 'flex-end',
      gap: 2,
    },
    entryKcal: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    entryMacros: {
      fontSize: 10.5,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
  });
