import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  LayoutChangeEvent,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, G, Line, Path, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { ThemeColors, useTheme } from '../theme';
import { getWeekdaysShortMonFirst, useI18n } from '../i18n';
import {
  COMPOSER_MIN_TOUCH_TARGET,
  CalorieChart30dData,
  DEFAULT_DAILY_KCAL_TARGET,
  DETAILED_WINDOW_DAYS,
  DaysWindowResult,
  DetailedTopFoodItem,
  MacroArea30dData,
  MealDistribution14dData,
  MicroGaugeData,
  NutritionStore,
  ProteinPerKg30dData,
  ThresholdStatus,
  AdherenceStrip5wData,
  buildDetailedNutritionReport,
  buildSemiCircleArcPath,
  computeCalorieChartGeometry,
  computeDonutSegments,
  computeInitialDetailedChartWidth,
  computeMacroAreaGeometry,
  computeProteinPerKgGeometry,
  formatLocalTimeHM,
  formatUnverifiedDaysSummary,
  getSemiCircleTickLine,
  getTodayDateString,
} from '../services/fatsecret';

export interface DetailedNutritionModalProps {
  visible: boolean;
  onClose: () => void;
  store: NutritionStore;
  endDate: string;
  dailyKcalTarget?: number;
  /** False when the user has not set a calorie target — the target band is hidden. */
  hasKcalTarget?: boolean;
  /** Daily protein target in grams (shown as context when bodyweight is missing). */
  proteinTargetG?: number;
  /** Stored bodyweight in kg; when absent or <= 0, shows a one-line Settings hint. */
  bodyWeightKg?: number;
  /** Navigates directly to Settings (e.g. to enter bodyweight for Protein / kg). */
  onOpenSettings?: () => void;
}

const DEFAULT_CHART_WIDTH = 296;
const CALORIE_CHART_HEIGHT = 172;
const MACRO_CHART_HEIGHT = 152;
const PROTEIN_CHART_HEIGHT = 148;

function formatGram(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function getThresholdColor(status: ThresholdStatus, colors: ThemeColors) {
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

// ============================================================================
// Loading Skeletons (replaces spinners everywhere in the modal)
// ============================================================================

interface SkeletonBlockProps {
  pulse: Animated.Value;
  height: number;
  width?: number | `${number}%`;
  borderRadius?: number;
  color: string;
}

const SkeletonBlock: React.FC<SkeletonBlockProps> = ({
  pulse,
  height,
  width = '100%',
  borderRadius = 6,
  color,
}) => (
  <Animated.View
    style={{
      height,
      width,
      borderRadius,
      backgroundColor: color,
      opacity: pulse,
    }}
  />
);

const DetailedAnalyticsSkeleton: React.FC<{ colors: ThemeColors; styles: ReturnType<typeof createStyles> }> = ({
  colors,
  styles,
}) => {
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.9,
          duration: 750,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.45,
          duration: 750,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <View style={styles.chartsStack}>
      {/* Skeleton 1: 30-day calorie bars */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <SkeletonBlock pulse={pulse} height={14} width="46%" color={colors.surfaceSubtle} />
          <SkeletonBlock pulse={pulse} height={14} width="26%" color={colors.surfaceSubtle} />
        </View>
        <SkeletonBlock pulse={pulse} height={CALORIE_CHART_HEIGHT - 16} color={colors.surfaceSubtle} borderRadius={8} />
      </View>

      {/* Skeleton 2: 100% stacked macro area */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <SkeletonBlock pulse={pulse} height={14} width="42%" color={colors.surfaceSubtle} />
          <SkeletonBlock pulse={pulse} height={14} width="34%" color={colors.surfaceSubtle} />
        </View>
        <SkeletonBlock pulse={pulse} height={MACRO_CHART_HEIGHT - 16} color={colors.surfaceSubtle} borderRadius={8} />
      </View>

      {/* Skeleton 3: Dual compact gauges */}
      <View style={styles.card}>
        <SkeletonBlock pulse={pulse} height={14} width="48%" color={colors.surfaceSubtle} />
        <View style={styles.dualGaugeRow}>
          <View style={styles.gaugeSkeletonBox}>
            <SkeletonBlock pulse={pulse} height={96} color={colors.surfaceSubtle} borderRadius={8} />
          </View>
          <View style={styles.gaugeSkeletonBox}>
            <SkeletonBlock pulse={pulse} height={96} color={colors.surfaceSubtle} borderRadius={8} />
          </View>
        </View>
      </View>

      {/* Skeleton 4: Meal donut */}
      <View style={styles.card}>
        <SkeletonBlock pulse={pulse} height={14} width="44%" color={colors.surfaceSubtle} />
        <View style={styles.donutSkeletonRow}>
          <SkeletonBlock pulse={pulse} height={96} width={96} borderRadius={48} color={colors.surfaceSubtle} />
          <View style={styles.donutSkeletonCol}>
            <SkeletonBlock pulse={pulse} height={16} width="85%" color={colors.surfaceSubtle} />
            <SkeletonBlock pulse={pulse} height={16} width="72%" color={colors.surfaceSubtle} />
            <SkeletonBlock pulse={pulse} height={16} width="60%" color={colors.surfaceSubtle} />
          </View>
        </View>
      </View>

      {/* Skeleton 5: 5-week adherence strip */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <SkeletonBlock pulse={pulse} height={14} width="38%" color={colors.surfaceSubtle} />
          <SkeletonBlock pulse={pulse} height={14} width="22%" color={colors.surfaceSubtle} />
        </View>
        <SkeletonBlock pulse={pulse} height={108} color={colors.surfaceSubtle} borderRadius={8} />
      </View>

      {/* Skeleton 6: Top 8 foods */}
      <View style={styles.card}>
        <SkeletonBlock pulse={pulse} height={14} width="50%" color={colors.surfaceSubtle} />
        <View style={{ gap: 8 }}>
          {Array.from({ length: 5 }).map((_, i) => (
            <SkeletonBlock
              key={`food_sk_${i}`}
              pulse={pulse}
              height={20}
              color={colors.surfaceSubtle}
              borderRadius={5}
            />
          ))}
        </View>
      </View>
    </View>
  );
};

// ============================================================================
// Chart 1: 30-Day Calorie Bars + 7-Day Rolling Line + Target Band (1600 ±150)
// ============================================================================

const CalorieBars30dCard: React.FC<{
  data: CalorieChart30dData;
  width: number;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
  /** False when the user has not set a calorie target — band & judgement are hidden. */
  hasKcalTarget?: boolean;
}> = ({ data, width, colors, styles, hasKcalTarget = true }) => {
  const { pick, locale, language } = useI18n();
  const geom = useMemo(
    () => computeCalorieChartGeometry(data, width, CALORIE_CHART_HEIGHT),
    [data, width, language]
  );

  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{pick('30 Günlük Kalori', '30-Day Calories')}</Text>
          <Text style={styles.cardSubtitle}>
            {hasKcalTarget
              ? pick(
                  `Hedef bant ${data.bandLow}–${data.bandHigh} kcal (${data.target} ±150)`,
                  `Target band ${data.bandLow}–${data.bandHigh} kcal (${data.target} ±150)`
                )
              : pick(
                  'Kalori hedefi belirlenmedi · Ayarlar > Beslenme Hedefleri',
                  'No calorie goal set · Settings > Nutrition Goals'
                )}
          </Text>
        </View>

        <View style={styles.calloutRight}>
          <Text style={[styles.calloutBig, { color: colors.pastel.cyan }]}>
            {data.latestRollingAvg !== null ? `${data.latestRollingAvg}` : '—'}
          </Text>
          <Text style={styles.calloutUnit}>{pick('7g ort. kcal', '7d avg. kcal')}</Text>
        </View>
      </View>

      <Svg width={width} height={CALORIE_CHART_HEIGHT}>
        {/* Horizontal Y gridlines & labels */}
        {geom.yTicks.map(tick => (
          <G key={`yt_${tick.value}`}>
            <Line
              x1={geom.plotLeft}
              y1={tick.y}
              x2={geom.plotLeft + geom.plotWidth}
              y2={tick.y}
              stroke={colors.border}
              strokeWidth={1}
            />
            <SvgText
              x={geom.plotLeft - 5}
              y={tick.y + 3}
              fill={colors.textMuted}
              fontSize={9}
              textAnchor="end"
            >
              {tick.value}
            </SvgText>
          </G>
        ))}

        {/* Target band (1600 ±150) — only when a real target exists */}
        {hasKcalTarget ? (
          <>
            <Rect
              x={geom.plotLeft}
              y={geom.bandY}
              width={geom.plotWidth}
              height={geom.bandHeight}
              fill={colors.pastel.greenBg}
              opacity={0.75}
            />
            <Line
              x1={geom.plotLeft}
              y1={geom.targetY}
              x2={geom.plotLeft + geom.plotWidth}
              y2={geom.targetY}
              stroke={colors.pastel.green}
              strokeWidth={1}
              strokeDasharray="3,3"
              opacity={0.7}
            />
          </>
        ) : null}

        {/* Daily calorie bars */}
        {geom.bars.map(bar => (
          <Rect
            key={`bar_${bar.date}`}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={bar.height}
            rx={1.5}
            fill={
              hasKcalTarget && bar.inTargetBand ? colors.pastel.green : colors.borderDark
            }
            opacity={hasKcalTarget && bar.inTargetBand ? 0.58 : 0.78}
          />
        ))}

        {/* Target band label left-aligned so it never collides with the right-aligned 7g rolling label */}
        {hasKcalTarget
          ? (() => {
          const bandLabel = `${data.target} ±150 kcal`;
          const pillW = Math.max(66, bandLabel.length * 5.1 + 10);
          const pillH = 13;
          const leftEdge = geom.plotLeft + 4;
          const baselineY = Math.max(geom.plotTop + 10, geom.bandY - 4);
          return (
            <G>
              <Rect
                x={leftEdge}
                y={baselineY - 9.5}
                width={pillW}
                height={pillH}
                rx={3}
                fill={colors.surface}
                opacity={0.92}
              />
              <SvgText
                x={leftEdge + 4}
                y={baselineY}
                fill={colors.pastel.green}
                fontSize={8.5}
                fontWeight="700"
                textAnchor="start"
              >
                {bandLabel}
              </SvgText>
            </G>
          );
        })()
          : null}

        {/* 7-day rolling average line */}
        {geom.rollingSegments.map((seg, idx) => (
          <Polyline
            key={`roll_seg_${idx}`}
            points={seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke={colors.pastel.cyan}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}

        {/* Single-point rolling dots */}
        {geom.rollingSingleDots.map((dot, idx) => (
          <Circle
            key={`roll_dot_${idx}`}
            cx={dot.x}
            cy={dot.y}
            r={3.5}
            fill={colors.pastel.cyan}
          />
        ))}

        {/* Highlighted terminal rolling point with direct inline label */}
        {geom.latestRollingPoint ? (
          <G>
            <Circle
              cx={geom.latestRollingPoint.x}
              cy={geom.latestRollingPoint.y}
              r={3.5}
              fill={colors.pastel.cyan}
              stroke={colors.surface}
              strokeWidth={1.5}
            />
            <SvgText
              x={Math.min(
                geom.plotLeft + geom.plotWidth - 2,
                Math.max(geom.plotLeft + 26, geom.latestRollingPoint.x - 4)
              )}
              y={Math.max(geom.plotTop + 10, geom.latestRollingPoint.y - 7)}
              fill={colors.pastel.cyan}
              fontSize={9}
              fontWeight="700"
              textAnchor="end"
            >
              {pick(`7g: ${geom.latestRollingPoint.value}`, `7d: ${geom.latestRollingPoint.value}`)}
            </SvgText>
          </G>
        ) : null}

        {/* Empty state text directly inside chart frame */}
        {data.loggedCount === 0 ? (
          <SvgText
            x={geom.plotLeft + geom.plotWidth / 2}
            y={geom.plotTop + geom.plotHeight / 2 + 3}
            fill={colors.textMuted}
            fontSize={11}
            textAnchor="middle"
          >
            {pick('Son 30 günde kalori kaydı yok', 'No calorie logs in the last 30 days')}
          </SvgText>
        ) : null}

        {/* X-axis date ticks */}
        {geom.xTicks.map((tick, idx) => (
          <SvgText
            key={`xt_${idx}_${tick.label}`}
            x={tick.x}
            y={CALORIE_CHART_HEIGHT - 5}
            fill={colors.textMuted}
            fontSize={9}
            textAnchor={idx === 0 ? 'start' : idx === geom.xTicks.length - 1 ? 'end' : 'middle'}
          >
            {tick.label}
          </SvgText>
        ))}
      </Svg>
    </View>
  );
};

// ============================================================================
// Chart 2: 30-Day 100% Stacked Macro Area (Protein / Carbs / Fat by energy)
// ============================================================================

const MacroArea30dCard: React.FC<{
  data: MacroArea30dData;
  width: number;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ data, width, colors, styles }) => {
  const { pick, locale, language } = useI18n();
  const geom = useMemo(
    () => computeMacroAreaGeometry(data, width, MACRO_CHART_HEIGHT),
    [data, width, language]
  );

  const labelColors: Record<'protein' | 'carbs' | 'fat', string> = {
    protein: colors.pastel.blue,
    carbs: colors.pastel.amber,
    fat: colors.pastel.rose,
  };

  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{pick('Makro Kompozisyonu', 'Macro Composition')}</Text>
          <Text style={styles.cardSubtitle}>
            {pick('Son 30 gün · enerji payı (%100)', 'Last 30 days · energy share (100%)')}
          </Text>
        </View>

        {data.currentSplit.hasData ? (
          <View style={styles.splitCalloutWrap}>
            <Text style={styles.splitCalloutBasis}>{data.currentSplit.basisLabel}</Text>
            <Text style={styles.splitCalloutText}>
              <Text style={{ color: colors.pastel.blue, fontWeight: '800' }}>
                {pick(
                  `P %${Math.round(data.currentSplit.proteinPct)}`,
                  `P ${Math.round(data.currentSplit.proteinPct)}%`
                )}
              </Text>
              {' · '}
              <Text style={{ color: colors.pastel.amber, fontWeight: '800' }}>
                {pick(
                  `K %${Math.round(data.currentSplit.carbsPct)}`,
                  `C ${Math.round(data.currentSplit.carbsPct)}%`
                )}
              </Text>
              {' · '}
              <Text style={{ color: colors.pastel.rose, fontWeight: '800' }}>
                {pick(
                  `Y %${Math.round(data.currentSplit.fatPct)}`,
                  `F ${Math.round(data.currentSplit.fatPct)}%`
                )}
              </Text>
            </Text>
          </View>
        ) : (
          <Text style={styles.emptyInlineHint}>{pick('Veri yok', 'No data')}</Text>
        )}
      </View>

      <Svg width={width} height={MACRO_CHART_HEIGHT}>
        {/* 0%, 50%, 100% guide lines */}
        {[0, 50, 100].map(pct => {
          const y = geom.plotTop + (1 - pct / 100) * geom.plotHeight;
          return (
            <G key={`mp_${pct}`}>
              <Line
                x1={geom.plotLeft}
                y1={y}
                x2={geom.plotLeft + geom.plotWidth}
                y2={y}
                stroke={colors.border}
                strokeWidth={1}
                strokeDasharray={pct === 50 ? '3,3' : undefined}
              />
              <SvgText
                x={geom.plotLeft - 5}
                y={y + 3}
                fill={colors.textMuted}
                fontSize={8.5}
                textAnchor="end"
              >
                {`${pct}%`}
              </SvgText>
            </G>
          );
        })}

        {/* Stacked area runs or single-day stacked columns */}
        {geom.runs.map((run, idx) => {
          if (run.kind === 'single' && run.singleBar) {
            const b = run.singleBar;
            return (
              <G key={`mrun_s_${idx}`}>
                <Rect
                  x={b.x}
                  y={b.fatY}
                  width={b.width}
                  height={b.fatH}
                  fill={colors.pastel.rose}
                  opacity={0.72}
                />
                <Rect
                  x={b.x}
                  y={b.carbsY}
                  width={b.width}
                  height={b.carbsH}
                  fill={colors.pastel.amber}
                  opacity={0.72}
                />
                <Rect
                  x={b.x}
                  y={b.proteinY}
                  width={b.width}
                  height={b.proteinH}
                  fill={colors.pastel.blue}
                  opacity={0.82}
                />
              </G>
            );
          }

          return (
            <G key={`mrun_p_${idx}`}>
              {run.fatPath ? (
                <Path d={run.fatPath} fill={colors.pastel.rose} opacity={0.62} />
              ) : null}
              {run.carbsPath ? (
                <Path d={run.carbsPath} fill={colors.pastel.amber} opacity={0.68} />
              ) : null}
              {run.proteinPath ? (
                <Path d={run.proteinPath} fill={colors.pastel.blue} opacity={0.78} />
              ) : null}
            </G>
          );
        })}

        {/* Direct right-edge series labels explicitly scoped to the last logged day */}
        {geom.directLabels.some(lbl => lbl.visible) ? (
          <SvgText
            x={geom.plotLeft + geom.plotWidth + 6}
            y={Math.max(9, geom.plotTop - 2)}
            fill={colors.textMuted}
            fontSize={8}
            fontWeight="600"
            textAnchor="start"
          >
            {pick('Son gün', 'Last day')}
          </SvgText>
        ) : null}
        {geom.directLabels
          .filter(lbl => lbl.visible)
          .map(lbl => (
            <SvgText
              key={`dl_${lbl.key}`}
              x={lbl.x}
              y={lbl.y + 3}
              fill={labelColors[lbl.key]}
              fontSize={9}
              fontWeight="700"
              textAnchor="start"
            >
              {lbl.text}
            </SvgText>
          ))}

        {/* Empty state */}
        {data.loggedCount === 0 ? (
          <SvgText
            x={geom.plotLeft + geom.plotWidth / 2}
            y={geom.plotTop + geom.plotHeight / 2 + 3}
            fill={colors.textMuted}
            fontSize={11}
            textAnchor="middle"
          >
            {pick('30 günlük makro verisi yok', 'No macro data in the last 30 days')}
          </SvgText>
        ) : null}

        {/* X-axis ticks */}
        {geom.xTicks.map((tick, idx) => (
          <SvgText
            key={`mxt_${idx}_${tick.label}`}
            x={tick.x}
            y={MACRO_CHART_HEIGHT - 5}
            fill={colors.textMuted}
            fontSize={9}
            textAnchor={idx === 0 ? 'start' : idx === geom.xTicks.length - 1 ? 'end' : 'middle'}
          >
            {tick.label}
          </SvgText>
        ))}
      </Svg>
    </View>
  );
};

// ============================================================================
// Chart 3: Protein per kg Bodyweight Line with 1.2 g/kg Threshold
// (Hidden completely by parent when stored bodyweight is absent)
// ============================================================================

const ProteinPerKgCard: React.FC<{
  data: ProteinPerKg30dData;
  width: number;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ data, width, colors, styles }) => {
  const { pick, locale, language } = useI18n();
  const geom = useMemo(
    () => computeProteinPerKgGeometry(data, width, PROTEIN_CHART_HEIGHT),
    [data, width, language]
  );

  const avgToneColor =
    data.avg7dGPerKg === null
      ? colors.textMuted
      : data.avg7dGPerKg >= data.threshold
        ? colors.pastel.green
        : colors.pastel.rose;

  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{pick('Kilo Başına Protein', 'Protein per kg')}</Text>
          <Text style={styles.cardSubtitle}>
            {pick(
              `${formatGram(data.bodyWeightKg)} kg · alt eşik ${data.threshold.toFixed(1)} g/kg`,
              `${formatGram(data.bodyWeightKg)} kg · min threshold ${data.threshold.toFixed(1)} g/kg`
            )}
          </Text>
        </View>

        <View style={styles.calloutRight}>
          <Text style={[styles.calloutBig, { color: avgToneColor }]}>
            {data.avg7dGPerKg !== null ? `${data.avg7dGPerKg.toFixed(2)}` : '—'}
          </Text>
          <Text style={styles.calloutUnit}>{pick('7g ort. g/kg', '7d avg. g/kg')}</Text>
        </View>
      </View>

      <Svg width={width} height={PROTEIN_CHART_HEIGHT}>
        {/* Y gridlines */}
        {geom.yTicks.map((tick, idx) => (
          <G key={`pyt_${idx}_${tick.value}`}>
            <Line
              x1={geom.plotLeft}
              y1={tick.y}
              x2={geom.plotLeft + geom.plotWidth}
              y2={tick.y}
              stroke={tick.value === data.threshold ? colors.pastel.amber : colors.border}
              strokeWidth={tick.value === data.threshold ? 1.25 : 1}
              strokeDasharray={tick.value === data.threshold ? '4,3' : undefined}
            />
            <SvgText
              x={geom.plotLeft - 5}
              y={tick.y + 3}
              fill={tick.value === data.threshold ? colors.pastel.amber : colors.textMuted}
              fontSize={9}
              fontWeight={tick.value === data.threshold ? '700' : '400'}
              textAnchor="end"
            >
              {tick.value.toFixed(1)}
            </SvgText>
          </G>
        ))}

        {/* Direct label on 1.2 g/kg threshold */}
        <SvgText
          x={geom.plotLeft + geom.plotWidth - 2}
          y={Math.max(geom.plotTop + 9, geom.thresholdY - 4)}
          fill={colors.pastel.amber}
          fontSize={8.5}
          fontWeight="700"
          textAnchor="end"
        >
          {pick(`${data.threshold.toFixed(1)} g/kg eşik`, `${data.threshold.toFixed(1)} g/kg min`)}
        </SvgText>

        {/* Line segments */}
        {geom.segments.map((seg, idx) => (
          <Polyline
            key={`pseg_${idx}`}
            points={seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke={colors.pastel.blue}
            strokeWidth={1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}

        {/* Daily dots colored by >= 1.2 g/kg threshold */}
        {geom.dots.map((dot, idx) => (
          <Circle
            key={`pdot_${idx}`}
            cx={dot.x}
            cy={dot.y}
            r={geom.dots.length === 1 ? 4 : 2.6}
            fill={dot.meetsThreshold ? colors.pastel.green : colors.pastel.rose}
          />
        ))}

        {/* Single-point direct label */}
        {geom.dots.length === 1 ? (
          <SvgText
            x={geom.dots[0].x}
            y={Math.max(geom.plotTop + 10, geom.dots[0].y - 8)}
            fill={geom.dots[0].meetsThreshold ? colors.pastel.green : colors.pastel.rose}
            fontSize={9.5}
            fontWeight="700"
            textAnchor="middle"
          >
            {`${geom.dots[0].value.toFixed(2)} g/kg`}
          </SvgText>
        ) : null}

        {/* Empty state */}
        {data.loggedCount === 0 ? (
          <SvgText
            x={geom.plotLeft + geom.plotWidth / 2}
            y={geom.plotTop + geom.plotHeight / 2 + 3}
            fill={colors.textMuted}
            fontSize={11}
            textAnchor="middle"
          >
            {pick('Son 30 günde protein kaydı yok', 'No protein logs in the last 30 days')}
          </SvgText>
        ) : null}

        {/* X-axis ticks */}
        {geom.xTicks.map((tick, idx) => (
          <SvgText
            key={`pxt_${idx}_${tick.label}`}
            x={tick.x}
            y={PROTEIN_CHART_HEIGHT - 5}
            fill={colors.textMuted}
            fontSize={9}
            textAnchor={idx === 0 ? 'start' : idx === geom.xTicks.length - 1 ? 'end' : 'middle'}
          >
            {tick.label}
          </SvgText>
        ))}
      </Svg>
    </View>
  );
};

// ============================================================================
// Chart 4: Fibre & Sodium Compact Gauges (7d avg vs 30 g and 2300 mg)
// ============================================================================

const CompactSemiGauge: React.FC<{
  title: string;
  targetHint: string;
  gauge: MicroGaugeData;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ title, targetHint, gauge, colors, styles }) => {
  const tone = getThresholdColor(gauge.status, colors);
  const svgW = 136;
  const svgH = 82;
  const cx = svgW / 2;
  const cy = 68;
  const radius = 50;

  const trackPath = buildSemiCircleArcPath(cx, cy, radius, 0, 1);
  const fillPath = buildSemiCircleArcPath(cx, cy, radius, 0, gauge.ratio);
  const tick = getSemiCircleTickLine(cx, cy, radius - 7, radius + 7, gauge.targetRatio);

  const formattedVal =
    gauge.avg === null
      ? '—'
      : gauge.unit === 'g'
        ? `${formatGram(gauge.avg)} g`
        : `${Math.round(gauge.avg)} mg`;

  return (
    <View style={styles.gaugeItem}>
      <Text style={styles.gaugeTitle}>{title}</Text>
      <Svg width={svgW} height={svgH}>
        <Path
          d={trackPath}
          stroke={colors.surfaceSubtle}
          strokeWidth={9}
          strokeLinecap="round"
          fill="none"
        />
        {fillPath ? (
          <Path
            d={fillPath}
            stroke={tone.fg}
            strokeWidth={9}
            strokeLinecap="round"
            fill="none"
          />
        ) : null}
        {/* Target tick mark on arc */}
        <Line
          x1={tick.x1}
          y1={tick.y1}
          x2={tick.x2}
          y2={tick.y2}
          stroke={colors.textPrimary}
          strokeWidth={1.75}
          strokeLinecap="round"
        />
        <SvgText
          x={cx}
          y={cy - 10}
          fill={gauge.avg !== null ? colors.textPrimary : colors.textMuted}
          fontSize={15}
          fontWeight="800"
          textAnchor="middle"
        >
          {formattedVal}
        </SvgText>
        <SvgText
          x={cx}
          y={cy + 6}
          fill={colors.textMuted}
          fontSize={9}
          textAnchor="middle"
        >
          {targetHint}
        </SvgText>
      </Svg>

      <View style={[styles.gaugeStatusPill, { backgroundColor: tone.bg }]}>
        <View style={[styles.gaugeStatusDot, { backgroundColor: tone.fg }]} />
        <Text style={[styles.gaugeStatusText, { color: tone.fg }]}>{gauge.statusLabel}</Text>
      </View>
    </View>
  );
};

const MicroGaugesCard: React.FC<{
  fibre: MicroGaugeData;
  sodium: MicroGaugeData;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ fibre, sodium, colors, styles }) => {
  const { pick, locale, language } = useI18n();
  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{pick('Lif ve Sodyum', 'Fiber & Sodium')}</Text>
          <Text style={styles.cardSubtitle}>
            {pick('Son 7 gün ortalaması', 'Last 7-day average')}
          </Text>
        </View>
      </View>

      <View style={styles.dualGaugeRow}>
        <CompactSemiGauge
          title={pick('Lif', 'Fiber')}
          targetHint={pick(`Hedef ≥${fibre.target} g`, `Goal ≥${fibre.target} g`)}
          gauge={fibre}
          colors={colors}
          styles={styles}
        />
        <View style={styles.gaugeDivider} />
        <CompactSemiGauge
          title={pick('Sodyum', 'Sodium')}
          targetHint={pick(`Sınır ≤${sodium.target} mg`, `Limit ≤${sodium.target} mg`)}
          gauge={sodium}
          colors={colors}
          styles={styles}
        />
      </View>
    </View>
  );
};

// ============================================================================
// Chart 5: Meal Distribution Donut for the Last 14 Days (Lunch / Dinner / Snack)
// ============================================================================

const MealDistributionDonutCard: React.FC<{
  data: MealDistribution14dData;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ data, colors, styles }) => {
  const { pick, locale, language } = useI18n();
  const size = 112;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 42;
  const strokeWidth = 13;

  const segments = useMemo(
    () => computeDonutSegments(data.slices, radius),
    [data.slices]
  );

  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{pick('Öğün Dağılımı', 'Meal Distribution')}</Text>
          <Text style={styles.cardSubtitle}>
            {pick('Son 14 gün · kalori payı', 'Last 14 days · calorie share')}
          </Text>
        </View>
        {data.hasData ? (
          <Text style={styles.cardHeaderMeta}>
            {pick(`${data.loggedDays} gün`, `${data.loggedDays}d`)}
          </Text>
        ) : null}
      </View>

      <View style={styles.donutBody}>
        <Svg width={size} height={size}>
          <Circle
            cx={cx}
            cy={cy}
            r={radius}
            stroke={colors.surfaceSubtle}
            strokeWidth={strokeWidth}
            fill="none"
          />
          <G rotation={-90} origin={`${cx}, ${cy}`}>
            {segments.map(seg => (
              <Circle
                key={`donut_${seg.meal}`}
                cx={cx}
                cy={cy}
                r={radius}
                stroke={colors.pastel[seg.accentKey]}
                strokeWidth={strokeWidth}
                strokeDasharray={seg.strokeDasharray}
                strokeDashoffset={seg.strokeDashoffset}
                strokeLinecap="butt"
                fill="none"
              />
            ))}
          </G>
          <SvgText
            x={cx}
            y={cy - 1}
            fill={data.hasData ? colors.textPrimary : colors.textMuted}
            fontSize={16}
            fontWeight="800"
            textAnchor="middle"
          >
            {data.hasData ? `${data.avgDailyKcal}` : '0'}
          </SvgText>
          <SvgText
            x={cx}
            y={cy + 13}
            fill={colors.textMuted}
            fontSize={9}
            textAnchor="middle"
          >
            {pick('kcal/gün', 'kcal/day')}
          </SvgText>
        </Svg>

        <View style={styles.donutDirectList}>
          {data.hasData ? (
            data.slices.map(slice => (
              <View key={`meal_row_${slice.meal}`} style={styles.donutDirectRow}>
                <View
                  style={[
                    styles.donutAccentBar,
                    { backgroundColor: colors.pastel[slice.accentKey] },
                  ]}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.donutMealLabel}>{slice.label}</Text>
                  <Text style={styles.donutMealKcal}>
                    {slice.avgKcalPerLoggedDay} {pick('kcal/gün', 'kcal/day')}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.donutMealPct,
                    { color: colors.pastel[slice.accentKey] },
                  ]}
                >
                  {pick(`%${Math.round(slice.pct)}`, `${Math.round(slice.pct)}%`)}
                </Text>
              </View>
            ))
          ) : (
            <Text style={styles.emptyBlockText}>
              {pick('Son 14 günde öğün kaydı yok.', 'No meal entries in the last 14 days.')}
            </Text>
          )}
        </View>
      </View>
    </View>
  );
};

// ============================================================================
// Chart 6: 5-Week Adherence Strip (1 Cell per Day, Filled / Empty / Unverified)
// ============================================================================

const AdherenceStrip5wCard: React.FC<{
  data: AdherenceStrip5wData;
  width: number;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ data, width, colors, styles }) => {
  const { pick, locale, language } = useI18n();
  const weekdaysShort = useMemo(() => getWeekdaysShortMonFirst(language), [language]);
  const leftLabelW = 42;
  const topHeaderH = 18;
  const cols = 7;
  const rows = data.weekLabels.length;
  const gap = 5;
  const gridW = Math.max(140, width - leftLabelW);
  const cellW = Math.max(14, (gridW - gap * (cols - 1)) / cols);
  const cellH = Math.min(20, Math.max(14, cellW * 0.56));
  const svgH = topHeaderH + rows * cellH + Math.max(0, rows - 1) * gap + 4;
  const nonFutureCount = data.cells.filter(c => !c.isFuture).length;

  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{pick('5 Haftalık Düzen', '5-Week Consistency')}</Text>
          <Text style={styles.cardSubtitle}>
            {data.unverifiedDays > 0
              ? pick(
                  'Yeşil: kayıtlı · Gri: boş · Turuncu (?): bu gün doğrulanamadı',
                  'Green: logged · Gray: empty · Amber (?): unverified day'
                )
              : pick('Kayıtlı günler dolu, boşluklar açık', 'Logged days filled, gaps open')}
          </Text>
        </View>
        <View style={styles.calloutRight}>
          <Text style={[styles.calloutBig, { color: data.loggedDays > 0 ? colors.pastel.green : colors.textMuted }]}>
            {data.loggedDays}/{data.eligibleDays}
          </Text>
          <Text style={styles.calloutUnit}>
            {pick(`gün (%${data.adherencePct})`, `days (${data.adherencePct}%)`)}
          </Text>
        </View>
      </View>

      <Svg width={width} height={svgH}>
        {/* Weekday column headers */}
        {weekdaysShort.map((dayLabel, col) => (
          <SvgText
            key={`wd_${col}`}
            x={leftLabelW + col * (cellW + gap) + cellW / 2}
            y={11}
            fill={colors.textMuted}
            fontSize={9}
            fontWeight="600"
            textAnchor="middle"
          >
            {dayLabel}
          </SvgText>
        ))}

        {/* Week row labels */}
        {data.weekLabels.map((wLabel, row) => (
          <SvgText
            key={`wl_${row}`}
            x={leftLabelW - 6}
            y={topHeaderH + row * (cellH + gap) + cellH / 2 + 3}
            fill={colors.textMuted}
            fontSize={8.5}
            textAnchor="end"
          >
            {wLabel}
          </SvgText>
        ))}

        {/* 35 day cells */}
        {data.cells.map(cell => {
          const x = leftLabelW + cell.col * (cellW + gap);
          const y = topHeaderH + cell.row * (cellH + gap);

          if (cell.isFuture) {
            return (
              <Rect
                key={`cell_${cell.date}`}
                x={x}
                y={y}
                width={cellW}
                height={cellH}
                rx={4}
                fill="none"
                stroke={colors.border}
                strokeWidth={1}
                strokeDasharray="2,2"
                opacity={0.45}
              />
            );
          }

          if (cell.isUnverified) {
            return (
              <G key={`cell_${cell.date}`}>
                <Rect
                  x={x}
                  y={y}
                  width={cellW}
                  height={cellH}
                  rx={4}
                  fill={colors.pastel.amberBg}
                  stroke={colors.pastel.amber}
                  strokeWidth={1.25}
                  strokeDasharray="2,2"
                />
                <SvgText
                  x={x + cellW / 2}
                  y={y + cellH / 2 + 3.2}
                  fill={colors.pastel.amber}
                  fontSize={9}
                  fontWeight="800"
                  textAnchor="middle"
                >
                  ?
                </SvgText>
              </G>
            );
          }

          return (
            <Rect
              key={`cell_${cell.date}`}
              x={x}
              y={y}
              width={cellW}
              height={cellH}
              rx={4}
              fill={cell.isLogged ? colors.pastel.green : colors.surfaceSubtle}
              opacity={cell.isLogged ? 0.85 : 1}
              stroke={cell.isToday ? colors.primary : colors.border}
              strokeWidth={cell.isToday ? 1.5 : 1}
            />
          );
        })}
      </Svg>

      {data.unverifiedDays > 0 ? (
        <Text style={styles.unverifiedCaption}>
          {pick(
            `${formatUnverifiedDaysSummary(nonFutureCount, data.unverifiedDays)} (bu gün doğrulanamadı; düzene dahil edilmedi)`,
            `${formatUnverifiedDaysSummary(nonFutureCount, data.unverifiedDays)} (unverified; excluded from consistency)`
          )}
        </Text>
      ) : null}

      {data.loggedDays === 0 ? (
        <Text style={styles.emptyCaption}>
          {pick('Son 5 haftada kayıtlı gün yok.', 'No logged days in the last 5 weeks.')}
        </Text>
      ) : null}
    </View>
  );
};

// ============================================================================
// Chart 7: Top 8 Foods by Days Eaten, with Average kcal Contribution
// ============================================================================

const TopFoods8Card: React.FC<{
  items: readonly DetailedTopFoodItem[];
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}> = ({ items, colors, styles }) => {
  const { pick, locale, language } = useI18n();
  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>
            {pick('En Sık Yenen 8 Besin', 'Top 8 Most Eaten Foods')}
          </Text>
          <Text style={styles.cardSubtitle}>
            {pick(
              'Son 30 gün · gün sayısı ve ort. kcal katkısı',
              'Last 30 days · days eaten & avg. kcal'
            )}
          </Text>
        </View>
      </View>

      {items.length === 0 ? (
        <Text style={styles.emptyBlockText}>
          {pick('Son 30 günde besin kaydı yok.', 'No food entries in the last 30 days.')}
        </Text>
      ) : (
        <View style={styles.topFoodsList}>
          {items.map((item, idx) => (
            <View key={item.key} style={styles.topFoodItem}>
              <View style={styles.topFoodTopRow}>
                <Text style={styles.topFoodRank}>{idx + 1}.</Text>
                <Text style={styles.topFoodName} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={styles.topFoodMeta}>
                  <Text style={styles.topFoodDays}>
                    {pick(`${item.daysEaten} gün`, `${item.daysEaten}d`)}
                  </Text>
                  {' · '}
                  <Text style={styles.topFoodKcal}>{item.avgKcalPerDayEaten} kcal</Text>
                </Text>
              </View>
              <View style={styles.topFoodBarTrack}>
                <View
                  style={[
                    styles.topFoodBarFill,
                    {
                      width: `${Math.max(4, Math.round(item.barRatio * 100))}%`,
                      backgroundColor: idx < 3 ? colors.pastel.cyan : colors.pastel.blue,
                    },
                  ]}
                />
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
};

// ============================================================================
// Main Full-Screen Modal
// ============================================================================

export const DetailedNutritionModal: React.FC<DetailedNutritionModalProps> = ({
  visible,
  onClose,
  store,
  endDate,
  dailyKcalTarget = DEFAULT_DAILY_KCAL_TARGET,
  hasKcalTarget = true,
  proteinTargetG,
  bodyWeightKg,
  onOpenSettings,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [windowData, setWindowData] = useState<DaysWindowResult | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [chartWidth, setChartWidth] = useState<number>(() =>
    computeInitialDetailedChartWidth(Dimensions.get('window').width, DEFAULT_CHART_WIDTH)
  );
  const reqIdRef = useRef(0);

  const handleChartAreaLayout = useCallback((e: LayoutChangeEvent) => {
    // Measured inside ScrollView content (already excludes scrollContent padding & scrollbar);
    // subtract card horizontal padding (14 * 2) + card border (1 * 2) = 30.
    const measured = Math.floor(e.nativeEvent.layout.width) - 30;
    if (measured > 140 && Math.abs(measured - chartWidth) >= 2) {
      setChartWidth(measured);
    }
  }, [chartWidth]);

  const loadDetailedWindow = useCallback(
    async (mode: 'open' | 'refresh') => {
      const reqId = ++reqIdRef.current;

      if (mode === 'open') {
        const warm = await store.readCachedWindow(endDate, {
          days: DETAILED_WINDOW_DAYS,
        });
        if (reqId !== reqIdRef.current) return;
        if (warm && warm.days.length >= DETAILED_WINDOW_DAYS) {
          setWindowData(warm);
          setIsInitialLoading(false);
        } else {
          if (warm) {
            setWindowData(warm);
          }
          setIsInitialLoading(!warm);
        }
      } else {
        setIsRefreshing(true);
      }

      try {
        const result = await store.getDaysWindow(endDate, {
          days: DETAILED_WINDOW_DAYS,
          forceRefresh: mode === 'refresh',
          includePastDays: mode === 'refresh',
        });
        if (reqId !== reqIdRef.current) return;
        setWindowData(result);
      } finally {
        if (reqId === reqIdRef.current) {
          setIsInitialLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [store, endDate]
  );

  useEffect(() => {
    if (!visible) return;
    loadDetailedWindow('open');
  }, [visible, loadDetailedWindow]);

  const report = useMemo(() => {
    if (!windowData) return null;
    return buildDetailedNutritionReport(windowData.days, endDate, {
      dailyKcalTarget,
      bodyWeightKg,
      failedDates: windowData.failedDates,
      totalDays: windowData.dates.length,
      todayDate: getTodayDateString(),
    });
  }, [windowData, endDate, dailyKcalTarget, bodyWeightKg, language]);

  const unverifiedSummaryText = useMemo(() => {
    if (!report || report.unverifiedDaysCount <= 0) return null;
    return formatUnverifiedDaysSummary(report.totalDays, report.unverifiedDaysCount);
  }, [report, language]);

  const lastSyncedLabel = useMemo(() => {
    if (!windowData?.lastSyncedAt) return null;
    const hm = formatLocalTimeHM(new Date(windowData.lastSyncedAt));
    return pick(`son güncelleme ${hm}`, `updated ${hm}`);
  }, [windowData?.lastSyncedAt, pick]);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.root,
          { paddingTop: Math.max(insets.top, 12) },
        ]}
      >
        {/* Top Bar */}
        <View style={styles.topBar}>
          <View style={{ flex: 1 }}>
            <Text style={styles.modalTitle}>{pick('Detaylı Analiz', 'Detailed Analytics')}</Text>
            <View style={styles.metaRow}>
              <Text style={styles.modalSubtitle}>
                {lastSyncedLabel ??
                  pick(`${endDate} · 30 günlük görünüm`, `${endDate} · 30-day view`)}
              </Text>
              {windowData?.isOffline ? (
                <View style={styles.offlineChip}>
                  <Ionicons
                    name="cloud-offline-outline"
                    size={11}
                    color={colors.pastel.amber}
                  />
                  <Text style={styles.offlineChipText}>
                    {pick('çevrimdışı veri', 'offline data')}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>

          <View style={styles.topBarActions}>
            <TouchableOpacity
              style={styles.iconBtn}
              onPress={() => loadDetailedWindow('refresh')}
              disabled={isRefreshing}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={pick('Detaylı analizi yenile', 'Refresh detailed analytics')}
            >
              <Ionicons
                name="refresh-outline"
                size={18}
                color={isRefreshing ? colors.textMuted : colors.textSecondary}
              />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.iconBtn}
              onPress={onClose}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={pick('Detaylı analizi kapat', 'Close detailed analytics')}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: Math.max(insets.bottom, 24) + 16 },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => loadDetailedWindow('refresh')}
              tintColor={colors.primary}
              colors={[colors.primary]}
              progressBackgroundColor={colors.surfaceElevated}
            />
          }
        >
          <View style={styles.contentMeasureWrap} onLayout={handleChartAreaLayout}>
          {isInitialLoading && !report ? (
            <DetailedAnalyticsSkeleton colors={colors} styles={styles} />
          ) : report ? (
            <View style={styles.chartsStack}>
              {/* Explicit unverified-days banner so failed days are never silently averaged */}
              {unverifiedSummaryText ? (
                <View style={styles.unverifiedBanner} accessibilityRole="alert">
                  <Ionicons
                    name="alert-circle-outline"
                    size={16}
                    color={colors.pastel.amber}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <View style={styles.unverifiedBannerTextCol}>
                    <Text style={styles.unverifiedBannerTitle}>{unverifiedSummaryText}</Text>
                    <Text style={styles.unverifiedBannerBody}>
                      {pick(
                        'Doğrulanamayan günler (bu gün doğrulanamadı) ortalamalara dahil edilmedi. Tekrar denemek için aşağı çekin.',
                        'Unverified days were excluded from averages. Pull down to retry.'
                      )}
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* 1. 30-day calorie bars + 7-day rolling line + target band (1600 ±150) */}
              <CalorieBars30dCard
                data={report.calorie30d}
                width={chartWidth}
                colors={colors}
                styles={styles}
                hasKcalTarget={hasKcalTarget}
              />

              {/* 2. Macro composition over 30 days as 100% stacked areas */}
              <MacroArea30dCard
                data={report.macroArea30d}
                width={chartWidth}
                colors={colors}
                styles={styles}
              />

              {/* 3. Protein per kg bodyweight line (one-line Settings link when bodyweight is missing) */}
              {report.proteinPerKg30d !== null ? (
                <ProteinPerKgCard
                  data={report.proteinPerKg30d}
                  width={chartWidth}
                  colors={colors}
                  styles={styles}
                />
              ) : (
                <TouchableOpacity
                  style={styles.missingWeightHintRow}
                  onPress={onOpenSettings}
                  disabled={!onOpenSettings}
                  activeOpacity={0.75}
                  accessibilityRole={onOpenSettings ? 'button' : 'text'}
                  accessibilityLabel={pick(
                    'Protein bölü kilogram grafiği için vücut ağırlığını Ayarlar ekranından gir',
                    'Enter body weight in Settings to view Protein per kg chart'
                  )}
                  testID="detailed-missing-weight-settings-link"
                >
                  <Ionicons
                    name="scale-outline"
                    size={15}
                    color={colors.textMuted}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <Text style={styles.missingWeightHintText} numberOfLines={1}>
                    {typeof proteinTargetG === 'number' && proteinTargetG > 0
                      ? pick(
                          `Protein/kg için ağırlık gir (hedef ${Math.round(proteinTargetG)} g)`,
                          `Enter weight for protein/kg (goal ${Math.round(proteinTargetG)} g)`
                        )
                      : pick(
                          'Protein / kg grafiği için vücut ağırlığını gir',
                          'Enter body weight for Protein / kg chart'
                        )}
                  </Text>
                  {onOpenSettings ? (
                    <View style={styles.missingWeightSettingsLink}>
                      <Text style={styles.missingWeightSettingsLinkText}>
                        {pick('Ayarlar', 'Settings')}
                      </Text>
                      <Ionicons
                        name="chevron-forward"
                        size={13}
                        color={colors.primary}
                        accessible={false}
                        importantForAccessibility="no"
                      />
                    </View>
                  ) : null}
                </TouchableOpacity>
              )}

              {/* 4. Fibre & Sodium compact gauges (7d avg vs 30 g and 2300 mg) */}
              <MicroGaugesCard
                fibre={report.microGauges7d.fibre}
                sodium={report.microGauges7d.sodium}
                colors={colors}
                styles={styles}
              />

              {/* 5. Meal distribution donut for the last 14 days */}
              <MealDistributionDonutCard
                data={report.mealDistribution14d}
                colors={colors}
                styles={styles}
              />

              {/* 6. 5-week adherence strip */}
              <AdherenceStrip5wCard
                data={report.adherence5w}
                width={chartWidth}
                colors={colors}
                styles={styles}
              />

              {/* 7. Top 8 foods by days eaten with avg kcal contribution */}
              <TopFoods8Card
                items={report.topFoods30d}
                colors={colors}
                styles={styles}
              />
            </View>
          ) : null}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: colors.background,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingBottom: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 10,
    },
    modalTitle: {
      fontSize: 18,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.3,
    },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 7,
      marginTop: 2,
    },
    modalSubtitle: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    offlineChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: colors.pastel.amberBg,
      borderRadius: 5,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    offlineChipText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
    topBarActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    iconBtn: {
      width: COMPOSER_MIN_TOUCH_TARGET,
      height: COMPOSER_MIN_TOUCH_TARGET,
      minWidth: COMPOSER_MIN_TOUCH_TARGET,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      borderRadius: 8,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    missingWeightHintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 8,
    },
    missingWeightHintText: {
      flex: 1,
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    missingWeightSettingsLink: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
    },
    missingWeightSettingsLinkText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primary,
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
    },
    contentMeasureWrap: {
      width: '100%',
    },
    chartsStack: {
      gap: 12,
    },
    unverifiedBanner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      backgroundColor: colors.pastel.amberBg,
      borderWidth: 1,
      borderColor: colors.pastel.amber,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    unverifiedBannerTextCol: {
      flex: 1,
      gap: 2,
    },
    unverifiedBannerTitle: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
    unverifiedBannerBody: {
      fontSize: 11,
      color: colors.textSecondary,
      lineHeight: 16,
    },
    unverifiedCaption: {
      fontSize: 10.5,
      fontWeight: '600',
      color: colors.pastel.amber,
      textAlign: 'center',
    },
    card: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 14,
      gap: 10,
    },
    cardHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 8,
    },
    cardTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    cardSubtitle: {
      fontSize: 11,
      color: colors.textMuted,
      marginTop: 1,
      fontVariant: ['tabular-nums'],
    },
    cardHeaderMeta: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    calloutRight: {
      alignItems: 'flex-end',
    },
    calloutBig: {
      fontSize: 18,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.4,
    },
    calloutUnit: {
      fontSize: 10,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    splitCalloutWrap: {
      alignItems: 'flex-end',
      gap: 1,
    },
    splitCalloutBasis: {
      fontSize: 9.5,
      color: colors.textMuted,
    },
    splitCalloutText: {
      fontSize: 11,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    emptyInlineHint: {
      fontSize: 11,
      color: colors.textMuted,
    },
    emptyBlockText: {
      fontSize: 12,
      color: colors.textMuted,
      paddingVertical: 6,
    },
    emptyCaption: {
      fontSize: 11,
      color: colors.textMuted,
      textAlign: 'center',
    },
    // Gauges
    dualGaugeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-around',
      gap: 8,
    },
    gaugeSkeletonBox: {
      flex: 1,
    },
    gaugeItem: {
      flex: 1,
      alignItems: 'center',
      gap: 4,
    },
    gaugeTitle: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    gaugeDivider: {
      width: 1,
      height: 86,
      backgroundColor: colors.border,
    },
    gaugeStatusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      borderRadius: 5,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    gaugeStatusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    gaugeStatusText: {
      fontSize: 10,
      fontWeight: '700',
    },
    // Donut
    donutBody: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
    },
    donutSkeletonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
    },
    donutSkeletonCol: {
      flex: 1,
      gap: 10,
    },
    donutDirectList: {
      flex: 1,
      gap: 10,
    },
    donutDirectRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    donutAccentBar: {
      width: 3,
      height: 24,
      borderRadius: 2,
    },
    donutMealLabel: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    donutMealKcal: {
      fontSize: 10.5,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    donutMealPct: {
      fontSize: 14,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    // Top 8 Foods
    topFoodsList: {
      gap: 9,
    },
    topFoodItem: {
      gap: 4,
    },
    topFoodTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    topFoodRank: {
      width: 18,
      fontSize: 11,
      fontWeight: '700',
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    topFoodName: {
      flex: 1,
      fontSize: 12,
      fontWeight: '600',
      color: colors.textPrimary,
    },
    topFoodMeta: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    topFoodDays: {
      fontWeight: '700',
      color: colors.textPrimary,
    },
    topFoodKcal: {
      fontWeight: '600',
      color: colors.textSecondary,
    },
    topFoodBarTrack: {
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.surfaceSubtle,
      overflow: 'hidden',
      marginLeft: 24,
    },
    topFoodBarFill: {
      height: '100%',
      borderRadius: 2,
    },
  });
