import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, useTheme, subscribeTheme } from '../theme';
import {
  useI18n,
  translateCategory,
  translateEquipment,
  translateExerciseName,
  translateSubMuscle,
} from '../i18n';
import { Exercise, MuscleCategory, EquipmentType } from '../types/fitness';
import {
  getExerciseSubstitutes,
  ExerciseSubstitutionCandidate,
} from '../services/exerciseSubstitutionService';
import { MovementPattern, MOVEMENT_PATTERN_LABELS_TR } from '../services/movementPattern';

// Full-height sheet: the header stays fixed and the list is the only flex:1 child,
// so the final card can always be scrolled clear of the home indicator.
export {
  computeSwapSheetLayout,
  SWAP_LIST_BOTTOM_GAP,
  SWAP_HEADER_TOP_GAP,
} from '../utils/swapSheetLayout';
import { computeSwapSheetLayout } from '../utils/swapSheetLayout';

const MOVEMENT_PATTERN_LABELS_EN: Record<MovementPattern, string> = {
  HORIZONTAL_PUSH: 'Horizontal Push',
  VERTICAL_PUSH: 'Vertical Push',
  HORIZONTAL_PULL: 'Horizontal Pull',
  VERTICAL_PULL: 'Vertical Pull',
  PULLOVER: 'Pullover',
  REAR_DELT: 'Rear Delt',
  FLYE: 'Chest Fly',
  LATERAL_RAISE: 'Lateral Raise',
  SHRUG: 'Shrug',
  BICEP_CURL: 'Bicep Curl',
  TRICEP_EXTENSION: 'Tricep Extension',
  SQUAT: 'Squat',
  HINGE: 'Hip Hinge',
  LUNGE: 'Unilateral (Lunge)',
  LEG_EXTENSION: 'Leg Extension',
  LEG_CURL: 'Leg Curl',
  CALF: 'Calf',
  CORE: 'Core / Abs',
  CARRY: 'Carry / Push',
  UNKNOWN: 'Other',
};

interface ExerciseSwapModalProps {
  visible: boolean;
  sourceExercise: {
    id?: string;
    name: string;
    category: MuscleCategory;
    equipment?: EquipmentType | string;
    targetMuscle?: string;
    lastWeight?: number;
    lastReps?: number;
    lastRir?: number;
  } | null;
  allExercises: Exercise[];
  onSelectSwap: (newExercise: Exercise, recommendedWeight: number) => void;
  onClose: () => void;
}

export const ExerciseSwapModal: React.FC<ExerciseSwapModalProps> = ({
  visible,
  sourceExercise,
  allExercises,
  onSelectSwap,
  onClose,
}) => {
  useTheme();
  const { pick, language } = useI18n();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [showLessSuitable, setShowLessSuitable] = useState(false);

  useEffect(() => {
    setShowLessSuitable(false);
  }, [visible, sourceExercise?.id, sourceExercise?.name]);

  const candidates: ExerciseSubstitutionCandidate[] = useMemo(() => {
    if (!sourceExercise) return [];
    return getExerciseSubstitutes(sourceExercise, allExercises);
  }, [sourceExercise, allExercises, language]);

  const primaryCandidates = useMemo(
    () => candidates.filter(c => !c.isLessSuitable),
    [candidates]
  );

  const lessSuitableCandidates = useMemo(
    () => candidates.filter(c => c.isLessSuitable),
    [candidates]
  );

  const { sheetHeight, headerPaddingTop, listPaddingBottom } = computeSwapSheetLayout(
    windowHeight,
    insets
  );

  if (!sourceExercise) return null;

  const sourceDisplayName = translateExerciseName(sourceExercise.name, language);
  const sourceCategoryLabel = translateCategory(sourceExercise.category, language);

  const renderCandidateCard = (cand: ExerciseSubstitutionCandidate) => {
    const isHighMatch = cand.matchScore >= 75;
    const isMidMatch = cand.matchScore >= 50 && cand.matchScore < 75;
    const isPatternMismatch = cand.patternMatch === 'MISMATCH';
    const showRecommendedWeight =
      cand.patternMatch === 'EXACT' && cand.recommendedStartingWeight > 0;
    const primaryMuscleLabel = cand.primaryMuscles
      .filter(m => m !== 'unknown')
      .map(m => translateSubMuscle(m, language))
      .join(', ');
    const patternLabel =
      (language === 'tr' ? MOVEMENT_PATTERN_LABELS_TR : MOVEMENT_PATTERN_LABELS_EN)[
        cand.movementPattern
      ];

    return (
      <TouchableOpacity
        key={cand.exercise.id}
        testID={`swap-candidate-${cand.exercise.id}`}
        style={[styles.candidateCard, isPatternMismatch && styles.candidateCardMuted]}
        activeOpacity={0.8}
        onPress={() => {
          onSelectSwap(cand.exercise, showRecommendedWeight ? cand.recommendedStartingWeight : 0);
          onClose();
        }}
      >
        <View style={styles.cardTopRow}>
          <View style={styles.cardMainCol}>
            <Text style={styles.candName}>
              {translateExerciseName(cand.exercise.name, language)}
            </Text>
            <View style={styles.candBadgeRow}>
              <View style={styles.candEquipmentBadge}>
                <Text style={styles.candEquipmentText}>
                  {translateEquipment(cand.exercise.equipment, language)}
                </Text>
              </View>
              {primaryMuscleLabel.length > 0 && (
                <View style={styles.candMuscleBadge}>
                  <Text style={styles.candMuscleText} numberOfLines={1}>
                    {primaryMuscleLabel}
                  </Text>
                </View>
              )}
              {isPatternMismatch ? (
                <View style={styles.patternMismatchBadge}>
                  <Text style={styles.patternMismatchText}>
                    {pick('Farklı hareket modeli', 'Different movement pattern')}
                  </Text>
                </View>
              ) : (
                <View style={styles.patternBadge}>
                  <Text style={styles.patternBadgeText}>{patternLabel}</Text>
                </View>
              )}
              <View
                style={[
                  styles.profileBadge,
                  cand.resistanceProfile === 'LENGTHENED'
                    ? styles.profileLengthened
                    : cand.resistanceProfile === 'SHORTENED'
                    ? styles.profileShortened
                    : styles.profileUniform,
                ]}
              >
                <Text style={styles.profileBadgeText}>
                  {cand.resistanceProfile === 'LENGTHENED'
                    ? pick('Uzamış / Stretch', 'Lengthened / Stretch')
                    : cand.resistanceProfile === 'SHORTENED'
                    ? pick('Kısalmış / Peak', 'Shortened / Peak')
                    : pick('Üniform', 'Uniform')}
                </Text>
              </View>
              {cand.axialRating === 0 && (
                <View style={styles.zeroAxialBadge}>
                  <Text style={styles.zeroAxialText}>
                    {pick('Sıfır Omurga Yükü', 'Zero Spinal Load')}
                  </Text>
                </View>
              )}
            </View>
          </View>

          {/* Match Score Badge */}
          <View
            style={[
              styles.scoreBadge,
              isHighMatch
                ? styles.scoreBadgeHigh
                : isMidMatch
                ? styles.scoreBadgeMid
                : styles.scoreBadgeLow,
            ]}
          >
            <Text
              style={[
                styles.scoreText,
                isHighMatch
                  ? styles.scoreTextHigh
                  : isMidMatch
                  ? styles.scoreTextMid
                  : styles.scoreTextLow,
              ]}
            >
              {pick(`%${cand.matchScore}`, `${cand.matchScore}%`)}
            </Text>
            <Text style={styles.scoreSubLabel}>{pick('Uyum', 'Match')}</Text>
          </View>
        </View>

        {/* Match Reason */}
        <Text style={styles.reasonText}>{cand.matchReason}</Text>

        {/* Weight Carry-Over Recommendation (ONLY on exact movement-pattern match) */}
        {showRecommendedWeight && (
          <View style={styles.weightRecBox}>
            <Ionicons name="barbell-outline" size={14} color={COLORS.primary} />
            <Text style={styles.weightRecText}>
              {pick('Tavsiye Başlangıç Yükü:', 'Suggested Starting Load:')}{' '}
              <Text style={styles.weightRecBold}>{cand.recommendedStartingWeight} kg</Text>{' '}
              {pick('(e1RM aktarımı)', '(e1RM carry-over)')}
            </Text>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View
          testID="exercise-swap-sheet"
          style={[styles.sheetContainer, { height: sheetHeight }]}
        >
          {/* Fixed Header Section */}
          <View
            testID="exercise-swap-header"
            style={[styles.fixedTop, { paddingTop: headerPaddingTop }]}
          >
            <View style={styles.header}>
              <View style={styles.headerTextCol}>
                <View style={styles.headerTitleRow}>
                  <Ionicons name="swap-horizontal" size={20} color={COLORS.primary} />
                  <Text style={styles.headerTitle}>
                    {pick('Biyomekanik Egzersiz Değişimi', 'Biomechanical Exercise Swap')}
                  </Text>
                </View>
                <Text style={styles.headerSubtitle} numberOfLines={1}>
                  {pick(
                    `${sourceDisplayName} (${sourceCategoryLabel}) için uyumlu alternatifler`,
                    `Compatible alternatives for ${sourceDisplayName} (${sourceCategoryLabel})`
                  )}
                </Text>
              </View>
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={pick('Kapat', 'Close')}
              >
                <Ionicons name="close" size={22} color={COLORS.textPrimary} />
              </TouchableOpacity>
            </View>

            {/* Source Exercise Info Box */}
            <View style={styles.sourceBox}>
              <View style={styles.sourceRow}>
                <Text style={styles.sourceLabel}>
                  {pick('Mevcut Egzersiz:', 'Current Exercise:')}
                </Text>
                <Text style={styles.sourceValue} numberOfLines={1}>
                  {sourceDisplayName}
                </Text>
              </View>
              {sourceExercise.lastWeight && sourceExercise.lastWeight > 0 ? (
                <Text style={styles.sourceSubText}>
                  {pick(
                    `Son Performans: ${sourceExercise.lastWeight} kg × ${sourceExercise.lastReps || 10} tekrar`,
                    `Last Set: ${sourceExercise.lastWeight} kg × ${sourceExercise.lastReps || 10} reps`
                  )}
                </Text>
              ) : null}
            </View>
          </View>

          {/* Substitutes List */}
          <ScrollView
            testID="exercise-swap-list"
            style={styles.list}
            contentContainerStyle={[
              styles.listContent,
              { paddingBottom: listPaddingBottom },
            ]}
            showsVerticalScrollIndicator
            keyboardShouldPersistTaps="handled"
          >
            {primaryCandidates.length === 0 ? (
              <View style={styles.emptyContainer}>
                <Ionicons name="alert-circle-outline" size={32} color={COLORS.textMuted} />
                <Text style={styles.emptyText}>
                  {lessSuitableCandidates.length > 0
                    ? pick(
                        'Aynı hareket modelinde doğrudan alternatif bulunamadı.',
                        'No direct substitute found in the same movement pattern.'
                      )
                    : pick(
                        'Bu egzersiz için uygun alternatif bulunamadı.',
                        'No suitable substitute found for this exercise.'
                      )}
                </Text>
              </View>
            ) : (
              primaryCandidates.map(renderCandidateCard)
            )}

            {/* Collapsed "Daha az uygun" section for different movement patterns */}
            {lessSuitableCandidates.length > 0 && (
              <View style={styles.lessSuitableSection}>
                <TouchableOpacity
                  testID="less-suitable-toggle"
                  style={styles.lessSuitableHeader}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: showLessSuitable }}
                  onPress={() => setShowLessSuitable(prev => !prev)}
                >
                  <View style={styles.lessSuitableTitleGroup}>
                    <Text style={styles.lessSuitableTitle}>
                      {pick(
                        `Daha az uygun (${lessSuitableCandidates.length})`,
                        `Less suitable (${lessSuitableCandidates.length})`
                      )}
                    </Text>
                    <Text style={styles.lessSuitableSubtitle}>
                      {pick('Farklı hareket modeli', 'Different movement pattern')}
                    </Text>
                  </View>
                  <Ionicons
                    name={showLessSuitable ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color={COLORS.textSecondary}
                  />
                </TouchableOpacity>

                {showLessSuitable && (
                  <View style={styles.lessSuitableList}>
                    {lessSuitableCandidates.map(renderCandidateCard)}
                  </View>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const createStyles = () =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      width: '100%',
      height: '100%',
      backgroundColor: 'rgba(0, 0, 0, 0.6)',
      justifyContent: 'flex-end',
    },
    sheetContainer: {
      backgroundColor: COLORS.surface,
      borderTopLeftRadius: 14,
      borderTopRightRadius: 14,
      width: '100%',
      height: '100%',
      flexDirection: 'column',
      overflow: 'hidden',
      borderTopWidth: 1,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderColor: COLORS.border,
    },
    fixedTop: {
      flexShrink: 0,
      paddingTop: 14,
      backgroundColor: COLORS.surface,
      borderBottomWidth: 1,
      borderBottomColor: COLORS.border,
      paddingBottom: 12,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingTop: 2,
      paddingBottom: 12,
      borderBottomWidth: 1,
      borderBottomColor: COLORS.border,
    },
    headerTextCol: {
      flex: 1,
      paddingRight: 8,
    },
    headerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    headerTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: COLORS.textPrimary,
    },
    headerSubtitle: {
      fontSize: 12,
      color: COLORS.textSecondary,
      marginTop: 2,
    },
    closeBtn: {
      padding: 6,
      borderRadius: 8,
      backgroundColor: COLORS.surfaceSubtle,
    },
    sourceBox: {
      marginHorizontal: 16,
      marginTop: 10,
      padding: 12,
      backgroundColor: COLORS.surfaceSubtle,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: COLORS.border,
    },
    sourceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sourceLabel: {
      fontSize: 12,
      color: COLORS.textMuted,
      fontWeight: '600',
    },
    sourceValue: {
      flex: 1,
      fontSize: 13,
      color: COLORS.textPrimary,
      fontWeight: '700',
    },
    sourceSubText: {
      fontSize: 11,
      color: COLORS.textSecondary,
      marginTop: 4,
    },
    list: {
      flex: 1,
      minHeight: 0,
      width: '100%',
    },
    listContent: {
      paddingHorizontal: 16,
      paddingTop: 12,
      gap: 12,
    },
    candidateCard: {
      backgroundColor: COLORS.surfaceSubtle,
      borderRadius: 8,
      padding: 14,
      borderWidth: 1,
      borderColor: COLORS.border,
    },
    candidateCardMuted: {
      opacity: 0.85,
    },
    cardTopRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
    },
    cardMainCol: {
      flex: 1,
      marginRight: 8,
    },
    candName: {
      fontSize: 15,
      fontWeight: '700',
      color: COLORS.textPrimary,
      marginBottom: 6,
    },
    candBadgeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      alignItems: 'center',
    },
    candEquipmentBadge: {
      backgroundColor: COLORS.surface,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: COLORS.border,
    },
    candEquipmentText: {
      fontSize: 11,
      color: COLORS.textSecondary,
      fontWeight: '600',
    },
    candMuscleBadge: {
      backgroundColor: COLORS.surface,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: COLORS.border,
      maxWidth: 180,
    },
    candMuscleText: {
      fontSize: 10,
      color: COLORS.textPrimary,
      fontWeight: '600',
    },
    patternBadge: {
      backgroundColor: COLORS.surface,
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: COLORS.borderDark,
    },
    patternBadgeText: {
      fontSize: 10,
      fontWeight: '600',
      color: COLORS.textSecondary,
    },
    patternMismatchBadge: {
      backgroundColor: COLORS.pastel.amberBg,
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
    },
    patternMismatchText: {
      fontSize: 10,
      fontWeight: '700',
      color: COLORS.pastel.amber,
    },
    profileBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
    },
    profileLengthened: {
      backgroundColor: 'rgba(59, 130, 246, 0.15)',
    },
    profileShortened: {
      backgroundColor: 'rgba(245, 158, 11, 0.15)',
    },
    profileUniform: {
      backgroundColor: 'rgba(16, 185, 129, 0.15)',
    },
    profileBadgeText: {
      fontSize: 10,
      fontWeight: '700',
      color: COLORS.textPrimary,
    },
    zeroAxialBadge: {
      backgroundColor: 'rgba(16, 185, 129, 0.12)',
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
    },
    zeroAxialText: {
      fontSize: 10,
      fontWeight: '600',
      color: COLORS.pastel.green,
    },
    scoreBadge: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 10,
      minWidth: 52,
    },
    scoreBadgeHigh: {
      backgroundColor: COLORS.pastel.greenBg,
    },
    scoreBadgeMid: {
      backgroundColor: COLORS.pastel.blueBg,
    },
    scoreBadgeLow: {
      backgroundColor: COLORS.pastel.amberBg,
    },
    scoreText: {
      fontSize: 14,
      fontWeight: '800',
    },
    scoreTextHigh: {
      color: COLORS.pastel.green,
    },
    scoreTextMid: {
      color: COLORS.pastel.blue,
    },
    scoreTextLow: {
      color: COLORS.pastel.amber,
    },
    scoreSubLabel: {
      fontSize: 9,
      color: COLORS.textMuted,
      fontWeight: '600',
    },
    reasonText: {
      fontSize: 12,
      color: COLORS.textSecondary,
      marginTop: 8,
      lineHeight: 16,
    },
    weightRecBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 10,
      paddingTop: 8,
      borderTopWidth: 1,
      borderTopColor: COLORS.border,
    },
    weightRecText: {
      fontSize: 11,
      color: COLORS.textSecondary,
      flex: 1,
    },
    weightRecBold: {
      fontWeight: '700',
      color: COLORS.textPrimary,
    },
    lessSuitableSection: {
      marginTop: 4,
      gap: 10,
    },
    lessSuitableHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 8,
      backgroundColor: COLORS.surfaceElevated,
      borderWidth: 1,
      borderColor: COLORS.border,
    },
    lessSuitableTitleGroup: {
      flex: 1,
      paddingRight: 8,
    },
    lessSuitableTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: COLORS.textSecondary,
    },
    lessSuitableSubtitle: {
      fontSize: 11,
      color: COLORS.textMuted,
      marginTop: 2,
    },
    lessSuitableList: {
      gap: 12,
    },
    emptyContainer: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 28,
      gap: 8,
    },
    emptyText: {
      fontSize: 13,
      color: COLORS.textMuted,
      textAlign: 'center',
    },
  });

let styles = createStyles();
subscribeTheme(() => {
  styles = createStyles();
});
