import React, { useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, useTheme, subscribeTheme } from '../theme';
import { useI18n, translateCategory, translateSubMuscle } from '../i18n';
import { MuscleCategory, SubMuscle } from '../types/fitness';
import {
  MuscleRecoveryStatus,
  SubMuscleRecoveryStatus,
  RP_WEEKLY_SET_TARGET,
  deriveSubMuscleWeeklyTargets,
  summarizeCategoryFromSubMuscles,
} from '../services/muscleRecoveryService';
import { MUSCLE_GROUP_SUB_MUSCLES } from '../services/muscleTaxonomy';

export { RP_WEEKLY_SET_TARGET };

export interface WeeklyMuscleVolume {
  sets: number;
  volume: number;
}

export interface MuscleRecoveryHeatmapProps {
  recoveryMap: Record<SubMuscle, SubMuscleRecoveryStatus>;
  weeklySubMuscleSets?: Partial<Record<SubMuscle, number>>;
  weeklyMuscleSets?: Record<string, WeeklyMuscleVolume>;
  subMuscleTargets?: Record<SubMuscle, number>;
}

type PickFn = <T>(trValue: T, enValue: T) => T;

const getStatusText = (status: MuscleRecoveryStatus['status'], pick: PickFn) => {
  switch (status) {
    case 'RECOVERED':
      return pick('Hazır', 'Ready');
    case 'RECOVERING':
      return pick('Toparlanıyor', 'Recovering');
    case 'FATIGUED':
      return pick('Dinlenmeli', 'Fatigued');
  }
};

const getPastelStatusColors = (status: MuscleRecoveryStatus['status']) => {
  switch (status) {
    case 'RECOVERED':
      return { fg: COLORS.pastel.green, bg: COLORS.pastel.greenBg };
    case 'RECOVERING':
      return { fg: COLORS.pastel.amber, bg: COLORS.pastel.amberBg };
    case 'FATIGUED':
      return { fg: COLORS.pastel.rose, bg: COLORS.pastel.roseBg };
  }
};

const formatTrainedContext = (hours: number, pick: PickFn) => {
  if (hours >= 168) return pick('7+ gün önce', '7+d ago');
  if (hours >= 48) return pick(`${Math.round(hours / 24)} gün önce`, `${Math.round(hours / 24)}d ago`);
  return pick(`${Math.round(hours)} sa. önce`, `${Math.round(hours)}h ago`);
};

const formatSetCount = (sets: number): string => {
  const rounded = Math.round(sets * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
};

const formatVolumeShortLocalized = (kg: number, locale: string): string => {
  if (kg >= 1000) return `${(kg / 1000).toFixed(1)} t`;
  return `${Math.round(kg).toLocaleString(locale)} kg`;
};

const formatTargetHint = (cat: MuscleCategory, sets: number, target: number, pick: PickFn) => {
  if (cat === 'Kardiyo') {
    return sets > 0
      ? pick(
          `Bu hafta ${formatSetCount(sets)} seans`,
          `${formatSetCount(sets)} ${sets === 1 ? 'session' : 'sessions'} this week`
        )
      : pick('Opsiyonel kondisyon', 'Optional conditioning');
  }
  const remaining = Math.round((target - sets) * 10) / 10;
  if (remaining > 0) {
    return pick(`RP Hedef: +${formatSetCount(remaining)} set`, `RP Target: +${formatSetCount(remaining)} sets`);
  }
  if (sets <= target + 6) return pick('RP Hedef aralıkta', 'On RP target');
  return pick('Yüksek haftalık hacim', 'High weekly volume');
};

interface SubMuscleRowData {
  subMuscle: SubMuscle;
  label: string;
  setsThisWeek: number;
  weeklyTarget: number;
  recovery: SubMuscleRecoveryStatus;
}

interface MuscleRowCardProps {
  cat: MuscleCategory;
  item: MuscleRecoveryStatus;
  subRows: SubMuscleRowData[];
  weeklySets: number;
  weeklyVolume: number;
  isSelected: boolean;
  onToggle: (cat: MuscleCategory) => void;
}

const MuscleRowCard = React.memo(function MuscleRowCard({
  cat,
  item,
  subRows,
  weeklySets,
  weeklyVolume,
  isSelected,
  onToggle,
}: MuscleRowCardProps) {
  useTheme();
  const { pick, locale, language } = useI18n();
  const tone = getPastelStatusColors(item.status);
  const target = RP_WEEKLY_SET_TARGET[cat] ?? 12;

  return (
    <TouchableOpacity
      style={[styles.muscleRow, isSelected && styles.muscleRowSelected]}
      activeOpacity={0.78}
      onPress={() => onToggle(cat)}
      accessibilityRole="button"
      accessibilityState={{ expanded: isSelected, selected: isSelected }}
    >
      <View style={styles.rowTop}>
        <View style={styles.rowTitleGroup}>
          <View style={[styles.statusDot, { backgroundColor: tone.fg }]} />
          <Text style={styles.muscleName} numberOfLines={1}>
            {translateCategory(cat, language)}
          </Text>
          <Text style={styles.lastTrainedText} numberOfLines={1}>
            · {formatTrainedContext(item.hoursSinceTrained, pick)}
          </Text>
        </View>

        <View style={styles.rowBadges}>
          <View style={[styles.setPill, { backgroundColor: tone.bg }]}>
            <Text style={[styles.setPillText, { color: tone.fg }]}>
              {cat === 'Kardiyo'
                ? pick(
                    `${formatSetCount(weeklySets)} seans`,
                    `${formatSetCount(weeklySets)} ${weeklySets === 1 ? 'session' : 'sessions'}`
                  )
                : `${formatSetCount(weeklySets)} / ${target} ${pick('set', 'sets')}`}
            </Text>
          </View>
          <Ionicons
            name={isSelected ? 'chevron-up' : 'chevron-down'}
            size={14}
            color={COLORS.textMuted}
          />
        </View>
      </View>

      {/* Coarse Recovery Progress Track (worst sub-muscle in group) */}
      <View style={styles.barTrack}>
        <View
          style={[
            styles.barFill,
            {
              width: `${Math.max(4, item.recoveryPercentage)}%`,
              backgroundColor: tone.fg,
            },
          ]}
        />
      </View>

      <View style={styles.rowBottom}>
        <Text style={styles.rowMetaText} numberOfLines={1}>
          {pick('Toparlanma:', 'Recovery:')}{' '}
          <Text style={[styles.rowMetaStrong, { color: tone.fg }]}>
            {pick(`%${item.recoveryPercentage}`, `${item.recoveryPercentage}%`)}
          </Text>{' '}
          ({getStatusText(item.status, pick)})
        </Text>
        <Text style={styles.rowMetaMono} numberOfLines={1}>
          {weeklyVolume > 0
            ? `${formatTargetHint(cat, weeklySets, target, pick)} · ${formatVolumeShortLocalized(weeklyVolume, locale)}`
            : formatTargetHint(cat, weeklySets, target, pick)}
        </Text>
      </View>

      {/* Expanded Sub-Muscle Breakdown */}
      {isSelected && subRows.length > 0 && (
        <View style={styles.subMuscleList}>
          {subRows.map(row => {
            const subTone = getPastelStatusColors(row.recovery.status);
            const unitLabel = cat === 'Kardiyo' ? pick('seans', 'sess') : pick('set', 'sets');
            return (
              <View key={row.subMuscle} style={styles.subMuscleRow}>
                <View style={styles.subRowTop}>
                  <View style={styles.subLabelGroup}>
                    <View style={[styles.subStatusDot, { backgroundColor: subTone.fg }]} />
                    <Text style={styles.subMuscleName} numberOfLines={1}>
                      {row.label}
                    </Text>
                  </View>

                  <View style={styles.subMetaRight}>
                    <Text style={styles.subSetsText} numberOfLines={1}>
                      {formatSetCount(row.setsThisWeek)} / {row.weeklyTarget} {unitLabel}
                    </Text>
                    <View style={[styles.subStateBadge, { backgroundColor: subTone.bg }]}>
                      <Text style={[styles.subStateText, { color: subTone.fg }]} numberOfLines={1}>
                        {pick(`%${row.recovery.recoveryPercentage}`, `${row.recovery.recoveryPercentage}%`)}{' '}
                        {getStatusText(row.recovery.status, pick)}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={styles.subBarTrack}>
                  <View
                    style={[
                      styles.subBarFill,
                      {
                        width: `${Math.max(4, row.recovery.recoveryPercentage)}%`,
                        backgroundColor: subTone.fg,
                      },
                    ]}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}
    </TouchableOpacity>
  );
});

export const MuscleRecoveryHeatmap: React.FC<MuscleRecoveryHeatmapProps> = ({
  recoveryMap,
  weeklySubMuscleSets,
  weeklyMuscleSets = {},
  subMuscleTargets,
}) => {
  useTheme();
  const { pick, language } = useI18n();
  const [selectedMuscle, setSelectedMuscle] = useState<MuscleCategory | null>(null);

  const coarseRecoveryMap = useMemo(
    () => summarizeCategoryFromSubMuscles(recoveryMap),
    [recoveryMap]
  );

  const resolvedSubTargets = useMemo(
    () => subMuscleTargets ?? deriveSubMuscleWeeklyTargets(),
    [subMuscleTargets]
  );

  const categories = useMemo(
    () => Object.keys(coarseRecoveryMap) as MuscleCategory[],
    [coarseRecoveryMap]
  );

  const handleToggleMuscle = useCallback((cat: MuscleCategory) => {
    setSelectedMuscle(prev => (prev === cat ? null : cat));
  }, []);

  const weeklySetsByCategory = useMemo(() => {
    const map = {} as Record<MuscleCategory, number>;
    for (const cat of categories) {
      if (weeklySubMuscleSets) {
        const sum = MUSCLE_GROUP_SUB_MUSCLES[cat].reduce(
          (acc, sub) => acc + (weeklySubMuscleSets[sub] ?? 0),
          0
        );
        map[cat] = Math.round(sum * 10) / 10;
      } else {
        map[cat] = weeklyMuscleSets[cat]?.sets || 0;
      }
    }
    return map;
  }, [categories, weeklySubMuscleSets, weeklyMuscleSets]);

  const subRowsByCategory = useMemo(() => {
    const map = {} as Record<MuscleCategory, SubMuscleRowData[]>;
    for (const cat of categories) {
      map[cat] = MUSCLE_GROUP_SUB_MUSCLES[cat].map(sub => {
        const rec = recoveryMap[sub];
        const setsThisWeek = weeklySubMuscleSets
          ? weeklySubMuscleSets[sub] ?? 0
          : rec?.hardSetsInWindow ?? 0;
        return {
          subMuscle: sub,
          label:
            cat === 'Kardiyo' && sub === 'unknown'
              ? translateCategory('Kardiyo', language)
              : translateSubMuscle(sub, language),
          setsThisWeek,
          weeklyTarget: resolvedSubTargets[sub] ?? 1,
          recovery: rec,
        };
      });
    }
    return map;
  }, [categories, recoveryMap, weeklySubMuscleSets, resolvedSubTargets, language]);

  const readyMuscles = useMemo(
    () => categories.filter(cat => coarseRecoveryMap[cat]?.status === 'RECOVERED'),
    [coarseRecoveryMap, categories]
  );

  const recoveringMuscles = useMemo(
    () => categories.filter(cat => coarseRecoveryMap[cat]?.status === 'RECOVERING'),
    [coarseRecoveryMap, categories]
  );

  const fatiguedMuscles = useMemo(
    () => categories.filter(cat => coarseRecoveryMap[cat]?.status === 'FATIGUED'),
    [coarseRecoveryMap, categories]
  );

  // Recommend muscles that are RECOVERED and have the highest weekly RP set gap
  const recommendedTargets = useMemo(() => {
    return readyMuscles
      .filter(cat => cat !== 'Kardiyo')
      .map(cat => {
        const rec = coarseRecoveryMap[cat];
        const done = weeklySetsByCategory[cat] || 0;
        const target = RP_WEEKLY_SET_TARGET[cat] ?? 12;
        const gap = Math.max(0, target - done);
        return { rec, done, target, gap };
      })
      .sort((a, b) => {
        if (b.gap !== a.gap) return b.gap - a.gap;
        return b.rec.hoursSinceTrained - a.rec.hoursSinceTrained;
      })
      .slice(0, 3);
  }, [readyMuscles, coarseRecoveryMap, weeklySetsByCategory]);

  // Unified list ordered by readiness: Ready (highest weekly gap first) -> Recovering -> Fatigued
  const orderedMuscles = useMemo(() => {
    const sortByGap = (list: MuscleCategory[]) =>
      [...list].sort((a, b) => {
        if (a === 'Kardiyo') return 1;
        if (b === 'Kardiyo') return -1;
        const gapA = (RP_WEEKLY_SET_TARGET[a] ?? 12) - (weeklySetsByCategory[a] || 0);
        const gapB = (RP_WEEKLY_SET_TARGET[b] ?? 12) - (weeklySetsByCategory[b] || 0);
        return gapB - gapA;
      });

    return [
      ...sortByGap(readyMuscles),
      ...sortByGap(recoveringMuscles),
      ...sortByGap(fatiguedMuscles),
    ];
  }, [readyMuscles, recoveringMuscles, fatiguedMuscles, weeklySetsByCategory]);

  return (
    <View style={styles.container}>
      {/* Compact Pastel Readiness Summary Strip */}
      <View style={styles.summaryBar}>
        <View style={[styles.summaryPill, { backgroundColor: COLORS.pastel.greenBg }]}>
          <View style={[styles.statusDot, { backgroundColor: COLORS.pastel.green }]} />
          <Text style={[styles.summaryPillText, { color: COLORS.pastel.green }]}>
            {readyMuscles.length} {pick('Hazır', 'Ready')}
          </Text>
        </View>
        <View style={[styles.summaryPill, { backgroundColor: COLORS.pastel.amberBg }]}>
          <View style={[styles.statusDot, { backgroundColor: COLORS.pastel.amber }]} />
          <Text style={[styles.summaryPillText, { color: COLORS.pastel.amber }]}>
            {recoveringMuscles.length} {pick('Toparlanıyor', 'Recovering')}
          </Text>
        </View>
        <View style={[styles.summaryPill, { backgroundColor: COLORS.pastel.roseBg }]}>
          <View style={[styles.statusDot, { backgroundColor: COLORS.pastel.rose }]} />
          <Text style={[styles.summaryPillText, { color: COLORS.pastel.rose }]}>
            {fatiguedMuscles.length} {pick('Dinlenmeli', 'Fatigued')}
          </Text>
        </View>
      </View>

      {/* Recommended Focus Card */}
      <View style={styles.focusCard}>
        <View style={styles.focusHeader}>
          <Text style={styles.kicker}>{pick('BUGÜN ÖNERİLEN ODAK', "TODAY'S SUGGESTED FOCUS")}</Text>
          <View style={[styles.focusTag, { backgroundColor: COLORS.pastel.greenBg }]}>
            <Text style={[styles.focusTagText, { color: COLORS.pastel.green }]}>
              {pick('Hazır & Hedef Eksik', 'Ready & Below Target')}
            </Text>
          </View>
        </View>

        {recommendedTargets.length > 0 ? (
          <View style={styles.focusChipsRow}>
            {recommendedTargets.map(({ rec, done, target }) => (
              <TouchableOpacity
                key={rec.muscleId}
                style={styles.focusChip}
                activeOpacity={0.78}
                onPress={() => handleToggleMuscle(rec.muscleId)}
              >
                <Text style={styles.focusChipName}>
                  {translateCategory(rec.muscleId, language)}
                </Text>
                <Text style={[styles.focusChipMeta, { color: COLORS.pastel.green }]}>
                  {pick(`%${rec.recoveryPercentage}`, `${rec.recoveryPercentage}%`)} ·{' '}
                  {formatSetCount(done)}/{target} {pick('set', 'sets')}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : (
          <Text style={styles.focusEmptyText}>
            {pick(
              'Tüm kas grupları toparlanma sürecinde. Hafif kardiyo veya mobilite önerilir.',
              'All muscle groups are recovering. Light cardio or mobility is recommended.'
            )}
          </Text>
        )}
      </View>

      {/* Unified Muscle Recovery + Weekly RP Set List */}
      <View style={styles.listHeader}>
        <Text style={styles.kicker}>
          {pick('TOPARLANMA & HAFTALIK RP SET HEDEFİ', 'RECOVERY & WEEKLY RP SET TARGET')}
        </Text>
        <Text style={styles.listHint}>{pick('Alt kaslar için dokun', 'Tap for sub-muscles')}</Text>
      </View>

      <View style={styles.list}>
        {orderedMuscles.map(cat => (
          <MuscleRowCard
            key={cat}
            cat={cat}
            item={coarseRecoveryMap[cat]}
            subRows={subRowsByCategory[cat]}
            weeklySets={weeklySetsByCategory[cat] || 0}
            weeklyVolume={weeklyMuscleSets[cat]?.volume || 0}
            isSelected={selectedMuscle === cat}
            onToggle={handleToggleMuscle}
          />
        ))}
      </View>
    </View>
  );
};

const createStyles = () =>
  StyleSheet.create({
    container: {
      gap: 12,
    },
    summaryBar: {
      flexDirection: 'row',
      gap: 8,
    },
    summaryPill: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 8,
      paddingHorizontal: 8,
      borderRadius: 8,
    },
    summaryPillText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    statusDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      flexShrink: 0,
    },
    focusCard: {
      backgroundColor: COLORS.surface,
      borderRadius: 10,
      padding: 14,
      borderWidth: 1,
      borderColor: COLORS.border,
      gap: 10,
    },
    focusHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    kicker: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.7,
      color: COLORS.textMuted,
    },
    focusTag: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 5,
    },
    focusTagText: {
      fontSize: 10,
      fontWeight: '700',
    },
    focusChipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    focusChip: {
      backgroundColor: COLORS.surfaceSubtle,
      borderWidth: 1,
      borderColor: COLORS.border,
      borderRadius: 7,
      paddingHorizontal: 11,
      paddingVertical: 8,
      gap: 2,
    },
    focusChipName: {
      fontSize: 13,
      fontWeight: '700',
      color: COLORS.textPrimary,
    },
    focusChipMeta: {
      fontSize: 11,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    focusEmptyText: {
      fontSize: 12,
      color: COLORS.textSecondary,
      lineHeight: 17,
    },
    listHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 2,
      marginTop: 2,
    },
    listHint: {
      fontSize: 10,
      color: COLORS.textMuted,
    },
    list: {
      gap: 8,
    },
    muscleRow: {
      backgroundColor: COLORS.surface,
      borderRadius: 9,
      padding: 12,
      borderWidth: 1,
      borderColor: COLORS.border,
      gap: 8,
    },
    muscleRowSelected: {
      borderColor: COLORS.borderDark,
    },
    rowTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    rowTitleGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      flex: 1,
      minWidth: 0,
    },
    muscleName: {
      fontSize: 14,
      fontWeight: '700',
      color: COLORS.textPrimary,
    },
    lastTrainedText: {
      fontSize: 11,
      color: COLORS.textMuted,
      flexShrink: 1,
    },
    rowBadges: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexShrink: 0,
    },
    setPill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 5,
    },
    setPillText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    barTrack: {
      height: 5,
      backgroundColor: COLORS.surfaceSubtle,
      borderRadius: 99,
      overflow: 'hidden',
    },
    barFill: {
      height: '100%',
      borderRadius: 99,
    },
    rowBottom: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    rowMetaText: {
      fontSize: 11,
      color: COLORS.textMuted,
      flexShrink: 1,
    },
    rowMetaStrong: {
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    rowMetaMono: {
      fontSize: 11,
      color: COLORS.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      flexShrink: 1,
      textAlign: 'right',
    },
    subMuscleList: {
      marginTop: 4,
      paddingTop: 10,
      borderTopWidth: 1,
      borderTopColor: COLORS.border,
      gap: 8,
    },
    subMuscleRow: {
      backgroundColor: COLORS.surfaceSubtle,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
    },
    subRowTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
    },
    subLabelGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flex: 1,
      minWidth: 0,
    },
    subStatusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      flexShrink: 0,
    },
    subMuscleName: {
      fontSize: 12,
      fontWeight: '700',
      color: COLORS.textPrimary,
      flexShrink: 1,
    },
    subMetaRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexShrink: 0,
    },
    subSetsText: {
      fontSize: 11,
      fontWeight: '700',
      color: COLORS.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    subStateBadge: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 4,
    },
    subStateText: {
      fontSize: 10,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    subBarTrack: {
      height: 4,
      backgroundColor: COLORS.surface,
      borderRadius: 99,
      overflow: 'hidden',
    },
    subBarFill: {
      height: '100%',
      borderRadius: 99,
    },
  });

let styles = createStyles();
subscribeTheme(() => {
  styles = createStyles();
});
