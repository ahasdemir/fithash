import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeColors, useTheme } from '../theme';
import { AppLanguage, useI18n } from '../i18n';
import { Routine, WorkoutSession } from '../types/fitness';
import { getLocalDateString } from '../services/storage';
import {
  hasFatSecretCredentials,
  subscribeFatSecretCredentials,
} from '../services/fatsecret/credentials';
import { getTodayDateString } from '../services/fatsecret/date';
import { nutritionStore } from '../services/fatsecret/store';
import { readRecentFrequentFoodsFromCache } from '../services/fatsecret/recentFoods';
import {
  COMPOSER_MIN_TOUCH_TARGET,
  clearNutritionComposerAutoFocus,
  requestNutritionComposerAutoFocus,
} from '../services/fatsecret/nutritionViewState';
import { DiaryDay, RecentFrequentFood } from '../services/fatsecret/types';
import {
  loadUseProxyMode,
  resolveNutritionConnection,
  subscribeNutritionConnection,
} from '../services/settings/nutritionConnection';
import {
  NextWorkoutPlan,
  buildWeekPulse,
  countWorkoutsThisWeek,
  daysBetween,
  selectNextPlannedWorkout,
  summarizeRoutine,
} from '../utils/nextWorkout';

export interface HomeTabProps {
  workouts: WorkoutSession[];
  routines: Routine[];
  workoutDays: number[];
  activeSession: WorkoutSession | null;
  streakDays: number;
  /** Configured daily calorie goal (kcal), or `null` when not yet set. */
  kcalTarget: number | null;
  /** Configured daily protein goal (g), or `null` when not yet set. */
  proteinTargetG: number | null;
  onOpenDiary: () => void;
  /** Opens the nutrition composer ("+ Ekle"). */
  onOpenComposer: () => void;
  onOpenHistory: () => void;
  onOpenRoutines: () => void;
  onOpenActiveSession: () => void;
  onStartRoutine: (routine: Routine) => void;
  onStartFreestyle: () => void;
  onOpenStreak: () => void;
  onOpenNutritionSettings: () => void;
}

/** Thousands separator without relying on Hermes `Intl` locale data. */
const formatNumber = (value: number, lang: AppLanguage): string =>
  Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'tr' ? '.' : ',');

function formatClock(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatDuration(seconds: number, pick: <T>(trValue: T, enValue: T) => T): string {
  const mins = Math.max(0, Math.round(seconds / 60));
  if (mins < 60) return `${mins} ${pick('dk', 'min')}`;
  const h = Math.floor(mins / 60);
  return `${h} ${pick('sa', 'h')} ${mins % 60} ${pick('dk', 'min')}`;
}

function formatVolume(kg: number): string {
  if (kg >= 1000) return `${(kg / 1000).toFixed(1)} t`;
  return `${Math.round(kg)} kg`;
}

/** Thin, rounded target bar. Values are clamped so an overshoot pins to 100%. */
const TargetBar: React.FC<{
  ratio: number;
  color: string;
  trackColor: string;
  height?: number;
}> = ({ ratio, color, trackColor, height = 5 }) => {
  const pct = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return (
    <View style={[barStyles.track, { backgroundColor: trackColor, height }]}>
      <View
        style={[
          barStyles.fill,
          { backgroundColor: color, width: `${pct * 100}%`, height },
        ]}
      />
    </View>
  );
};

const barStyles = StyleSheet.create({
  track: {
    width: '100%',
    borderRadius: 3,
    overflow: 'hidden',
  },
  fill: {
    borderRadius: 3,
  },
});

export const HomeTab: React.FC<HomeTabProps> = ({
  workouts,
  routines,
  workoutDays,
  activeSession,
  streakDays,
  kcalTarget,
  proteinTargetG,
  onOpenDiary,
  onOpenComposer,
  onOpenHistory,
  onOpenRoutines,
  onOpenActiveSession,
  onStartRoutine,
  onStartFreestyle,
  onOpenStreak,
  onOpenNutritionSettings,
}) => {
  const { colors } = useTheme();
  const { pick, language } = useI18n();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const handleOpenDiary = useCallback(() => {
    clearNutritionComposerAutoFocus();
    onOpenDiary();
  }, [onOpenDiary]);

  const handleOpenComposer = useCallback(() => {
    requestNutritionComposerAutoFocus();
    onOpenComposer();
  }, [onOpenComposer]);

  const [todayDate, setTodayDate] = useState<string>(() => getLocalDateString());
  const [diary, setDiary] = useState<DiaryDay | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [isLoadingDiary, setIsLoadingDiary] = useState(true);
  const [recentFoods, setRecentFoods] = useState<RecentFrequentFood[]>([]);
  const [loggedDates, setLoggedDates] = useState<ReadonlySet<string>>(new Set());
  const [refreshKey, setRefreshKey] = useState(0);

  // Midnight rollover + returning to the app should refresh the cockpit numbers.
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      setTodayDate(getLocalDateString());
      setRefreshKey(k => k + 1);
    });
    return () => sub.remove();
  }, []);

  // Refresh when FatSecret credentials or proxy settings change in SettingsModal.
  useEffect(() => {
    const unsubCreds = subscribeFatSecretCredentials(() => {
      setRefreshKey(k => k + 1);
    });
    const unsubConn = subscribeNutritionConnection(() => {
      setRefreshKey(k => k + 1);
    });
    return () => {
      unsubCreds();
      unsubConn();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setIsLoadingDiary(true);

    (async () => {
      // 1) Instant, zero-network cached read so the card is never empty.
      try {
        const cached = await nutritionStore.peekCachedDay(todayDate);
        if (alive && cached) {
          setDiary(cached.day);
          if (cached.lastSyncedAt > 0) setLastSyncedAt(cached.lastSyncedAt);
          setIsLoadingDiary(false);
        }
      } catch {
        // Cache read failure must never block the Home screen.
      }

      // 2) Is a FatSecret connection actually available?
      let isConfigured = false;
      try {
        const [hasCreds, useProxy, resolvedProxy] = await Promise.all([
          hasFatSecretCredentials(),
          loadUseProxyMode(),
          resolveNutritionConnection(),
        ]);
        isConfigured = (useProxy && !!resolvedProxy) || hasCreds;
      } catch {
        isConfigured = false;
      }
      if (!alive) return;
      setConfigured(isConfigured);

      if (!isConfigured) {
        setIsLoadingDiary(false);
        return;
      }

      // 3) Refresh today's authoritative diary (write-through store).
      try {
        const result = await nutritionStore.getDay(todayDate);
        if (!alive) return;
        setDiary(result.day);
        setIsStale(result.stale);
        if (result.lastSyncedAt > 0) setLastSyncedAt(result.lastSyncedAt);
      } catch {
        if (alive) setIsStale(true);
      } finally {
        if (alive) setIsLoadingDiary(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [todayDate, refreshKey]);

  // Cache-only extras (no network): recent chips + weekly nutrition dots.
  // Runs even when FatSecret is not connected so cached days still render.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [recents, weekWindow] = await Promise.all([
          readRecentFrequentFoodsFromCache(nutritionStore, todayDate, {
            days: 14,
            limit: 3,
            todayDate: getTodayDateString(),
          }),
          nutritionStore.readCachedWindow(todayDate, { days: 7 }),
        ]);
        if (!alive) return;
        setRecentFoods(recents.slice(0, 3));
        if (weekWindow) {
          const logged = new Set<string>();
          Object.entries(weekWindow.dayStatusByDate).forEach(([date, status]) => {
            if (status === 'verified_logged') logged.add(date);
          });
          setLoggedDates(logged);
        }
      } catch {
        // Recent chips / pulse dots are progressive enhancement only.
      }
    })();
    return () => {
      alive = false;
    };
  }, [todayDate, refreshKey]);

  const nextPlan: NextWorkoutPlan = useMemo(
    () => selectNextPlannedWorkout(routines, workouts, todayDate, workoutDays),
    [routines, workouts, todayDate, workoutDays]
  );

  const weekCells = useMemo(
    () => buildWeekPulse(todayDate, workouts, loggedDates),
    [todayDate, workouts, loggedDates, language]
  );

  const weekCount = useMemo(
    () => countWorkoutsThisWeek(workouts, todayDate),
    [workouts, todayDate]
  );

  const weekTarget = Math.max(1, workoutDays.length);

  const isColdUnconfigured = configured === false && !diary;

  const nutrition = useMemo(() => {
    const unverified = !!diary && diary.verificationStatus === 'unverified';
    const totals = diary && !unverified ? diary.totals : null;
    const calories = totals ? totals.calories : isColdUnconfigured ? 0 : null;
    const protein = totals ? totals.protein : isColdUnconfigured ? 0 : null;
    const carbs = totals ? totals.carbs : isColdUnconfigured ? 0 : null;
    const fat = totals ? totals.fat : isColdUnconfigured ? 0 : null;
    const hasKcalGoal = kcalTarget !== null && kcalTarget > 0;
    const hasProteinGoal = proteinTargetG !== null && proteinTargetG > 0;
    const remaining =
      calories !== null && hasKcalGoal ? Math.round(kcalTarget - calories) : null;
    return {
      calories,
      protein,
      carbs,
      fat,
      remaining,
      kcalRatio: calories !== null && hasKcalGoal ? calories / kcalTarget : 0,
      proteinRatio: protein !== null && hasProteinGoal ? protein / proteinTargetG : 0,
      overBudget: remaining !== null && remaining < 0,
      unverified,
    };
  }, [diary, kcalTarget, proteinTargetG, isColdUnconfigured]);

  const handleStartNext = useCallback(() => {
    if (nextPlan.routine) {
      onStartRoutine(nextPlan.routine);
    } else {
      onStartFreestyle();
    }
  }, [nextPlan.routine, onStartRoutine, onStartFreestyle]);

  const planSummary = nextPlan.routine ? summarizeRoutine(nextPlan.routine) : null;
  const lastGapDays =
    nextPlan.lastSession && nextPlan.routine
      ? daysBetween(nextPlan.lastSession.date, todayDate)
      : null;

  const renderKcalValue = () => {
    if (nutrition.calories === null) return isLoadingDiary ? '…' : '—';
    return formatNumber(nutrition.calories, language);
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: 124 + Math.max(insets.bottom, 16) },
      ]}
      showsVerticalScrollIndicator={false}
    >
      {/* Active session takes priority over everything else */}
      {activeSession && (
        <TouchableOpacity
          style={styles.activeBanner}
          activeOpacity={0.85}
          onPress={onOpenActiveSession}
          accessibilityRole="button"
          accessibilityLabel={pick(
            `Devam eden antrenman: ${activeSession.name}. Devam et.`,
            `Workout in progress: ${activeSession.name}. Resume.`
          )}
        >
          <View style={styles.activeLeft}>
            <View style={[styles.activeDot, { backgroundColor: colors.pastel.green }]} />
            <View style={styles.activeTextCol}>
              <Text style={styles.activeKicker} numberOfLines={1} ellipsizeMode="tail">
                {pick('DEVAM EDEN ANTRENMAN', 'WORKOUT IN PROGRESS')}
              </Text>
              <Text style={styles.activeName} numberOfLines={1} ellipsizeMode="tail">
                {activeSession.name}
              </Text>
            </View>
          </View>
          <View style={styles.activeCta}>
            <Text style={styles.activeCtaText} numberOfLines={1}>
              {pick('Devam Et', 'Resume')}
            </Text>
            <Ionicons name="chevron-forward" size={13} color={colors.primaryText} />
          </View>
        </TouchableOpacity>
      )}

      {/* ─── Nutrition summary ─────────────────────────────────────────── */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.kicker} numberOfLines={1} ellipsizeMode="tail">
            {pick('BESLENME', 'NUTRITION')}
          </Text>
          <TouchableOpacity
            style={styles.cardLink}
            onPress={handleOpenDiary}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={pick('Beslenme günlüğünü aç', 'Open nutrition diary')}
          >
            <Text style={styles.cardLinkText}>{pick('Günlük', 'Diary')}</Text>
            <Ionicons name="chevron-forward" size={12} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        <TouchableOpacity activeOpacity={0.85} onPress={handleOpenDiary}>
          <View style={styles.kcalRow}>
            <Text style={styles.kcalValue}>{renderKcalValue()}</Text>
            <Text style={styles.kcalTarget}>
              {kcalTarget !== null ? `/ ${formatNumber(kcalTarget, language)} kcal` : 'kcal'}
            </Text>
            {nutrition.remaining !== null ? (
              <Text
                style={[
                  styles.kcalRemaining,
                  nutrition.overBudget && { color: colors.pastel.rose },
                ]}
              >
                {nutrition.overBudget
                  ? pick(
                      `${formatNumber(Math.abs(nutrition.remaining), language)} kcal aşıldı`,
                      `${formatNumber(Math.abs(nutrition.remaining), language)} kcal over`
                    )
                  : pick(
                      `${formatNumber(nutrition.remaining, language)} kcal kaldı`,
                      `${formatNumber(nutrition.remaining, language)} kcal left`
                    )}
              </Text>
            ) : kcalTarget === null ? (
              <TouchableOpacity
                style={styles.setTargetBtn}
                onPress={onOpenNutritionSettings}
                activeOpacity={0.75}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={pick(
                  "Kalori hedefi belirle, Ayarlar'ı aç",
                  'Set calorie target, open Settings'
                )}
              >
                <Text style={styles.setTargetLink}>{pick('Hedef belirle', 'Set goal')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          <TargetBar
            ratio={nutrition.kcalRatio}
            color={nutrition.overBudget ? colors.pastel.rose : colors.primary}
            trackColor={colors.surfaceSubtle}
          />

          <View style={styles.proteinRow}>
            <Text style={styles.proteinLabel}>{pick('Protein', 'Protein')}</Text>
            <Text style={styles.proteinValue}>
              {nutrition.protein === null
                ? '—'
                : proteinTargetG !== null
                  ? `${Math.round(nutrition.protein)} / ${Math.round(proteinTargetG)} g`
                  : `${Math.round(nutrition.protein)} g`}
            </Text>
            <View style={styles.proteinBarWrap}>
              <TargetBar
                ratio={nutrition.proteinRatio}
                color={colors.pastel.green}
                trackColor={colors.surfaceSubtle}
                height={4}
              />
            </View>
          </View>

          <Text style={styles.macroLine}>
            {nutrition.carbs === null || nutrition.fat === null
              ? pick('Karb — · Yağ —', 'Carbs — · Fat —')
              : pick(
                  `Karb ${Math.round(nutrition.carbs)} g · Yağ ${Math.round(nutrition.fat)} g`,
                  `Carbs ${Math.round(nutrition.carbs)} g · Fat ${Math.round(nutrition.fat)} g`
                )}
          </Text>
        </TouchableOpacity>

        {isColdUnconfigured ? (
          <>
            <View style={styles.offlineRow}>
              <Ionicons name="cloud-offline-outline" size={12} color={colors.textMuted} />
              <Text style={styles.offlineText}>
                {pick(
                  'Çevrimdışı · Öğün kaydetmek için FatSecret hesabını bağla',
                  'Offline · Connect FatSecret to log meals'
                )}
              </Text>
            </View>

            <TouchableOpacity
              style={styles.connectRow}
              onPress={onOpenNutritionSettings}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={pick("FatSecret'a bağlan", 'Connect to FatSecret')}
            >
              <Ionicons name="link-outline" size={15} color={colors.textPrimary} />
              <Text style={styles.connectText} numberOfLines={2} ellipsizeMode="tail">
                {pick("FatSecret'a Bağlan", 'Connect FatSecret')}
              </Text>
              <Ionicons name="chevron-forward" size={13} color={colors.textMuted} />
            </TouchableOpacity>
          </>
        ) : (
          <>
            {nutrition.unverified && (
              <Text style={styles.unverifiedNote}>
                {pick(
                  'Bugünün kaydı henüz doğrulanamadı. Değerler boş bırakıldı.',
                  "Today's log isn't verified yet. Values left blank."
                )}
              </Text>
            )}

            {configured === true && nutrition.calories === null && !isLoadingDiary && (
              <View style={styles.offlineRow}>
                <Ionicons name="alert-circle-outline" size={11} color={colors.textMuted} />
                <Text style={styles.offlineText}>
                  {pick('Bugünün kaydı yüklenemedi · ', "Couldn't load today's log · ")}
                </Text>
                <TouchableOpacity
                  onPress={() => setRefreshKey(key => key + 1)}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={pick('Beslenme kaydını yenile', 'Refresh nutrition log')}
                >
                  <Text style={[styles.offlineText, styles.retryLink]}>
                    {pick('Yenile', 'Retry')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            <TouchableOpacity
              style={styles.quickAddRow}
              onPress={handleOpenComposer}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={pick('Hızlı besin ekle', 'Quick add food')}
              testID="home-quick-add-btn"
            >
              <Ionicons name="add-circle-outline" size={16} color={colors.textPrimary} />
              <Text style={styles.quickAddText} numberOfLines={2} ellipsizeMode="tail">
                {pick('Ekle · Hızlı besin ekle', 'Add · Quick log food')}
              </Text>
              <Ionicons name="chevron-forward" size={13} color={colors.textMuted} />
            </TouchableOpacity>

            {recentFoods.length > 0 && (
              <View style={styles.recentRow}>
                {recentFoods.map(item => (
                  <TouchableOpacity
                    key={item.key}
                    style={styles.recentChip}
                    onPress={handleOpenDiary}
                    activeOpacity={0.75}
                    accessibilityRole="button"
                    accessibilityLabel={pick(
                      `${item.chipLabel} — günlükte aç`,
                      `${item.chipLabel} — open in diary`
                    )}
                  >
                    <Text
                      style={styles.recentChipText}
                      numberOfLines={2}
                      ellipsizeMode="tail"
                    >
                      {item.name} · {item.lastAmountLabel}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {(isStale || configured === false) && lastSyncedAt !== null && (
              <View style={styles.offlineRow}>
                <Ionicons name="cloud-offline-outline" size={11} color={colors.textMuted} />
                <Text style={styles.offlineText}>
                  {pick(
                    `çevrimdışı · ${formatClock(lastSyncedAt)}`,
                    `offline · ${formatClock(lastSyncedAt)}`
                  )}
                </Text>
              </View>
            )}
          </>
        )}
      </View>

      {/* ─── Next planned workout ──────────────────────────────────────── */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.kicker} numberOfLines={1} ellipsizeMode="tail">
            {pick('SIRADAKİ ANTRENMAN', 'NEXT WORKOUT')}
          </Text>
          <TouchableOpacity
            style={styles.cardLink}
            onPress={onOpenRoutines}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={pick('Programları aç', 'Open routines')}
          >
            <Text style={styles.cardLinkText}>{pick('Programlar', 'Routines')}</Text>
            <Ionicons name="chevron-forward" size={12} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {nextPlan.kind === 'completed' && nextPlan.completedSession ? (
          <>
            <View style={styles.completedRow}>
              <View style={[styles.doneBadge, { backgroundColor: colors.pastel.greenBg }]}>
                <Ionicons name="checkmark" size={12} color={colors.pastel.green} />
                <Text style={[styles.doneBadgeText, { color: colors.pastel.green }]}>
                  {pick('Bugün Tamamlandı', 'Done Today')}
                </Text>
              </View>
              {nextPlan.isRestDay && (
                <Text style={styles.restChip}>{pick('Dinlenme günü', 'Rest day')}</Text>
              )}
            </View>
            <Text style={styles.planName} numberOfLines={2} ellipsizeMode="tail">
              {nextPlan.completedSession.name}
            </Text>
            <Text style={styles.planMeta}>
              {formatDuration(nextPlan.completedSession.durationSeconds, pick)}
              {nextPlan.completedSession.totalVolume > 0
                ? ` · ${formatVolume(nextPlan.completedSession.totalVolume)}`
                : ''}
              {nextPlan.completedSession.totalSets > 0
                ? ` · ${nextPlan.completedSession.totalSets} ${pick(
                    'set',
                    nextPlan.completedSession.totalSets === 1 ? 'set' : 'sets'
                  )}`
                : ''}
            </Text>
            <TouchableOpacity
              style={styles.secondaryCta}
              onPress={onStartFreestyle}
              activeOpacity={0.8}
              accessibilityRole="button"
            >
              <Ionicons name="add-outline" size={14} color={colors.textPrimary} />
              <Text style={styles.secondaryCtaText}>
                {pick('Ek Antrenman Başlat', 'Start Extra Workout')}
              </Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            {nextPlan.isRestDay && (
              <View style={styles.restRow}>
                <Ionicons name="moon-outline" size={12} color={colors.pastel.lavender} />
                <Text style={[styles.restText, { color: colors.pastel.lavender }]}>
                  {pick('Dinlenme Günü', 'Rest Day')}
                  {nextPlan.kind === 'routine' && nextPlan.routine
                    ? ` · ${pick('Sıradaki', 'Up next')}: ${nextPlan.routine.name}`
                    : ''}
                </Text>
              </View>
            )}

            <Text style={styles.planName} numberOfLines={2} ellipsizeMode="tail">
              {nextPlan.kind === 'freestyle'
                ? pick('Serbest Antrenman', 'Freestyle Workout')
                : nextPlan.routine?.name}
            </Text>

            {planSummary ? (
              <Text style={styles.planMeta}>
                {pick(
                  `${planSummary.exerciseCount} egzersiz · ${planSummary.setCount} set · ~${planSummary.estimatedMinutes} dk`,
                  `${planSummary.exerciseCount} ${
                    planSummary.exerciseCount === 1 ? 'exercise' : 'exercises'
                  } · ${planSummary.setCount} ${
                    planSummary.setCount === 1 ? 'set' : 'sets'
                  } · ~${planSummary.estimatedMinutes} min`
                )}
              </Text>
            ) : (
              <Text style={styles.planMeta}>
                {pick('Program seçmeden anında kaydet', 'Log on the fly without a routine')}
              </Text>
            )}

            {nextPlan.lastSession && lastGapDays !== null && (
              <Text style={styles.planLast}>
                {pick('Son:', 'Last:')}{' '}
                {lastGapDays <= 0
                  ? pick('bugün', 'today')
                  : lastGapDays === 1
                  ? pick('dün', 'yesterday')
                  : pick(`${lastGapDays} gün önce`, `${lastGapDays}d ago`)}
                {nextPlan.lastSession.totalVolume > 0
                  ? ` (${formatVolume(nextPlan.lastSession.totalVolume)})`
                  : ''}
              </Text>
            )}

            <TouchableOpacity
              style={styles.primaryCta}
              onPress={handleStartNext}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={
                nextPlan.kind === 'freestyle'
                  ? pick('Serbest antrenman başlat', 'Start freestyle workout')
                  : pick('Antrenmanı başlat', 'Start workout')
              }
            >
              <Ionicons name="play" size={14} color={colors.primaryText} />
              <Text style={styles.primaryCtaText}>
                {nextPlan.kind === 'freestyle'
                  ? pick('Serbest Antrenman Başlat', 'Start Freestyle Workout')
                  : pick('Antrenmanı Başlat', 'Start Workout')}
              </Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      {/* ─── Weekly pulse ──────────────────────────────────────────────── */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.kicker} numberOfLines={1} ellipsizeMode="tail">
            {pick('BU HAFTA', 'THIS WEEK')}
          </Text>
          <View style={styles.cardHeaderActions}>
            <TouchableOpacity
              style={styles.streakPill}
              onPress={onOpenStreak}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={pick(
                `${streakDays} günlük seri. Detayları aç.`,
                `${streakDays}-day streak. Open details.`
              )}
            >
              <Ionicons name="flame" size={12} color={colors.pastel.amber} />
              <Text style={styles.streakPillText}>
                {pick(
                  `${streakDays} gün`,
                  `${streakDays} ${streakDays === 1 ? 'day' : 'days'}`
                )}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.cardLinkInline}
              onPress={onOpenHistory}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel={pick('Antrenman geçmişini aç', 'Open workout history')}
            >
              <Text style={styles.cardLinkText}>{pick('Geçmiş', 'History')}</Text>
              <Ionicons name="chevron-forward" size={12} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.weekRow}>
          {weekCells.map(cell => (
            <View key={cell.date} style={styles.weekCell}>
              <Text
                style={[styles.weekDayLabel, cell.isToday && styles.weekDayLabelToday]}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {cell.label}
              </Text>
              <View
                style={[
                  styles.weekDot,
                  cell.trained && { backgroundColor: colors.pastel.greenBg },
                  cell.isToday && { borderColor: colors.primary },
                ]}
              >
                {cell.trained ? (
                  <Ionicons name="checkmark" size={13} color={colors.pastel.green} />
                ) : (
                  <View
                    style={[
                      styles.weekDotEmpty,
                      { backgroundColor: cell.isFuture ? 'transparent' : colors.surfaceSubtle },
                    ]}
                  />
                )}
              </View>
              <View
                style={[
                  styles.weekLogDot,
                  {
                    backgroundColor: cell.logged
                      ? colors.textSecondary
                      : cell.isFuture
                      ? 'transparent'
                      : colors.border,
                  },
                  cell.isFuture && { opacity: 0 },
                ]}
              />
            </View>
          ))}
        </View>

        <Text style={styles.weekSummary}>
          {pick(
            `${weekCount}/${weekTarget} antrenman bu hafta`,
            `${weekCount}/${weekTarget} workouts this week`
          )}
          {weekCount >= weekTarget ? pick(' · hedef tamam', ' · goal hit') : ''}
        </Text>
      </View>
    </ScrollView>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    content: {
      padding: 16,
      paddingTop: 12,
      gap: 10,
    },
    // Cards
    card: {
      backgroundColor: colors.surface,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      gap: 8,
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    cardHeaderActions: {
      marginLeft: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    kicker: {
      flexShrink: 1,
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.8,
      color: colors.textMuted,
    },
    cardLink: {
      marginLeft: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      flexShrink: 0,
    },
    cardLinkInline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      flexShrink: 0,
    },
    cardLinkText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    // Active session banner
    activeBanner: {
      backgroundColor: colors.surfaceElevated,
      borderRadius: 9,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.borderDark,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    activeLeft: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    activeTextCol: {
      flex: 1,
      minWidth: 0,
    },
    activeDot: {
      width: 9,
      height: 9,
      borderRadius: 5,
    },
    activeKicker: {
      color: colors.textMuted,
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.6,
    },
    activeName: {
      color: colors.textPrimary,
      fontSize: 14,
      fontWeight: '700',
    },
    activeCta: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 0,
      gap: 3,
      backgroundColor: colors.primary,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 6,
    },
    activeCtaText: {
      color: colors.primaryText,
      fontWeight: '700',
      fontSize: 12,
    },
    // Nutrition card
    kcalRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      flexWrap: 'wrap',
      gap: 5,
    },
    kcalValue: {
      fontSize: 26,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.8,
      fontVariant: ['tabular-nums'],
    },
    kcalTarget: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textMuted,
      paddingBottom: 4,
      fontVariant: ['tabular-nums'],
    },
    kcalRemaining: {
      marginLeft: 'auto',
      fontSize: 11.5,
      fontWeight: '700',
      color: colors.textSecondary,
      paddingBottom: 5,
      fontVariant: ['tabular-nums'],
    },
    setTargetBtn: {
      marginLeft: 'auto',
      paddingBottom: 4,
    },
    setTargetLink: {
      fontSize: 11.5,
      fontWeight: '700',
      color: colors.pastel.cyan,
      textDecorationLine: 'underline',
    },
    proteinRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 4,
    },
    proteinLabel: {
      fontSize: 11.5,
      fontWeight: '700',
      color: colors.pastel.green,
    },
    proteinValue: {
      fontSize: 11.5,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    proteinBarWrap: {
      flex: 1,
      minWidth: 48,
    },
    macroLine: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    unverifiedNote: {
      fontSize: 11,
      color: colors.pastel.amber,
      lineHeight: 15,
    },
    quickAddRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      gap: 8,
      marginTop: 2,
      paddingVertical: 10,
      paddingHorizontal: 11,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
    },
    quickAddText: {
      flex: 1,
      minWidth: 0,
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    recentRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    recentChip: {
      maxWidth: '100%',
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceElevated,
    },
    recentChipText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    offlineRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 5,
    },
    offlineText: {
      flexShrink: 1,
      fontSize: 10.5,
      color: colors.textMuted,
      fontWeight: '600',
    },
    retryLink: {
      color: colors.textSecondary,
      textDecorationLine: 'underline',
    },
    connectRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 42,
      gap: 8,
      paddingVertical: 10,
      paddingHorizontal: 11,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
    },
    connectText: {
      flex: 1,
      minWidth: 0,
      fontSize: 12.5,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    // Next workout card
    planName: {
      fontSize: 17,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.3,
    },
    planMeta: {
      fontSize: 11.5,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    planLast: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    restRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    restText: {
      flex: 1,
      flexShrink: 1,
      fontSize: 10.5,
      fontWeight: '700',
      letterSpacing: 0.2,
    },
    restChip: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.pastel.lavender,
      backgroundColor: colors.pastel.lavenderBg,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 4,
    },
    completedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    doneBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 5,
    },
    doneBadgeText: {
      fontSize: 10.5,
      fontWeight: '700',
    },
    primaryCta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 42,
      gap: 6,
      marginTop: 2,
      backgroundColor: colors.primary,
      paddingVertical: 11,
      paddingHorizontal: 12,
      borderRadius: 7,
    },
    primaryCtaText: {
      flexShrink: 1,
      textAlign: 'center',
      color: colors.primaryText,
      fontSize: 13,
      fontWeight: '800',
    },
    secondaryCta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 40,
      gap: 5,
      marginTop: 2,
      paddingVertical: 9,
      paddingHorizontal: 12,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
    },
    secondaryCtaText: {
      flexShrink: 1,
      textAlign: 'center',
      color: colors.textPrimary,
      fontSize: 12,
      fontWeight: '700',
    },
    // Weekly pulse
    streakPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 5,
      backgroundColor: colors.pastel.amberBg,
    },
    streakPillText: {
      fontSize: 10.5,
      fontWeight: '700',
      color: colors.pastel.amber,
      fontVariant: ['tabular-nums'],
    },
    weekRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 4,
      paddingTop: 2,
    },
    weekCell: {
      flex: 1,
      alignItems: 'center',
      gap: 4,
    },
    weekDayLabel: {
      fontSize: 9.5,
      fontWeight: '600',
      color: colors.textMuted,
    },
    weekDayLabelToday: {
      color: colors.textPrimary,
      fontWeight: '800',
    },
    weekDot: {
      width: 26,
      height: 26,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    weekDotEmpty: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    weekLogDot: {
      width: 4,
      height: 4,
      borderRadius: 2,
    },
    weekSummary: {
      fontSize: 10.5,
      color: colors.textMuted,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
  });
