import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Polyline, Line, Circle } from 'react-native-svg';
import { ThemeColors, useTheme } from '../theme';
import {
  DEFAULT_DAILY_KCAL_TARGET,
  DiaryDay,
  DiaryEntry,
  FatSecretClient,
  FoodSearchResult,
  MEAL_ORDER,
  MealType,
  NutritionWindowResult,
  RollingKcalPoint,
  ThresholdStatus,
  computeMacroTotals,
  computeNutritionAnalytics,
  fatSecretClient,
  fetchNutritionWindow,
  getTodayDateString,
  readCachedNutritionWindow,
} from '../services/fatsecret';

export interface NutritionTabProps {
  client?: FatSecretClient;
  /** Optional YYYY-MM-DD local date override (defaults to today in Europe/Istanbul). */
  date?: string;
  /** Optional daily calorie target override for 14-day analytics (defaults to 1600 kcal). */
  dailyKcalTarget?: number;
  /** Optional latest user bodyweight in kg for the 1.2 g/kg protein flag (omitted if unavailable). */
  bodyWeightKg?: number;
}

interface MealDisplayMeta {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  accentKey: 'amber' | 'green' | 'blue' | 'lavender';
}

const MEAL_META: Record<MealType, MealDisplayMeta> = {
  Breakfast: { label: 'Kahvaltı', icon: 'sunny-outline', accentKey: 'amber' },
  Lunch: { label: 'Öğle Yemeği', icon: 'partly-sunny-outline', accentKey: 'green' },
  Dinner: { label: 'Akşam Yemeği', icon: 'moon-outline', accentKey: 'blue' },
  Other: { label: 'Ara Öğün / Diğer', icon: 'cafe-outline', accentKey: 'lavender' },
};

const SEARCH_DEBOUNCE_MS = 350;
const SPARKLINE_WIDTH = 116;
const SPARKLINE_HEIGHT = 28;

function formatGram(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatKcal(value: number): string {
  return `${Math.round(value)}`;
}

function getMacroPercentages(protein: number, carbs: number, fat: number) {
  const proteinKcal = Math.max(0, protein) * 4;
  const carbsKcal = Math.max(0, carbs) * 4;
  const fatKcal = Math.max(0, fat) * 9;
  const total = proteinKcal + carbsKcal + fatKcal;
  if (total <= 0) {
    return { proteinPct: 0, carbsPct: 0, fatPct: 0, hasData: false };
  }
  return {
    proteinPct: (proteinKcal / total) * 100,
    carbsPct: (carbsKcal / total) * 100,
    fatPct: (fatKcal / total) * 100,
    hasData: true,
  };
}

function getThresholdStyleColors(status: ThresholdStatus, colors: ThemeColors) {
  if (status === 'green') {
    return { fg: colors.pastel.green, bg: colors.pastel.greenBg };
  }
  if (status === 'amber') {
    return { fg: colors.pastel.amber, bg: colors.pastel.amberBg };
  }
  if (status === 'red') {
    return { fg: colors.pastel.rose, bg: colors.pastel.roseBg };
  }
  return { fg: colors.textMuted, bg: colors.surfaceSubtle };
}

function getKcalDeltaColor(
  delta: number | null,
  target: number,
  colors: ThemeColors
): string {
  if (delta === null || target <= 0) return colors.textMuted;
  const absRatio = Math.abs(delta) / target;
  if (absRatio <= 0.1) return colors.pastel.green;
  if (absRatio <= 0.2) return colors.pastel.amber;
  return colors.pastel.rose;
}

interface KcalSparklineProps {
  points: readonly RollingKcalPoint[];
  target: number;
  colors: ThemeColors;
}

const KcalSparkline: React.FC<KcalSparklineProps> = ({ points, target, colors }) => {
  const padX = 4;
  const padY = 4;
  const innerW = SPARKLINE_WIDTH - padX * 2;
  const innerH = SPARKLINE_HEIGHT - padY * 2;

  const validValues = points
    .map(p => p.rollingAvgKcal)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  if (validValues.length === 0) {
    return (
      <Svg width={SPARKLINE_WIDTH} height={SPARKLINE_HEIGHT}>
        <Line
          x1={padX}
          y1={SPARKLINE_HEIGHT / 2}
          x2={SPARKLINE_WIDTH - padX}
          y2={SPARKLINE_HEIGHT / 2}
          stroke={colors.borderDark}
          strokeWidth={1}
          strokeDasharray="3,3"
        />
      </Svg>
    );
  }

  let minVal = Math.min(...validValues, target);
  let maxVal = Math.max(...validValues, target);
  if (maxVal - minVal < 200) {
    const mid = (minVal + maxVal) / 2;
    minVal = mid - 100;
    maxVal = mid + 100;
  }
  const span = maxVal - minVal;
  const denom = Math.max(1, points.length - 1);

  const toX = (idx: number) => padX + (idx / denom) * innerW;
  const toY = (val: number) => padY + (1 - (val - minVal) / span) * innerH;

  const targetY = toY(target);

  const segments: Array<Array<{ x: number; y: number }>> = [];
  let currentSegment: Array<{ x: number; y: number }> = [];
  let lastPoint: { x: number; y: number } | null = null;

  points.forEach((pt, idx) => {
    if (pt.rollingAvgKcal === null || !Number.isFinite(pt.rollingAvgKcal)) {
      if (currentSegment.length > 0) {
        segments.push(currentSegment);
        currentSegment = [];
      }
      return;
    }
    const coord = { x: toX(idx), y: toY(pt.rollingAvgKcal) };
    currentSegment.push(coord);
    lastPoint = coord;
  });

  if (currentSegment.length > 0) {
    segments.push(currentSegment);
  }

  return (
    <Svg width={SPARKLINE_WIDTH} height={SPARKLINE_HEIGHT}>
      <Line
        x1={padX}
        y1={targetY}
        x2={SPARKLINE_WIDTH - padX}
        y2={targetY}
        stroke={colors.borderDark}
        strokeWidth={1}
        strokeDasharray="3,3"
      />
      {segments.map((seg, segIdx) =>
        seg.length >= 2 ? (
          <Polyline
            key={`seg_${segIdx}`}
            points={seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke={colors.pastel.cyan}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <Circle
            key={`pt_${segIdx}`}
            cx={seg[0].x}
            cy={seg[0].y}
            r={2}
            fill={colors.pastel.cyan}
          />
        )
      )}
      {lastPoint ? (
        <Circle
          cx={(lastPoint as { x: number; y: number }).x}
          cy={(lastPoint as { x: number; y: number }).y}
          r={2.5}
          fill={colors.pastel.cyan}
        />
      ) : null}
    </Svg>
  );
};

export const NutritionTab: React.FC<NutritionTabProps> = ({
  client = fatSecretClient,
  date,
  dailyKcalTarget = DEFAULT_DAILY_KCAL_TARGET,
  bodyWeightKg,
}) => {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const targetDate = useMemo(() => date ?? getTodayDateString(), [date]);

  // Diary state
  const [diary, setDiary] = useState<DiaryDay | null>(null);
  const [isLoadingDiary, setIsLoadingDiary] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [diaryError, setDiaryError] = useState<string | null>(null);
  const diaryReqIdRef = useRef(0);

  // 14-day collapsible analytics state (closed by default)
  const [isAnalyticsOpen, setIsAnalyticsOpen] = useState<boolean>(false);
  const [analyticsWindow, setAnalyticsWindow] = useState<NutritionWindowResult | null>(null);
  const [isLoadingAnalytics, setIsLoadingAnalytics] = useState<boolean>(false);
  const analyticsReqIdRef = useRef(0);
  const diaryRef = useRef<DiaryDay | null>(null);
  diaryRef.current = diary;

  // Read-only search state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<FoodSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState<boolean>(false);
  const searchReqIdRef = useRef(0);

  const loadDiary = useCallback(
    async (mode: 'initial' | 'refresh') => {
      const reqId = ++diaryReqIdRef.current;
      if (mode === 'initial') {
        setIsLoadingDiary(true);
      } else {
        setIsRefreshing(true);
      }
      setDiaryError(null);

      try {
        const result = await client.getDiary(targetDate);
        if (reqId !== diaryReqIdRef.current) return;
        setDiary(result);
      } catch (err: unknown) {
        if (reqId !== diaryReqIdRef.current) return;
        const raw = err instanceof Error && err.message ? err.message : '';
        const message = /failed to fetch|network request failed|load failed|fetch failed/i.test(raw)
          ? 'Sunucuya ulaşılamadı. Proxy çalışıyor mu?'
          : raw || 'Günlük beslenme verileri alınamadı.';
        setDiaryError(message);
      } finally {
        if (reqId === diaryReqIdRef.current) {
          setIsLoadingDiary(false);
          setIsRefreshing(false);
        }
      }
    },
    [client, targetDate]
  );

  useEffect(() => {
    loadDiary('initial');
  }, [loadDiary]);

  // Warm-load fresh cached 14-day analytics without network traffic while collapsed
  useEffect(() => {
    let active = true;
    analyticsReqIdRef.current += 1;
    setAnalyticsWindow(null);
    setIsLoadingAnalytics(false);

    readCachedNutritionWindow(targetDate).then(cached => {
      if (active && cached) {
        setAnalyticsWindow(cached);
      }
    });

    return () => {
      active = false;
    };
  }, [targetDate, client]);

  const loadAnalytics = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++analyticsReqIdRef.current;
      setIsLoadingAnalytics(true);
      try {
        const currentDiary = diaryRef.current;
        const prefetchedDays =
          !forceRefresh && currentDiary && currentDiary.date === targetDate
            ? { [targetDate]: currentDiary }
            : undefined;

        const result = await fetchNutritionWindow(client, {
          endDate: targetDate,
          forceRefresh,
          prefetchedDays,
        });
        if (reqId !== analyticsReqIdRef.current) return;
        setAnalyticsWindow(result);
      } finally {
        if (reqId === analyticsReqIdRef.current) {
          setIsLoadingAnalytics(false);
        }
      }
    },
    [client, targetDate]
  );

  const handleToggleAnalytics = useCallback(() => {
    setIsAnalyticsOpen(prev => {
      const next = !prev;
      if (next && (!analyticsWindow || analyticsWindow.endDate !== targetDate) && !isLoadingAnalytics) {
        loadAnalytics(false);
      }
      return next;
    });
  }, [analyticsWindow, isLoadingAnalytics, loadAnalytics, targetDate]);

  const analytics = useMemo(() => {
    if (!analyticsWindow) return null;
    return computeNutritionAnalytics(analyticsWindow, {
      dailyKcalTarget,
      bodyWeightKg,
    });
  }, [analyticsWindow, dailyKcalTarget, bodyWeightKg]);

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      const reqId = ++searchReqIdRef.current;

      if (!trimmed) {
        setSearchResults([]);
        setSearchError(null);
        setIsSearching(false);
        setHasSearched(false);
        return;
      }

      setIsSearching(true);
      setSearchError(null);

      try {
        const items = await client.searchFoods(trimmed);
        if (reqId !== searchReqIdRef.current) return;
        setSearchResults(items);
        setHasSearched(true);
      } catch (err: unknown) {
        if (reqId !== searchReqIdRef.current) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Besin araması sırasında bir hata oluştu.';
        setSearchError(message);
        setSearchResults([]);
        setHasSearched(true);
      } finally {
        if (reqId === searchReqIdRef.current) {
          setIsSearching(false);
        }
      }
    },
    [client]
  );

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      searchReqIdRef.current += 1;
      setSearchResults([]);
      setSearchError(null);
      setIsSearching(false);
      setHasSearched(false);
      return;
    }

    const timer = setTimeout(() => {
      runSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [searchQuery, runSearch]);

  const resolvedAliasQuery = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return null;
    const resolved = client.resolveQuery(trimmed);
    if (resolved.toLowerCase() === trimmed.toLowerCase()) {
      return null;
    }
    return resolved;
  }, [client, searchQuery]);

  const handleRefresh = useCallback(() => {
    loadDiary('refresh');
    if (isAnalyticsOpen || analyticsWindow !== null) {
      loadAnalytics(true);
    }
  }, [loadDiary, loadAnalytics, isAnalyticsOpen, analyticsWindow]);

  const totals = diary?.totals ?? { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const macroPct = useMemo(
    () => getMacroPercentages(totals.protein, totals.carbs, totals.fat),
    [totals.protein, totals.carbs, totals.fat]
  );

  const nonEmptyMeals = useMemo(() => {
    if (!diary) return [];
    return MEAL_ORDER.filter(meal => (diary.meals[meal]?.length ?? 0) > 0);
  }, [diary]);

  const renderAnalyticsCard = () => {
    const fibreTone = getThresholdStyleColors(analytics?.fibre7d.status ?? 'none', colors);
    const sodiumTone = getThresholdStyleColors(analytics?.sodium7d.status ?? 'none', colors);
    const deltaColor = getKcalDeltaColor(
      analytics?.kcalDeltaFromTarget ?? null,
      analytics?.dailyKcalTarget ?? dailyKcalTarget,
      colors
    );
    const deltaLabel =
      analytics?.kcalDeltaFromTarget === null || analytics?.kcalDeltaFromTarget === undefined
        ? null
        : analytics.kcalDeltaFromTarget === 0
          ? 'Hedefte'
          : `${analytics.kcalDeltaFromTarget > 0 ? '+' : ''}${analytics.kcalDeltaFromTarget}`;

    return (
      <View style={styles.analyticsCard}>
        <View style={styles.analyticsHeader}>
          <TouchableOpacity
            style={styles.analyticsHeaderToggle}
            onPress={handleToggleAnalytics}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityState={{ expanded: isAnalyticsOpen }}
            accessibilityLabel="14 Günlük Analiz"
          >
            <View style={styles.analyticsHeaderLeft}>
              <Ionicons name="stats-chart-outline" size={14} color={colors.pastel.cyan} />
              <Text style={styles.analyticsHeaderTitle}>14 Günlük Analiz</Text>
            </View>

            <View style={styles.analyticsHeaderRight}>
              {!isAnalyticsOpen ? (
                <Text style={styles.analyticsCollapsedHint} numberOfLines={1}>
                  {analytics?.currentAvgKcal !== null && analytics?.currentAvgKcal !== undefined
                    ? `7g ort. ${formatKcal(analytics.currentAvgKcal)} kcal`
                    : 'Özet'}
                </Text>
              ) : analytics && analytics.missingDays > 0 && analytics.loadedDays > 0 ? (
                <View style={styles.missingDaysPill}>
                  <Text style={styles.missingDaysPillText}>
                    {analytics.missingDays} gün eksik
                  </Text>
                </View>
              ) : null}
              <Ionicons
                name={isAnalyticsOpen ? 'chevron-up' : 'chevron-down'}
                size={15}
                color={colors.textMuted}
              />
            </View>
          </TouchableOpacity>

          {isAnalyticsOpen ? (
            isLoadingAnalytics ? (
              <ActivityIndicator size="small" color={colors.pastel.cyan} />
            ) : (
              <TouchableOpacity
                onPress={() => loadAnalytics(true)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel="Analizi yenile"
              >
                <Ionicons name="refresh-outline" size={14} color={colors.textMuted} />
              </TouchableOpacity>
            )
          ) : null}
        </View>

        {isAnalyticsOpen ? (
          <View style={styles.analyticsBody}>
            {isLoadingAnalytics && !analytics ? (
              <View style={styles.analyticsLoadingRow}>
                <ActivityIndicator size="small" color={colors.pastel.cyan} />
                <Text style={styles.analyticsMutedText}>14 günlük geçmiş yükleniyor...</Text>
              </View>
            ) : analytics && analytics.loadedDays === 0 && analytics.missingDays > 0 ? (
              <View style={styles.analyticsErrorRow}>
                <View style={styles.errorRow}>
                  <Ionicons name="cloud-offline-outline" size={15} color={colors.pastel.rose} />
                  <Text style={styles.analyticsErrorText}>
                    Veriler alınamadı ({analytics.missingDays} gün eksik)
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.retryBtnSmall}
                  onPress={() => loadAnalytics(true)}
                >
                  <Text style={styles.retryBtnSmallText}>Tekrar Dene</Text>
                </TouchableOpacity>
              </View>
            ) : analytics ? (
              <>
                {/* 1. 14-day trend: 7-day rolling kcal sparkline + avg vs target */}
                <View style={styles.trendRow}>
                  <View style={styles.trendLeft}>
                    <Text style={styles.analyticsMicroLabel}>
                      7G ORT. KALORİ
                      {analytics.missingDays > 0
                        ? ` · ${analytics.loadedDays}/${analytics.totalDays} gün`
                        : ''}
                    </Text>
                    <View style={styles.trendValueRow}>
                      <Text style={styles.trendKcalValue}>
                        {analytics.currentAvgKcal !== null
                          ? formatKcal(analytics.currentAvgKcal)
                          : '—'}
                      </Text>
                      <Text style={styles.trendTargetText}>
                        / {formatKcal(analytics.dailyKcalTarget)} kcal
                      </Text>
                      {deltaLabel ? (
                        <Text style={[styles.trendDeltaText, { color: deltaColor }]}>
                          {deltaLabel}
                        </Text>
                      ) : null}
                    </View>
                  </View>

                  <KcalSparkline
                    points={analytics.trend}
                    target={analytics.dailyKcalTarget}
                    colors={colors}
                  />
                </View>

                {/* 2. 7-day average macro split bar + optional <1.2 g/kg protein flag */}
                <View style={styles.analyticsMacroBlock}>
                  <View style={styles.analyticsMacroBarTrack}>
                    {analytics.macros7d.hasData ? (
                      <>
                        {analytics.macros7d.proteinPct > 0 ? (
                          <View
                            style={[
                              styles.macroBarSegment,
                              {
                                flex: analytics.macros7d.proteinPct,
                                backgroundColor: colors.pastel.blue,
                              },
                            ]}
                          />
                        ) : null}
                        {analytics.macros7d.carbsPct > 0 ? (
                          <View
                            style={[
                              styles.macroBarSegment,
                              {
                                flex: analytics.macros7d.carbsPct,
                                backgroundColor: colors.pastel.amber,
                              },
                            ]}
                          />
                        ) : null}
                        {analytics.macros7d.fatPct > 0 ? (
                          <View
                            style={[
                              styles.macroBarSegment,
                              {
                                flex: analytics.macros7d.fatPct,
                                backgroundColor: colors.pastel.rose,
                              },
                            ]}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </View>

                  <View style={styles.analyticsMacroLegendRow}>
                    {analytics.macros7d.hasData ? (
                      <View style={styles.analyticsMacroLegendItems}>
                        <Text style={styles.analyticsMacroLegendText}>
                          <Text style={{ color: colors.pastel.blue, fontWeight: '700' }}>
                            P %{Math.round(analytics.macros7d.proteinPct)}
                          </Text>
                          {' '}({formatGram(analytics.macros7d.avgProteinG)}g)
                        </Text>
                        <Text style={styles.analyticsMacroLegendText}>
                          <Text style={{ color: colors.pastel.amber, fontWeight: '700' }}>
                            K %{Math.round(analytics.macros7d.carbsPct)}
                          </Text>
                          {' '}({formatGram(analytics.macros7d.avgCarbsG)}g)
                        </Text>
                        <Text style={styles.analyticsMacroLegendText}>
                          <Text style={{ color: colors.pastel.rose, fontWeight: '700' }}>
                            Y %{Math.round(analytics.macros7d.fatPct)}
                          </Text>
                          {' '}({formatGram(analytics.macros7d.avgFatG)}g)
                        </Text>
                      </View>
                    ) : (
                      <Text style={styles.analyticsMutedText}>7 günlük makro verisi yok</Text>
                    )}

                    {analytics.macros7d.isProteinLow &&
                    analytics.macros7d.proteinPerKg !== null ? (
                      <View style={styles.proteinFlagChip}>
                        <Text style={styles.proteinFlagText}>
                          P düşük ({analytics.macros7d.proteinPerKg.toFixed(1)} g/kg)
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                {/* 3. Two threshold chips: fibre (30g) & sodium (2300mg) */}
                <View style={styles.thresholdRow}>
                  <View
                    style={[styles.thresholdChip, { backgroundColor: fibreTone.bg }]}
                  >
                    <View style={styles.thresholdLeft}>
                      <View
                        style={[styles.thresholdDot, { backgroundColor: fibreTone.fg }]}
                      />
                      <Text style={[styles.thresholdLabel, { color: fibreTone.fg }]}>
                        Lif
                      </Text>
                    </View>
                    <Text style={[styles.thresholdValue, { color: fibreTone.fg }]}>
                      {analytics.fibre7d.avg !== null
                        ? `${formatGram(analytics.fibre7d.avg)} / ${analytics.fibre7d.target} g`
                        : `— / ${analytics.fibre7d.target} g`}
                    </Text>
                  </View>

                  <View
                    style={[styles.thresholdChip, { backgroundColor: sodiumTone.bg }]}
                  >
                    <View style={styles.thresholdLeft}>
                      <View
                        style={[styles.thresholdDot, { backgroundColor: sodiumTone.fg }]}
                      />
                      <Text style={[styles.thresholdLabel, { color: sodiumTone.fg }]}>
                        Sodyum
                      </Text>
                    </View>
                    <Text style={[styles.thresholdValue, { color: sodiumTone.fg }]}>
                      {analytics.sodium7d.avg !== null
                        ? `${Math.round(analytics.sodium7d.avg)} / ${analytics.sodium7d.target} mg`
                        : `— / ${analytics.sodium7d.target} mg`}
                    </Text>
                  </View>
                </View>

                {/* 4. En sık yenenler: top 5 foods by distinct days eaten */}
                <View style={styles.topFoodsBlock}>
                  <View style={styles.topFoodsHeader}>
                    <Text style={styles.analyticsMicroLabel}>EN SIK YENENLER</Text>
                    <Text style={styles.topFoodsHint}>Son 14 gün</Text>
                  </View>

                  {analytics.topFoods.length === 0 ? (
                    <Text style={styles.analyticsMutedText}>
                      Son 14 günde besin kaydı yok.
                    </Text>
                  ) : (
                    <View style={styles.topFoodsList}>
                      {analytics.topFoods.map((food, idx) => (
                        <View key={food.key} style={styles.topFoodRow}>
                          <Text style={styles.topFoodRank}>{idx + 1}.</Text>
                          <Text style={styles.topFoodName} numberOfLines={1}>
                            {food.name}
                          </Text>
                          <Text style={styles.topFoodDays}>{food.daysEaten} gün</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  const renderMealSection = (meal: MealType) => {
    const entries: DiaryEntry[] = diary?.meals[meal] ?? [];
    const mealTotals = computeMacroTotals(entries);
    const meta = MEAL_META[meal];
    const accentColor = colors.pastel[meta.accentKey];
    const accentBg = colors.pastel[`${meta.accentKey}Bg` as const];

    return (
      <View key={meal} style={styles.mealCard}>
        <View style={styles.mealHeader}>
          <View style={styles.mealHeaderLeft}>
            <View style={[styles.mealIconBadge, { backgroundColor: accentBg }]}>
              <Ionicons name={meta.icon} size={14} color={accentColor} />
            </View>
            <View>
              <Text style={styles.mealTitle}>{meta.label}</Text>
              <Text style={styles.mealSubtitle}>
                {entries.length} kayıt · P {formatGram(mealTotals.protein)}g · K{' '}
                {formatGram(mealTotals.carbs)}g · Y {formatGram(mealTotals.fat)}g
              </Text>
            </View>
          </View>

          <View style={styles.mealKcalPill}>
            <Text style={styles.mealKcalText}>{formatKcal(mealTotals.calories)} kcal</Text>
          </View>
        </View>

        <View style={styles.mealEntriesList}>
          {entries.map((entry, idx) => {
            const isLast = idx === entries.length - 1;
            return (
              <View
                key={entry.entryId || `${meal}_${entry.foodId}_${idx}`}
                style={[styles.entryRow, isLast && styles.entryRowLast]}
              >
                <View style={styles.entryLeft}>
                  <View style={styles.entryTitleRow}>
                    <Text style={styles.entryName} numberOfLines={1}>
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
                </View>

                <View style={styles.entryRight}>
                  <Text style={styles.entryKcal}>{formatKcal(entry.calories)} kcal</Text>
                  <Text style={styles.entryMacros}>
                    P {formatGram(entry.protein)} · K {formatGram(entry.carbs)} · Y{' '}
                    {formatGram(entry.fat)}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      </View>
    );
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[
        styles.contentContainer,
        { paddingBottom: 108 + insets.bottom },
      ]}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={handleRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
          progressBackgroundColor={colors.surfaceElevated}
        />
      }
    >
      {/* Top Header */}
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>Beslenme</Text>
          <Text style={styles.subtitle}>Bugün · {targetDate}</Text>
        </View>

        <View style={styles.readOnlyBadge}>
          <Ionicons name="eye-outline" size={12} color={colors.textSecondary} />
          <Text style={styles.readOnlyBadgeText}>FatSecret · Salt Okunur</Text>
        </View>
      </View>

      {/* Daily Macro Summary Card */}
      <View style={styles.summaryCard}>
        <View style={styles.summaryTopRow}>
          <View>
            <Text style={styles.summaryLabel}>GÜNLÜK TOPLAM</Text>
            <View style={styles.calorieRow}>
              <Text style={styles.calorieValue}>{formatKcal(totals.calories)}</Text>
              <Text style={styles.calorieUnit}>kcal</Text>
            </View>
          </View>

          <View style={styles.entryCountBadge}>
            <Text style={styles.entryCountValue}>{diary?.entries.length ?? 0}</Text>
            <Text style={styles.entryCountLabel}>kayıt</Text>
          </View>
        </View>

        {/* Macro Proportion Bar */}
        <View style={styles.macroBarTrack}>
          {macroPct.hasData ? (
            <>
              <View
                style={[
                  styles.macroBarSegment,
                  {
                    width: `${macroPct.proteinPct}%`,
                    backgroundColor: colors.pastel.blue,
                  },
                ]}
              />
              <View
                style={[
                  styles.macroBarSegment,
                  {
                    width: `${macroPct.carbsPct}%`,
                    backgroundColor: colors.pastel.amber,
                  },
                ]}
              />
              <View
                style={[
                  styles.macroBarSegment,
                  {
                    width: `${macroPct.fatPct}%`,
                    backgroundColor: colors.pastel.rose,
                  },
                ]}
              />
            </>
          ) : null}
        </View>

        {/* 3-Column Macro Grid */}
        <View style={styles.macroGrid}>
          <View style={[styles.macroBox, { backgroundColor: colors.pastel.blueBg }]}>
            <Text style={[styles.macroBoxLabel, { color: colors.pastel.blue }]}>Protein</Text>
            <Text style={styles.macroBoxValue}>{formatGram(totals.protein)} g</Text>
          </View>

          <View style={[styles.macroBox, { backgroundColor: colors.pastel.amberBg }]}>
            <Text style={[styles.macroBoxLabel, { color: colors.pastel.amber }]}>
              Karbonhidrat
            </Text>
            <Text style={styles.macroBoxValue}>{formatGram(totals.carbs)} g</Text>
          </View>

          <View style={[styles.macroBox, { backgroundColor: colors.pastel.roseBg }]}>
            <Text style={[styles.macroBoxLabel, { color: colors.pastel.rose }]}>Yağ</Text>
            <Text style={styles.macroBoxValue}>{formatGram(totals.fat)} g</Text>
          </View>
        </View>
      </View>

      {/* Collapsible 14-Day Nutrition Analytics Card (closed by default) */}
      {renderAnalyticsCard()}

      {/* Read-Only Food Search Section */}
      <View style={styles.sectionBlock}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Besin Ara</Text>
          <Text style={styles.sectionHint}>Önizleme · Kayıt kapalı</Text>
        </View>

        <View style={styles.searchBar}>
          <Ionicons name="search" size={16} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Besin ara (örn. tavuk göğsü, yulaf, yoğurt)..."
            placeholderTextColor={colors.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="search"
            onSubmitEditing={() => runSearch(searchQuery)}
            autoCorrect={false}
          />
          {searchQuery.length > 0 ? (
            <TouchableOpacity
              onPress={() => setSearchQuery('')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel="Aramayı temizle"
            >
              <Ionicons name="close-circle" size={16} color={colors.textMuted} />
            </TouchableOpacity>
          ) : null}
        </View>

        {resolvedAliasQuery ? (
          <View style={styles.aliasHintRow}>
            <Ionicons name="language-outline" size={13} color={colors.pastel.cyan} />
            <Text style={styles.aliasHintText}>
              FatSecret araması: &quot;{resolvedAliasQuery}&quot;
            </Text>
          </View>
        ) : null}

        {isSearching ? (
          <View style={styles.searchStateCard}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.searchStateText}>Besinler aranıyor...</Text>
          </View>
        ) : searchError ? (
          <View style={styles.errorCardCompact}>
            <View style={styles.errorRow}>
              <Ionicons name="alert-circle-outline" size={16} color={colors.pastel.rose} />
              <Text style={styles.errorCompactText}>{searchError}</Text>
            </View>
            <TouchableOpacity
              style={styles.retryBtnSmall}
              onPress={() => runSearch(searchQuery)}
            >
              <Text style={styles.retryBtnSmallText}>Tekrar Dene</Text>
            </TouchableOpacity>
          </View>
        ) : hasSearched && searchResults.length === 0 ? (
          <View style={styles.searchStateCard}>
            <Ionicons name="search-outline" size={16} color={colors.textMuted} />
            <Text style={styles.searchStateText}>
              &quot;{searchQuery.trim()}&quot; için aday besin bulunamadı.
            </Text>
          </View>
        ) : searchResults.length > 0 ? (
          <View style={styles.searchResultsList}>
            {searchResults.map((food, idx) => (
              <View
                key={food.foodId || `food_${idx}`}
                style={styles.searchResultCard}
              >
                <View style={styles.searchResultTop}>
                  <View style={styles.searchResultTitleCol}>
                    <Text style={styles.searchResultName} numberOfLines={2}>
                      {food.name}
                    </Text>
                    <View style={styles.searchResultMetaRow}>
                      {food.brandName ? (
                        <View style={styles.brandChip}>
                          <Text style={styles.brandChipText}>{food.brandName}</Text>
                        </View>
                      ) : null}
                      {food.servingDescription ? (
                        <Text style={styles.searchResultServing}>
                          {food.servingDescription}
                        </Text>
                      ) : null}
                    </View>
                  </View>

                  {food.calories !== undefined ? (
                    <View style={styles.searchKcalBadge}>
                      <Text style={styles.searchKcalVal}>
                        {formatKcal(food.calories)} kcal
                      </Text>
                    </View>
                  ) : null}
                </View>

                {food.protein !== undefined ||
                food.carbs !== undefined ||
                food.fat !== undefined ? (
                  <View style={styles.searchMacroChips}>
                    {food.protein !== undefined ? (
                      <View
                        style={[
                          styles.macroChip,
                          { backgroundColor: colors.pastel.blueBg },
                        ]}
                      >
                        <Text
                          style={[styles.macroChipText, { color: colors.pastel.blue }]}
                        >
                          P {formatGram(food.protein)}g
                        </Text>
                      </View>
                    ) : null}
                    {food.carbs !== undefined ? (
                      <View
                        style={[
                          styles.macroChip,
                          { backgroundColor: colors.pastel.amberBg },
                        ]}
                      >
                        <Text
                          style={[styles.macroChipText, { color: colors.pastel.amber }]}
                        >
                          K {formatGram(food.carbs)}g
                        </Text>
                      </View>
                    ) : null}
                    {food.fat !== undefined ? (
                      <View
                        style={[
                          styles.macroChip,
                          { backgroundColor: colors.pastel.roseBg },
                        ]}
                      >
                        <Text
                          style={[styles.macroChipText, { color: colors.pastel.rose }]}
                        >
                          Y {formatGram(food.fat)}g
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : food.description ? (
                  <Text style={styles.searchRawDescription} numberOfLines={2}>
                    {food.description}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* Today's Diary Grouped by Meal */}
      <View style={styles.sectionBlock}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Bugünün Öğünleri</Text>
          <Text style={styles.sectionHint}>Yenilemek için aşağı çek</Text>
        </View>

        {isLoadingDiary ? (
          <View style={styles.stateCard}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.stateTitle}>Günlük veriler yükleniyor...</Text>
            <Text style={styles.stateSub}>FatSecret proxy bağlantısı kuruluyor.</Text>
          </View>
        ) : diaryError ? (
          <View style={styles.errorCard}>
            <View style={styles.errorIconWrap}>
              <Ionicons name="cloud-offline-outline" size={22} color={colors.pastel.rose} />
            </View>
            <Text style={styles.errorTitle}>Günlük yüklenemedi</Text>
            <Text style={styles.errorMessage}>{diaryError}</Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => loadDiary('initial')}
              activeOpacity={0.85}
            >
              <Ionicons name="refresh" size={14} color={colors.primaryText} />
              <Text style={styles.retryBtnText}>Tekrar Dene</Text>
            </TouchableOpacity>
          </View>
        ) : nonEmptyMeals.length === 0 ? (
          <View style={styles.stateCard}>
            <Ionicons name="restaurant-outline" size={24} color={colors.textMuted} />
            <Text style={styles.stateTitle}>Bugün henüz besin kaydı yok</Text>
            <Text style={styles.stateSub}>
              FatSecret günlüğündeki kayıtlar burada öğünlere göre listelenir.
            </Text>
          </View>
        ) : (
          <View style={styles.mealsList}>{nonEmptyMeals.map(renderMealSection)}</View>
        )}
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
    contentContainer: {
      padding: 16,
      gap: 14,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    title: {
      fontSize: 19,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.3,
    },
    subtitle: {
      fontSize: 12,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
      marginTop: 1,
    },
    readOnlyBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    readOnlyBadgeText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    summaryCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 14,
      gap: 12,
    },
    summaryTopRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
    },
    summaryLabel: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.textMuted,
      letterSpacing: 0.7,
    },
    calorieRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 5,
      marginTop: 2,
    },
    calorieValue: {
      fontSize: 30,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.8,
      fontVariant: ['tabular-nums'],
    },
    calorieUnit: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    entryCountBadge: {
      alignItems: 'flex-end',
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    entryCountValue: {
      fontSize: 14,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    entryCountLabel: {
      fontSize: 10,
      color: colors.textMuted,
    },
    macroBarTrack: {
      flexDirection: 'row',
      height: 6,
      borderRadius: 3,
      overflow: 'hidden',
      backgroundColor: colors.surfaceSubtle,
      gap: 2,
    },
    macroBarSegment: {
      height: '100%',
      borderRadius: 2,
    },
    macroGrid: {
      flexDirection: 'row',
      gap: 8,
    },
    macroBox: {
      flex: 1,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 2,
    },
    macroBoxLabel: {
      fontSize: 11,
      fontWeight: '700',
    },
    macroBoxValue: {
      fontSize: 15,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    // --- Collapsible 14-Day Analytics Card (compact, ~30% viewport cap when open) ---
    analyticsCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    analyticsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 20,
      gap: 8,
    },
    analyticsHeaderToggle: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    analyticsHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    analyticsHeaderTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    analyticsHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      flexShrink: 1,
    },
    analyticsCollapsedHint: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    missingDaysPill: {
      backgroundColor: colors.pastel.amberBg,
      borderRadius: 5,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    missingDaysPillText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.pastel.amber,
      fontVariant: ['tabular-nums'],
    },
    analyticsBody: {
      marginTop: 6,
      paddingTop: 6,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      gap: 6,
    },
    analyticsLoadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 10,
    },
    analyticsErrorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingVertical: 4,
    },
    analyticsErrorText: {
      fontSize: 11,
      color: colors.pastel.rose,
      flex: 1,
    },
    analyticsMutedText: {
      fontSize: 11,
      color: colors.textMuted,
    },
    analyticsMicroLabel: {
      fontSize: 9,
      fontWeight: '700',
      color: colors.textMuted,
      letterSpacing: 0.6,
    },
    trendRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    trendLeft: {
      flex: 1,
      gap: 1,
    },
    trendValueRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 4,
      flexWrap: 'wrap',
    },
    trendKcalValue: {
      fontSize: 16,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.4,
    },
    trendTargetText: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    trendDeltaText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      marginLeft: 2,
    },
    analyticsMacroBlock: {
      gap: 4,
    },
    analyticsMacroBarTrack: {
      flexDirection: 'row',
      height: 5,
      borderRadius: 3,
      overflow: 'hidden',
      backgroundColor: colors.surfaceSubtle,
      gap: 2,
    },
    analyticsMacroLegendRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
    },
    analyticsMacroLegendItems: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexWrap: 'wrap',
      flex: 1,
    },
    analyticsMacroLegendText: {
      fontSize: 10,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    proteinFlagChip: {
      backgroundColor: colors.pastel.roseBg,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    proteinFlagText: {
      fontSize: 9,
      fontWeight: '700',
      color: colors.pastel.rose,
      fontVariant: ['tabular-nums'],
    },
    thresholdRow: {
      flexDirection: 'row',
      gap: 8,
    },
    thresholdChip: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
      gap: 6,
    },
    thresholdLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    thresholdDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    thresholdLabel: {
      fontSize: 11,
      fontWeight: '700',
    },
    thresholdValue: {
      fontSize: 10,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    topFoodsBlock: {
      gap: 2,
    },
    topFoodsHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    topFoodsHint: {
      fontSize: 9,
      color: colors.textMuted,
    },
    topFoodsList: {
      gap: 1,
    },
    topFoodRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    topFoodRank: {
      width: 14,
      fontSize: 10,
      fontWeight: '600',
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    topFoodName: {
      flex: 1,
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: colors.textPrimary,
    },
    topFoodDays: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    // --- Existing Sections ---
    sectionBlock: {
      gap: 8,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    sectionHint: {
      fontSize: 11,
      color: colors.textMuted,
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingHorizontal: 12,
      height: 40,
      gap: 8,
    },
    searchInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 13,
    },
    aliasHintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 4,
    },
    aliasHintText: {
      fontSize: 11,
      color: colors.pastel.cyan,
      fontWeight: '600',
    },
    searchStateCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 9,
      paddingVertical: 14,
      paddingHorizontal: 12,
    },
    searchStateText: {
      fontSize: 12,
      color: colors.textSecondary,
    },
    searchResultsList: {
      gap: 7,
    },
    searchResultCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 9,
      paddingHorizontal: 13,
      paddingVertical: 10,
      gap: 7,
    },
    searchResultTop: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
    },
    searchResultTitleCol: {
      flex: 1,
      gap: 3,
    },
    searchResultName: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    searchResultMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    searchResultServing: {
      fontSize: 11,
      color: colors.textMuted,
    },
    searchKcalBadge: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    searchKcalVal: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    searchMacroChips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    macroChip: {
      borderRadius: 5,
      paddingHorizontal: 7,
      paddingVertical: 3,
    },
    macroChipText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    searchRawDescription: {
      fontSize: 11,
      color: colors.textSecondary,
      lineHeight: 16,
    },
    mealsList: {
      gap: 10,
    },
    mealCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      overflow: 'hidden',
    },
    mealHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 10,
      backgroundColor: colors.surfaceElevated,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 8,
    },
    mealHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      flex: 1,
    },
    mealIconBadge: {
      width: 28,
      height: 28,
      borderRadius: 7,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mealTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    mealSubtitle: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
      marginTop: 1,
    },
    mealKcalPill: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    mealKcalText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    mealEntriesList: {
      paddingHorizontal: 12,
    },
    entryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 10,
    },
    entryRowLast: {
      borderBottomWidth: 0,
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
    brandChip: {
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
      maxWidth: 110,
    },
    brandChipText: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    entryServing: {
      fontSize: 11,
      color: colors.textMuted,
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
      fontSize: 11,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    stateCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 26,
      paddingHorizontal: 16,
      alignItems: 'center',
      gap: 6,
    },
    stateTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
      textAlign: 'center',
    },
    stateSub: {
      fontSize: 12,
      color: colors.textMuted,
      textAlign: 'center',
      lineHeight: 17,
    },
    errorCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 22,
      paddingHorizontal: 16,
      alignItems: 'center',
      gap: 8,
    },
    errorIconWrap: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.pastel.roseBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    errorMessage: {
      fontSize: 12,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 17,
    },
    retryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      borderRadius: 7,
      paddingHorizontal: 14,
      paddingVertical: 8,
      marginTop: 4,
    },
    retryBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primaryText,
    },
    errorCardCompact: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 9,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 10,
    },
    errorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      flex: 1,
    },
    errorCompactText: {
      fontSize: 12,
      color: colors.pastel.rose,
      flex: 1,
    },
    retryBtnSmall: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 9,
      paddingVertical: 5,
    },
    retryBtnSmallText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
    },
  });
