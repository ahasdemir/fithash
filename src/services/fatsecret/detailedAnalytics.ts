/**
 * Pure aggregation & SVG geometry helpers for the FitHash Detailed Nutrition Analysis modal.
 *
 * All 7 charts are computed deterministically here so every metric, edge case
 * (0 data points, 1 data point, missing bodyweight, partial outages), and SVG
 * coordinate/path calculation can be unit-tested without NaN or rendering.
 */

import { getActiveLocaleTag, pick } from '../../i18n/core';
import { translateMealType } from '../../i18n/domain';
import {
  DEFAULT_DAILY_KCAL_TARGET,
  FIBRE_TARGET_G,
  MIN_PROTEIN_G_PER_KG,
  ROLLING_WINDOW_DAYS,
  SODIUM_TARGET_MG,
  ThresholdStatus,
  computeMacroSplit7d,
  computeMicronutrientThresholds7d,
  computeRollingKcalTrend,
  getLastNDates,
  selectRollingAverageDays,
} from './analytics';
import {
  dateToEpochDay,
  epochDayToDate,
  formatLocalDate,
  formatDayMonthLabel,
  getTodayDateString,
  parseCalendarDateString,
} from './date';
import type { DiaryDay, MealType, WindowDayStatus } from './types';

export const DETAILED_CALORIE_DAYS = 30;
export const DETAILED_MEAL_DIST_DAYS = 14;
export const DETAILED_ADHERENCE_WEEKS = 5;
export const DETAILED_WINDOW_DAYS = 35; // 5 full weeks, feeds 7d, 14d, 30d & 5w strip
export const CALORIE_TARGET_BAND_HALF = 150;
export const DETAILED_TOP_FOODS_LIMIT = 8;
export const FIBRE_GAUGE_MAX_G = 40;
export const SODIUM_GAUGE_MAX_MG = 4000;

export const WEEKDAY_SHORT_TR = ['Pzt', 'Sal', 'Çrş', 'Per', 'Cum', 'Cmt', 'Paz'] as const;
export const WEEKDAY_SHORT_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const getWeekdayShortLabels = (): readonly string[] =>
  pick<readonly string[]>(WEEKDAY_SHORT_TR, WEEKDAY_SHORT_EN);

function isLoggedDay(day: DiaryDay | undefined): day is DiaryDay {
  if (!day) return false;
  if (day.verificationStatus === 'unverified') return false;
  return day.entries.length > 0 || day.totals.calories > 0;
}

function safeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(safeFinite(value) * 10) / 10;
}

function round2(value: number): number {
  return Math.round(safeFinite(value) * 100) / 100;
}

/**
 * Returns 0 = Monday .. 6 = Sunday for a canonical `YYYY-MM-DD` local date.
 * 1970-01-01 was Thursday (index 3 in Mon=0..Sun=6).
 */
export function getMondayBasedWeekday(dateStr: string): number {
  const epoch = dateToEpochDay(dateStr);
  return (((epoch + 3) % 7) + 7) % 7;
}

// ============================================================================
// Chart 1: 30-day calorie bars + 7-day rolling line + target band (1600 ±150)
// ============================================================================

export interface CalorieBarPoint30d {
  date: string;
  shortLabel: string;
  dailyKcal: number | null;
  rollingAvgKcal: number | null;
  inTargetBand: boolean;
}

export interface CalorieChart30dData {
  points: CalorieBarPoint30d[];
  target: number;
  bandLow: number;
  bandHigh: number;
  maxKcal: number;
  loggedCount: number;
  latestRollingAvg: number | null;
  latestDailyKcal: number | null;
}

export interface CalorieChartGeometry {
  plotLeft: number;
  plotTop: number;
  plotWidth: number;
  plotHeight: number;
  bandY: number;
  bandHeight: number;
  targetY: number;
  bars: Array<{
    date: string;
    x: number;
    y: number;
    width: number;
    height: number;
    dailyKcal: number;
    inTargetBand: boolean;
  }>;
  rollingSegments: Array<Array<{ x: number; y: number }>>;
  rollingSingleDots: Array<{ x: number; y: number; value: number }>;
  latestRollingPoint: { x: number; y: number; value: number } | null;
  yTicks: Array<{ value: number; y: number }>;
  xTicks: Array<{ label: string; x: number }>;
}

export function buildCalorieBars30d(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  options: {
    dailyKcalTarget?: number;
    bandHalfWidth?: number;
    days?: number;
    todayDate?: string;
    excludeIncompleteToday?: boolean;
  } = {}
): CalorieChart30dData {
  const canonicalEnd = formatLocalDate(endDate);
  const displayDays = Math.max(1, Math.floor(options.days ?? DETAILED_CALORIE_DAYS));
  const target =
    typeof options.dailyKcalTarget === 'number' &&
    Number.isFinite(options.dailyKcalTarget) &&
    options.dailyKcalTarget > 0
      ? Math.round(options.dailyKcalTarget)
      : DEFAULT_DAILY_KCAL_TARGET;
  const bandHalf =
    typeof options.bandHalfWidth === 'number' &&
    Number.isFinite(options.bandHalfWidth) &&
    options.bandHalfWidth >= 0
      ? Math.round(options.bandHalfWidth)
      : CALORIE_TARGET_BAND_HALF;

  const bandLow = Math.max(0, target - bandHalf);
  const bandHigh = target + bandHalf;
  const excludeToday = options.excludeIncompleteToday !== false;
  const effectiveToday = options.todayDate
    ? formatLocalDate(options.todayDate)
    : getTodayDateString();

  // Include 6 prior warm-up days when available so day 1's 7-day rolling line is smooth.
  const warmupDates = getLastNDates(canonicalEnd, displayDays + ROLLING_WINDOW_DAYS - 1);
  const fullTrend = computeRollingKcalTrend(warmupDates, daysByDate, ROLLING_WINDOW_DAYS, {
    excludeDateFromRolling: excludeToday ? effectiveToday : undefined,
  });
  const visibleTrend = fullTrend.slice(-displayDays);

  let maxObserved = 0;
  let loggedCount = 0;
  let latestRollingAvg: number | null = null;
  let latestDailyKcal: number | null = null;

  const points: CalorieBarPoint30d[] = visibleTrend.map(pt => {
    if (pt.dailyKcal !== null) {
      loggedCount += 1;
      maxObserved = Math.max(maxObserved, pt.dailyKcal);
      latestDailyKcal = pt.dailyKcal;
    }
    if (pt.rollingAvgKcal !== null) {
      maxObserved = Math.max(maxObserved, pt.rollingAvgKcal);
      latestRollingAvg = pt.rollingAvgKcal;
    }
    return {
      date: pt.date,
      shortLabel: formatDayMonthLabel(pt.date),
      dailyKcal: pt.dailyKcal,
      rollingAvgKcal: pt.rollingAvgKcal,
      inTargetBand:
        pt.dailyKcal !== null && pt.dailyKcal >= bandLow && pt.dailyKcal <= bandHigh,
    };
  });

  const rawMax = Math.max(bandHigh + 250, maxObserved * 1.12);
  const maxKcal = Math.max(500, Math.ceil(rawMax / 200) * 200);

  return {
    points,
    target,
    bandLow,
    bandHigh,
    maxKcal,
    loggedCount,
    latestRollingAvg,
    latestDailyKcal,
  };
}

export function computeCalorieChartGeometry(
  data: CalorieChart30dData,
  width: number,
  height: number
): CalorieChartGeometry {
  const safeW = Math.max(120, safeFinite(width, 320));
  const safeH = Math.max(100, safeFinite(height, 168));
  const plotLeft = 36;
  const plotRight = 14;
  const plotTop = 14;
  const plotBottom = 22;
  const plotWidth = Math.max(40, safeW - plotLeft - plotRight);
  const plotHeight = Math.max(40, safeH - plotTop - plotBottom);
  const safeMax = Math.max(1, safeFinite(data.maxKcal, 2200));

  const toY = (val: number) =>
    plotTop + (1 - clamp(safeFinite(val, 0) / safeMax, 0, 1)) * plotHeight;

  const n = Math.max(1, data.points.length);
  const slotW = plotWidth / n;
  const barW = Math.max(2, Math.min(10, slotW * 0.62));
  const slotCenterX = (idx: number) => plotLeft + idx * slotW + slotW / 2;

  const bandTopY = toY(data.bandHigh);
  const bandBottomY = toY(data.bandLow);
  const targetY = toY(data.target);

  const bars: CalorieChartGeometry['bars'] = [];
  const rollingSegments: CalorieChartGeometry['rollingSegments'] = [];
  const rollingSingleDots: CalorieChartGeometry['rollingSingleDots'] = [];
  let currentSeg: Array<{ x: number; y: number; value: number }> = [];
  let latestRollingPoint: { x: number; y: number; value: number } | null = null;

  data.points.forEach((pt, idx) => {
    const cx = slotCenterX(idx);
    if (pt.dailyKcal !== null && pt.dailyKcal > 0) {
      const topY = toY(pt.dailyKcal);
      const barH = Math.max(2, plotTop + plotHeight - topY);
      bars.push({
        date: pt.date,
        x: cx - barW / 2,
        y: topY,
        width: barW,
        height: barH,
        dailyKcal: pt.dailyKcal,
        inTargetBand: pt.inTargetBand,
      });
    }

    if (pt.rollingAvgKcal !== null && Number.isFinite(pt.rollingAvgKcal)) {
      const coord = { x: cx, y: toY(pt.rollingAvgKcal), value: pt.rollingAvgKcal };
      currentSeg.push(coord);
      latestRollingPoint = coord;
    } else if (currentSeg.length > 0) {
      if (currentSeg.length === 1) {
        rollingSingleDots.push(currentSeg[0]);
      } else {
        rollingSegments.push(currentSeg.map(({ x, y }) => ({ x, y })));
      }
      currentSeg = [];
    }
  });

  if (currentSeg.length === 1) {
    rollingSingleDots.push(currentSeg[0]);
  } else if (currentSeg.length >= 2) {
    rollingSegments.push(currentSeg.map(({ x, y }) => ({ x, y })));
  }

  const midVal = Math.round(safeMax / 2 / 100) * 100;
  const yTicks = [
    { value: 0, y: toY(0) },
    { value: midVal, y: toY(midVal) },
    { value: safeMax, y: toY(safeMax) },
  ];

  const xTickIndices =
    data.points.length <= 1
      ? [0]
      : [0, Math.floor((data.points.length - 1) / 2), data.points.length - 1];
  const xTicks = xTickIndices
    .filter(i => i >= 0 && i < data.points.length)
    .map(i => ({
      label: data.points[i].shortLabel,
      x: slotCenterX(i),
    }));

  return {
    plotLeft,
    plotTop,
    plotWidth,
    plotHeight,
    bandY: bandTopY,
    bandHeight: Math.max(1, bandBottomY - bandTopY),
    targetY,
    bars,
    rollingSegments,
    rollingSingleDots,
    latestRollingPoint,
    yTicks,
    xTicks,
  };
}

// ============================================================================
// Chart 2: Macro composition over 30 days as 100% stacked areas
// ============================================================================

export interface MacroDayPoint30d {
  date: string;
  shortLabel: string;
  hasData: boolean;
  proteinPct: number;
  carbsPct: number;
  fatPct: number;
}

export interface MacroArea30dData {
  points: MacroDayPoint30d[];
  loggedCount: number;
  currentSplit: {
    proteinPct: number;
    carbsPct: number;
    fatPct: number;
    avgProteinG: number;
    avgCarbsG: number;
    avgFatG: number;
    hasData: boolean;
    basisLabel: string;
  };
}

export interface MacroAreaRun {
  kind: 'polygon' | 'single';
  proteinPath?: string;
  carbsPath?: string;
  fatPath?: string;
  /** Used when a contiguous logged run has length 1 (e.g. single data point). */
  singleBar?: {
    x: number;
    width: number;
    proteinY: number;
    proteinH: number;
    carbsY: number;
    carbsH: number;
    fatY: number;
    fatH: number;
  };
}

export interface MacroAreaGeometry {
  plotLeft: number;
  plotTop: number;
  plotWidth: number;
  plotHeight: number;
  runs: MacroAreaRun[];
  directLabels: Array<{
    key: 'protein' | 'carbs' | 'fat';
    text: string;
    x: number;
    y: number;
    visible: boolean;
  }>;
  xTicks: Array<{ label: string; x: number }>;
}

export function buildMacroArea30d(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  daysCount: number = DETAILED_CALORIE_DAYS,
  options: { todayDate?: string; excludeIncompleteToday?: boolean } = {}
): MacroArea30dData {
  const canonicalEnd = formatLocalDate(endDate);
  const dates = getLastNDates(canonicalEnd, Math.max(1, Math.floor(daysCount)));

  let loggedCount = 0;
  let lastLoggedDay: DiaryDay | null = null;

  const points: MacroDayPoint30d[] = dates.map(date => {
    const day = daysByDate.get(date);
    if (!isLoggedDay(day)) {
      return {
        date,
        shortLabel: formatDayMonthLabel(date),
        hasData: false,
        proteinPct: 0,
        carbsPct: 0,
        fatPct: 0,
      };
    }

    const pKcal = Math.max(0, safeFinite(day.totals.protein)) * 4;
    const cKcal = Math.max(0, safeFinite(day.totals.carbs)) * 4;
    const fKcal = Math.max(0, safeFinite(day.totals.fat)) * 9;
    const total = pKcal + cKcal + fKcal;

    if (total <= 0) {
      return {
        date,
        shortLabel: formatDayMonthLabel(date),
        hasData: false,
        proteinPct: 0,
        carbsPct: 0,
        fatPct: 0,
      };
    }

    loggedCount += 1;
    lastLoggedDay = day;

    const proteinPct = round1((pKcal / total) * 100);
    const carbsPct = round1((cKcal / total) * 100);
    const fatPct = round1(Math.max(0, 100 - proteinPct - carbsPct));

    return {
      date,
      shortLabel: formatDayMonthLabel(date),
      hasData: true,
      proteinPct,
      carbsPct,
      fatPct,
    };
  });

  // Current split callout: trailing 7d completed average (excluding incomplete today)
  const { days: last7Days } = selectRollingAverageDays(
    dates,
    daysByDate,
    ROLLING_WINDOW_DAYS,
    options
  );
  const split7d = computeMacroSplit7d(last7Days);
  if (split7d.hasData) {
    return {
      points,
      loggedCount,
      currentSplit: {
        proteinPct: split7d.proteinPct,
        carbsPct: split7d.carbsPct,
        fatPct: split7d.fatPct,
        avgProteinG: split7d.avgProteinG,
        avgCarbsG: split7d.avgCarbsG,
        avgFatG: split7d.avgFatG,
        hasData: true,
        basisLabel: pick('7g ort.', '7d avg'),
      },
    };
  }

  if (lastLoggedDay) {
    const splitLast = computeMacroSplit7d([lastLoggedDay]);
    return {
      points,
      loggedCount,
      currentSplit: {
        proteinPct: splitLast.proteinPct,
        carbsPct: splitLast.carbsPct,
        fatPct: splitLast.fatPct,
        avgProteinG: splitLast.avgProteinG,
        avgCarbsG: splitLast.avgCarbsG,
        avgFatG: splitLast.avgFatG,
        hasData: splitLast.hasData,
        basisLabel: pick('Son kayıt', 'Latest'),
      },
    };
  }

  return {
    points,
    loggedCount: 0,
    currentSplit: {
      proteinPct: 0,
      carbsPct: 0,
      fatPct: 0,
      avgProteinG: 0,
      avgCarbsG: 0,
      avgFatG: 0,
      hasData: false,
      basisLabel: pick('7g ort.', '7d avg'),
    },
  };
}

function buildBandPolygonPath(
  topPoints: ReadonlyArray<{ x: number; y: number }>,
  bottomPoints: ReadonlyArray<{ x: number; y: number }>
): string {
  if (topPoints.length < 2 || bottomPoints.length !== topPoints.length) return '';
  const forward = topPoints
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const backward = [...bottomPoints]
    .reverse()
    .map(p => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  return `${forward} ${backward} Z`;
}

export function computeMacroAreaGeometry(
  data: MacroArea30dData,
  width: number,
  height: number
): MacroAreaGeometry {
  const safeW = Math.max(120, safeFinite(width, 320));
  const safeH = Math.max(96, safeFinite(height, 146));
  const plotLeft = 32;
  const plotRight = 54; // room for direct right-side P / K / Y series labels without clipping
  const plotTop = 10;
  const plotBottom = 22;
  const plotWidth = Math.max(40, safeW - plotLeft - plotRight);
  const plotHeight = Math.max(40, safeH - plotTop - plotBottom);

  const n = Math.max(1, data.points.length);
  const denom = Math.max(1, n - 1);
  const toX = (idx: number) =>
    n === 1 ? plotLeft + plotWidth / 2 : plotLeft + (idx / denom) * plotWidth;
  const toY = (pct: number) => plotTop + (1 - clamp(pct, 0, 100) / 100) * plotHeight;
  const bottomY = toY(0);
  const topY = toY(100);

  const runs: MacroAreaRun[] = [];
  let runIndices: number[] = [];
  let lastValidPoint: MacroDayPoint30d | null = null;

  const flushRun = () => {
    if (runIndices.length === 0) return;
    if (runIndices.length === 1) {
      const idx = runIndices[0];
      const pt = data.points[idx];
      const cx = toX(idx);
      const barWidth = Math.max(8, Math.min(18, (plotWidth / Math.max(8, n)) * 0.9));
      const pTop = toY(pt.proteinPct);
      const cTop = toY(pt.proteinPct + pt.carbsPct);
      runs.push({
        kind: 'single',
        singleBar: {
          x: clamp(cx - barWidth / 2, plotLeft, plotLeft + plotWidth - barWidth),
          width: barWidth,
          proteinY: pTop,
          proteinH: Math.max(0, bottomY - pTop),
          carbsY: cTop,
          carbsH: Math.max(0, pTop - cTop),
          fatY: topY,
          fatH: Math.max(0, cTop - topY),
        },
      });
    } else {
      const basePts = runIndices.map(i => ({ x: toX(i), y: bottomY }));
      const pTopPts = runIndices.map(i => ({ x: toX(i), y: toY(data.points[i].proteinPct) }));
      const cTopPts = runIndices.map(i => ({
        x: toX(i),
        y: toY(data.points[i].proteinPct + data.points[i].carbsPct),
      }));
      const fTopPts = runIndices.map(i => ({ x: toX(i), y: topY }));

      runs.push({
        kind: 'polygon',
        proteinPath: buildBandPolygonPath(pTopPts, basePts),
        carbsPath: buildBandPolygonPath(cTopPts, pTopPts),
        fatPath: buildBandPolygonPath(fTopPts, cTopPts),
      });
    }
    runIndices = [];
  };

  data.points.forEach((pt, idx) => {
    if (pt.hasData) {
      runIndices.push(idx);
      lastValidPoint = pt;
    } else {
      flushRun();
    }
  });
  flushRun();

  const labelX = plotLeft + plotWidth + 6;
  const directLabels: MacroAreaGeometry['directLabels'] = [];
  if (lastValidPoint) {
    const pt = lastValidPoint as MacroDayPoint30d;
    const pMid = toY(pt.proteinPct / 2);
    const cMid = toY(pt.proteinPct + pt.carbsPct / 2);
    const fMid = toY(pt.proteinPct + pt.carbsPct + pt.fatPct / 2);
    directLabels.push(
      {
        key: 'protein',
        text: pick(`P %${Math.round(pt.proteinPct)}`, `P ${Math.round(pt.proteinPct)}%`),
        x: labelX,
        y: clamp(pMid, plotTop + 8, bottomY - 4),
        visible: pt.proteinPct >= 6,
      },
      {
        key: 'carbs',
        text: pick(`K %${Math.round(pt.carbsPct)}`, `C ${Math.round(pt.carbsPct)}%`),
        x: labelX,
        y: clamp(cMid, plotTop + 8, bottomY - 4),
        visible: pt.carbsPct >= 6,
      },
      {
        key: 'fat',
        text: pick(`Y %${Math.round(pt.fatPct)}`, `F ${Math.round(pt.fatPct)}%`),
        x: labelX,
        y: clamp(fMid, plotTop + 8, bottomY - 4),
        visible: pt.fatPct >= 6,
      }
    );
  }

  const xTickIndices =
    data.points.length <= 1
      ? [0]
      : [0, Math.floor((data.points.length - 1) / 2), data.points.length - 1];
  const xTicks = xTickIndices
    .filter(i => i >= 0 && i < data.points.length)
    .map(i => ({
      label: data.points[i].shortLabel,
      x: toX(i),
    }));

  return {
    plotLeft,
    plotTop,
    plotWidth,
    plotHeight,
    runs,
    directLabels,
    xTicks,
  };
}

// ============================================================================
// Chart 3: Protein per kg bodyweight line with 1.2 g/kg threshold
// ============================================================================

export interface ProteinPerKgPoint30d {
  date: string;
  shortLabel: string;
  proteinG: number | null;
  gPerKg: number | null;
  meetsThreshold: boolean;
}

export interface ProteinPerKg30dData {
  bodyWeightKg: number;
  threshold: number;
  points: ProteinPerKgPoint30d[];
  loggedCount: number;
  avg7dGPerKg: number | null;
  maxGPerKg: number;
}

export interface ProteinPerKgGeometry {
  plotLeft: number;
  plotTop: number;
  plotWidth: number;
  plotHeight: number;
  thresholdY: number;
  segments: Array<Array<{ x: number; y: number }>>;
  dots: Array<{ x: number; y: number; value: number; meetsThreshold: boolean }>;
  yTicks: Array<{ value: number; y: number }>;
  xTicks: Array<{ label: string; x: number }>;
}

/**
 * Returns `null` when `bodyWeightKg` is absent or invalid so the UI hides Chart 3
 * entirely rather than inventing a weight.
 */
export function buildProteinPerKg30d(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  bodyWeightKg?: number | null,
  options: {
    days?: number;
    threshold?: number;
    todayDate?: string;
    excludeIncompleteToday?: boolean;
  } = {}
): ProteinPerKg30dData | null {
  if (typeof bodyWeightKg !== 'number' || !Number.isFinite(bodyWeightKg) || bodyWeightKg <= 0) {
    return null;
  }

  const canonicalEnd = formatLocalDate(endDate);
  const daysCount = Math.max(1, Math.floor(options.days ?? DETAILED_CALORIE_DAYS));
  const threshold =
    typeof options.threshold === 'number' && Number.isFinite(options.threshold) && options.threshold > 0
      ? options.threshold
      : MIN_PROTEIN_G_PER_KG;

  const dates = getLastNDates(canonicalEnd, daysCount);
  let loggedCount = 0;
  let maxObserved = 0;

  const points: ProteinPerKgPoint30d[] = dates.map(date => {
    const day = daysByDate.get(date);
    if (!isLoggedDay(day)) {
      return {
        date,
        shortLabel: formatDayMonthLabel(date),
        proteinG: null,
        gPerKg: null,
        meetsThreshold: false,
      };
    }

    const proteinG = Math.max(0, safeFinite(day.totals.protein));
    const gPerKg = round2(proteinG / bodyWeightKg);
    loggedCount += 1;
    maxObserved = Math.max(maxObserved, gPerKg);

    return {
      date,
      shortLabel: formatDayMonthLabel(date),
      proteinG: round1(proteinG),
      gPerKg,
      meetsThreshold: gPerKg >= threshold,
    };
  });

  const { datesUsed } = selectRollingAverageDays(
    dates,
    daysByDate,
    ROLLING_WINDOW_DAYS,
    options
  );
  const datesUsedSet = new Set(datesUsed);
  const last7Logged = points
    .filter(p => datesUsedSet.has(p.date))
    .map(p => p.gPerKg)
    .filter((v): v is number => v !== null);
  const avg7dGPerKg =
    last7Logged.length > 0
      ? round2(last7Logged.reduce((acc, v) => acc + v, 0) / last7Logged.length)
      : null;

  const rawMax = Math.max(threshold + 0.8, maxObserved * 1.15, 2.0);
  const maxGPerKg = round1(Math.ceil(rawMax * 2) / 2);

  return {
    bodyWeightKg: round1(bodyWeightKg),
    threshold,
    points,
    loggedCount,
    avg7dGPerKg,
    maxGPerKg,
  };
}

export function computeProteinPerKgGeometry(
  data: ProteinPerKg30dData,
  width: number,
  height: number
): ProteinPerKgGeometry {
  const safeW = Math.max(120, safeFinite(width, 320));
  const safeH = Math.max(96, safeFinite(height, 144));
  const plotLeft = 34;
  const plotRight = 14;
  const plotTop = 14;
  const plotBottom = 22;
  const plotWidth = Math.max(40, safeW - plotLeft - plotRight);
  const plotHeight = Math.max(40, safeH - plotTop - plotBottom);
  const safeMax = Math.max(1.5, safeFinite(data.maxGPerKg, 2.5));

  const n = Math.max(1, data.points.length);
  const denom = Math.max(1, n - 1);
  const toX = (idx: number) =>
    n === 1 ? plotLeft + plotWidth / 2 : plotLeft + (idx / denom) * plotWidth;
  const toY = (val: number) =>
    plotTop + (1 - clamp(safeFinite(val, 0) / safeMax, 0, 1)) * plotHeight;

  const thresholdY = toY(data.threshold);
  const segments: ProteinPerKgGeometry['segments'] = [];
  const dots: ProteinPerKgGeometry['dots'] = [];
  let currentSeg: Array<{ x: number; y: number }> = [];

  data.points.forEach((pt, idx) => {
    if (pt.gPerKg !== null && Number.isFinite(pt.gPerKg)) {
      const coord = { x: toX(idx), y: toY(pt.gPerKg) };
      currentSeg.push(coord);
      dots.push({
        x: coord.x,
        y: coord.y,
        value: pt.gPerKg,
        meetsThreshold: pt.meetsThreshold,
      });
    } else if (currentSeg.length > 0) {
      if (currentSeg.length >= 2) segments.push(currentSeg);
      currentSeg = [];
    }
  });
  if (currentSeg.length >= 2) segments.push(currentSeg);

  const yTicks = [
    { value: 0, y: toY(0) },
    { value: data.threshold, y: thresholdY },
    { value: safeMax, y: toY(safeMax) },
  ];

  const xTickIndices =
    data.points.length <= 1
      ? [0]
      : [0, Math.floor((data.points.length - 1) / 2), data.points.length - 1];
  const xTicks = xTickIndices
    .filter(i => i >= 0 && i < data.points.length)
    .map(i => ({
      label: data.points[i].shortLabel,
      x: toX(i),
    }));

  return {
    plotLeft,
    plotTop,
    plotWidth,
    plotHeight,
    thresholdY,
    segments,
    dots,
    yTicks,
    xTicks,
  };
}

// ============================================================================
// Chart 4: Fibre & Sodium compact gauges (7d avg vs 30 g and 2300 mg)
// ============================================================================

export interface MicroGaugeData {
  avg: number | null;
  target: number;
  maxScale: number;
  ratio: number;
  targetRatio: number;
  unit: 'g' | 'mg';
  status: ThresholdStatus;
  sampleDays: number;
  statusLabel: string;
}

export interface MicroGauges7dData {
  fibre: MicroGaugeData;
  sodium: MicroGaugeData;
}

function getFibreStatusLabel(status: ThresholdStatus): string {
  if (status === 'green') return pick('Hedefte', 'On target');
  if (status === 'amber') return pick('Hedefe yakın', 'Near target');
  if (status === 'red') return pick('Düşük', 'Low');
  return pick('Veri yok', 'No data');
}

function getSodiumStatusLabel(status: ThresholdStatus): string {
  if (status === 'green') return pick('İdeal', 'Ideal');
  if (status === 'amber') return pick('Sınır üstü', 'Above limit');
  if (status === 'red') return pick('Yüksek', 'High');
  return pick('Veri yok', 'No data');
}

export function buildMicroGauges7d(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  options: {
    fibreTargetG?: number;
    sodiumTargetMg?: number;
    todayDate?: string;
    excludeIncompleteToday?: boolean;
  } = {}
): MicroGauges7dData {
  const canonicalEnd = formatLocalDate(endDate);
  // Pull 8 dates so excluding an incomplete today still yields 7 completed days
  const candidateDates = getLastNDates(canonicalEnd, ROLLING_WINDOW_DAYS + 1);
  const { days: days7d } = selectRollingAverageDays(
    candidateDates,
    daysByDate,
    ROLLING_WINDOW_DAYS,
    options
  );

  const fibreTarget = options.fibreTargetG ?? FIBRE_TARGET_G;
  const sodiumTarget = options.sodiumTargetMg ?? SODIUM_TARGET_MG;
  const { fibre7d, sodium7d } = computeMicronutrientThresholds7d(days7d, {
    fibreTargetG: fibreTarget,
    sodiumTargetMg: sodiumTarget,
  });

  const fibreMax = Math.max(FIBRE_GAUGE_MAX_G, Math.ceil(fibreTarget * 1.35));
  const sodiumMax = Math.max(SODIUM_GAUGE_MAX_MG, Math.ceil(sodiumTarget * 1.75));

  return {
    fibre: {
      avg: fibre7d.avg,
      target: fibre7d.target,
      maxScale: fibreMax,
      ratio: fibre7d.avg !== null ? clamp(fibre7d.avg / fibreMax, 0, 1) : 0,
      targetRatio: clamp(fibre7d.target / fibreMax, 0, 1),
      unit: 'g',
      status: fibre7d.status,
      sampleDays: fibre7d.sampleDays,
      statusLabel: getFibreStatusLabel(fibre7d.status),
    },
    sodium: {
      avg: sodium7d.avg,
      target: sodium7d.target,
      maxScale: sodiumMax,
      ratio: sodium7d.avg !== null ? clamp(sodium7d.avg / sodiumMax, 0, 1) : 0,
      targetRatio: clamp(sodium7d.target / sodiumMax, 0, 1),
      unit: 'mg',
      status: sodium7d.status,
      sampleDays: sodium7d.sampleDays,
      statusLabel: getSodiumStatusLabel(sodium7d.status),
    },
  };
}

/**
 * Builds an upper semi-circle SVG arc path (`0` = left, `1` = right).
 * Returns `''` when `endRatio <= startRatio + 0.001` so 0-value gauges never emit NaN.
 */
export function buildSemiCircleArcPath(
  cx: number,
  cy: number,
  radius: number,
  startRatio: number,
  endRatio: number
): string {
  const safeCx = safeFinite(cx, 60);
  const safeCy = safeFinite(cy, 60);
  const safeR = Math.max(4, safeFinite(radius, 44));
  const start = clamp(startRatio, 0, 1);
  const end = clamp(endRatio, 0, 1);
  if (end <= start + 0.001) return '';

  // Map ratio 0 -> PI (left), ratio 1 -> 0 (right) along top semi-circle
  const startAngle = Math.PI * (1 - start);
  const endAngle = Math.PI * (1 - end);

  const x1 = safeCx + safeR * Math.cos(startAngle);
  const y1 = safeCy - safeR * Math.sin(startAngle);
  const x2 = safeCx + safeR * Math.cos(endAngle);
  const y2 = safeCy - safeR * Math.sin(endAngle);

  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${safeR.toFixed(2)} ${safeR.toFixed(2)} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

export function getSemiCircleTickLine(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  ratio: number
): { x1: number; y1: number; x2: number; y2: number } {
  const angle = Math.PI * (1 - clamp(ratio, 0, 1));
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x1: safeFinite(cx + innerR * cos),
    y1: safeFinite(cy - innerR * sin),
    x2: safeFinite(cx + outerR * cos),
    y2: safeFinite(cy - outerR * sin),
  };
}

// ============================================================================
// Chart 5: Meal distribution donut for the last 14 days (lunch / dinner / snack)
// ============================================================================

export type MealDistributionBucket = 'Lunch' | 'Dinner' | 'Other' | 'Breakfast';

export interface MealDistributionSlice {
  meal: MealDistributionBucket;
  label: string;
  accentKey: 'green' | 'blue' | 'lavender' | 'amber';
  totalKcal: number;
  avgKcalPerLoggedDay: number;
  pct: number;
}

export interface MealDistribution14dData {
  slices: MealDistributionSlice[];
  totalKcal: number;
  avgDailyKcal: number;
  loggedDays: number;
  hasData: boolean;
}

export interface DonutRingSegment {
  meal: MealDistributionBucket;
  accentKey: MealDistributionSlice['accentKey'];
  strokeDasharray: string;
  strokeDashoffset: number;
}

export function buildMealDistribution14d(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  daysCount: number = DETAILED_MEAL_DIST_DAYS
): MealDistribution14dData {
  const canonicalEnd = formatLocalDate(endDate);
  const dates = getLastNDates(canonicalEnd, Math.max(1, Math.floor(daysCount)));

  const totals: Record<MealType, number> = {
    Breakfast: 0,
    Lunch: 0,
    Dinner: 0,
    Other: 0,
  };
  let loggedDays = 0;

  for (const d of dates) {
    const day = daysByDate.get(d);
    if (!isLoggedDay(day)) continue;
    loggedDays += 1;
    for (const entry of day.entries) {
      totals[entry.meal] += Math.max(0, safeFinite(entry.calories));
    }
  }

  const grandTotal = totals.Lunch + totals.Dinner + totals.Other + totals.Breakfast;
  const hasData = grandTotal > 0;
  const denomDays = Math.max(1, loggedDays);

  // Canonical two-meal pattern buckets: Öğle / Akşam / Ara Öğün.
  // Kahvaltı is included only when > 0 kcal so two-meal users have zero empty clutter.
  const baseOrder: Array<{
    meal: MealDistributionBucket;
    label: string;
    accentKey: MealDistributionSlice['accentKey'];
  }> = [
    { meal: 'Lunch', label: translateMealType('lunch'), accentKey: 'green' },
    { meal: 'Dinner', label: translateMealType('dinner'), accentKey: 'blue' },
    { meal: 'Other', label: translateMealType('other'), accentKey: 'lavender' },
  ];

  if (totals.Breakfast > 0) {
    baseOrder.push({ meal: 'Breakfast', label: translateMealType('breakfast'), accentKey: 'amber' });
  }

  const slices: MealDistributionSlice[] = baseOrder.map(bucket => {
    const kcal = Math.round(totals[bucket.meal]);
    return {
      meal: bucket.meal,
      label: bucket.label,
      accentKey: bucket.accentKey,
      totalKcal: kcal,
      avgKcalPerLoggedDay: hasData ? Math.round(kcal / denomDays) : 0,
      pct: hasData ? round1((totals[bucket.meal] / grandTotal) * 100) : 0,
    };
  });

  return {
    slices,
    totalKcal: Math.round(grandTotal),
    avgDailyKcal: hasData ? Math.round(grandTotal / denomDays) : 0,
    loggedDays,
    hasData,
  };
}

export function computeDonutSegments(
  slices: readonly MealDistributionSlice[],
  radius: number
): DonutRingSegment[] {
  const safeR = Math.max(8, safeFinite(radius, 42));
  const circumference = 2 * Math.PI * safeR;
  const active = slices.filter(s => s.pct > 0 && Number.isFinite(s.pct));
  if (active.length === 0) return [];

  const gap = active.length > 1 ? 2.5 : 0;
  let offsetAcc = 0;

  return active.map(slice => {
    const rawLen = (clamp(slice.pct, 0, 100) / 100) * circumference;
    const drawLen = Math.max(1, rawLen - gap);
    const segment: DonutRingSegment = {
      meal: slice.meal,
      accentKey: slice.accentKey,
      strokeDasharray: `${drawLen.toFixed(2)} ${circumference.toFixed(2)}`,
      strokeDashoffset: safeFinite(-offsetAcc),
    };
    offsetAcc += rawLen;
    return segment;
  });
}

// ============================================================================
// Chart 6: 5-week adherence strip (1 cell per day, distinguishing unverified days)
// ============================================================================

export interface AdherenceCell {
  date: string;
  row: number; // 0..4 (oldest week -> current week)
  col: number; // 0..6 (Mon -> Sun)
  isLogged: boolean;
  isUnverified: boolean;
  dayStatus: WindowDayStatus | 'future';
  isFuture: boolean;
  isToday: boolean;
  calories: number;
}

export interface AdherenceStrip5wData {
  cells: AdherenceCell[];
  weekLabels: string[];
  loggedDays: number;
  unverifiedDays: number;
  eligibleDays: number;
  adherencePct: number;
}

export function buildAdherenceStrip5w(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  weeks: number = DETAILED_ADHERENCE_WEEKS,
  failedDates: readonly string[] = []
): AdherenceStrip5wData {
  const canonicalEnd = formatLocalDate(endDate);
  const safeWeeks = Math.max(1, Math.floor(weeks));
  const endEpoch = dateToEpochDay(canonicalEnd);
  const endWeekday = getMondayBasedWeekday(canonicalEnd); // 0=Mon .. 6=Sun
  const currentWeekMondayEpoch = endEpoch - endWeekday;
  const startMondayEpoch = currentWeekMondayEpoch - (safeWeeks - 1) * 7;
  const failedSet = new Set(failedDates.map(d => formatLocalDate(d)));

  const cells: AdherenceCell[] = [];
  const weekLabels: string[] = [];
  let loggedDays = 0;
  let unverifiedDays = 0;
  let eligibleDays = 0;

  for (let row = 0; row < safeWeeks; row++) {
    const rowMondayDate = epochDayToDate(startMondayEpoch + row * 7);
    weekLabels.push(formatDayMonthLabel(rowMondayDate));

    for (let col = 0; col < 7; col++) {
      const cellEpoch = startMondayEpoch + row * 7 + col;
      const cellDate = epochDayToDate(cellEpoch);
      const isFuture = cellEpoch > endEpoch;
      const isToday = cellEpoch === endEpoch;
      const day = isFuture ? undefined : daysByDate.get(cellDate);
      const isUnverified =
        !isFuture && (failedSet.has(cellDate) || day?.verificationStatus === 'unverified');
      const logged = !isFuture && !isUnverified && isLoggedDay(day);

      const dayStatus: AdherenceCell['dayStatus'] = isFuture
        ? 'future'
        : isUnverified
          ? 'unverified'
          : logged
            ? 'verified_logged'
            : 'verified_empty';

      if (!isFuture) {
        if (isUnverified) {
          unverifiedDays += 1;
        } else {
          eligibleDays += 1;
          if (logged) loggedDays += 1;
        }
      }

      cells.push({
        date: cellDate,
        row,
        col,
        isLogged: logged,
        isUnverified,
        dayStatus,
        isFuture,
        isToday,
        calories: logged && day ? Math.round(safeFinite(day.totals.calories)) : 0,
      });
    }
  }

  const adherencePct = eligibleDays > 0 ? Math.round((loggedDays / eligibleDays) * 100) : 0;

  return {
    cells,
    weekLabels,
    loggedDays,
    unverifiedDays,
    eligibleDays,
    adherencePct,
  };
}

// ============================================================================
// Chart 7: Top 8 foods by days eaten, with average kcal contribution
// ============================================================================

export interface DetailedTopFoodItem {
  key: string;
  name: string;
  daysEaten: number;
  totalEntries: number;
  /** Average kcal contributed by this food on each day it was eaten. */
  avgKcalPerDayEaten: number;
  totalKcal: number;
  /** Proportional width ratio (0..1) relative to rank #1 food's `daysEaten`. */
  barRatio: number;
}

export function buildTopFoods30d(
  daysByDate: ReadonlyMap<string, DiaryDay>,
  endDate: string,
  options: { days?: number; limit?: number } = {}
): DetailedTopFoodItem[] {
  const canonicalEnd = formatLocalDate(endDate);
  const daysCount = Math.max(1, Math.floor(options.days ?? DETAILED_CALORIE_DAYS));
  const limit = Math.max(0, Math.floor(options.limit ?? DETAILED_TOP_FOODS_LIMIT));
  if (limit === 0) return [];

  const dates = getLastNDates(canonicalEnd, daysCount);
  const acc = new Map<
    string,
    {
      name: string;
      dates: Set<string>;
      totalEntries: number;
      totalKcal: number;
    }
  >();

  for (const d of dates) {
    const day = daysByDate.get(d);
    if (!day || day.verificationStatus === 'unverified') continue;
    for (const entry of day.entries) {
      const cleanName = entry.name.trim();
      if (!cleanName) continue;

      const foodId = entry.foodId?.trim();
      const normalizedName = cleanName.toLocaleLowerCase('tr-TR');
      // Include normalized name alongside foodId so custom branded foods bound to
      // a shared generic FatSecret foodId remain distinct in the 30-day top list.
      const key = foodId
        ? `id:${foodId}:${normalizedName}`
        : `name:${normalizedName}`;
      const kcal = Math.max(0, safeFinite(entry.calories));

      const existing = acc.get(key);
      if (existing) {
        existing.dates.add(day.date);
        existing.totalEntries += 1;
        existing.totalKcal += kcal;
      } else {
        acc.set(key, {
          name: cleanName,
          dates: new Set([day.date]),
          totalEntries: 1,
          totalKcal: kcal,
        });
      }
    }
  }

  const localeTag = getActiveLocaleTag();
  const sorted = Array.from(acc.entries())
    .map(([key, item]) => {
      const daysEaten = item.dates.size;
      return {
        key,
        name: item.name,
        daysEaten,
        totalEntries: item.totalEntries,
        avgKcalPerDayEaten: daysEaten > 0 ? Math.round(item.totalKcal / daysEaten) : 0,
        totalKcal: Math.round(item.totalKcal),
        barRatio: 0,
      };
    })
    .sort((a, b) => {
      if (b.daysEaten !== a.daysEaten) return b.daysEaten - a.daysEaten;
      if (b.totalEntries !== a.totalEntries) return b.totalEntries - a.totalEntries;
      if (b.avgKcalPerDayEaten !== a.avgKcalPerDayEaten) {
        return b.avgKcalPerDayEaten - a.avgKcalPerDayEaten;
      }
      return a.name.localeCompare(b.name, localeTag);
    })
    .slice(0, limit);

  const maxDays = sorted.length > 0 ? sorted[0].daysEaten : 0;
  return sorted.map(item => ({
    ...item,
    barRatio: maxDays > 0 ? clamp(item.daysEaten / maxDays, 0, 1) : 0,
  }));
}

// ============================================================================
// Combined Model Builder
// ============================================================================

export interface DetailedNutritionReport {
  endDate: string;
  totalDays: number;
  failedDates: string[];
  unverifiedDaysCount: number;
  calorie30d: CalorieChart30dData;
  macroArea30d: MacroArea30dData;
  /** `null` when stored bodyweight is absent or invalid — chart must be hidden. */
  proteinPerKg30d: ProteinPerKg30dData | null;
  microGauges7d: MicroGauges7dData;
  mealDistribution14d: MealDistribution14dData;
  adherence5w: AdherenceStrip5wData;
  topFoods30d: DetailedTopFoodItem[];
}

export function buildDetailedNutritionReport(
  days: readonly DiaryDay[],
  endDate: string,
  options: {
    dailyKcalTarget?: number;
    bodyWeightKg?: number | null;
    fibreTargetG?: number;
    sodiumTargetMg?: number;
    failedDates?: readonly string[];
    totalDays?: number;
    todayDate?: string;
    excludeIncompleteToday?: boolean;
  } = {}
): DetailedNutritionReport {
  const canonicalEnd = formatLocalDate(endDate);
  const failedDates = (options.failedDates ?? []).map(d => formatLocalDate(d));
  const failedSet = new Set(failedDates);
  const totalDays = Math.max(1, Math.floor(options.totalDays ?? DETAILED_WINDOW_DAYS));

  const daysByDate = new Map<string, DiaryDay>();
  for (const day of days) {
    if (!failedSet.has(day.date) && day.verificationStatus !== 'unverified') {
      daysByDate.set(day.date, day);
    }
  }

  const rollingOpts = {
    todayDate: options.todayDate,
    excludeIncompleteToday: options.excludeIncompleteToday,
  };

  return {
    endDate: canonicalEnd,
    totalDays,
    failedDates,
    unverifiedDaysCount: failedDates.length,
    calorie30d: buildCalorieBars30d(daysByDate, canonicalEnd, {
      dailyKcalTarget: options.dailyKcalTarget,
      ...rollingOpts,
    }),
    macroArea30d: buildMacroArea30d(daysByDate, canonicalEnd, DETAILED_CALORIE_DAYS, rollingOpts),
    proteinPerKg30d: buildProteinPerKg30d(daysByDate, canonicalEnd, options.bodyWeightKg, rollingOpts),
    microGauges7d: buildMicroGauges7d(daysByDate, canonicalEnd, {
      fibreTargetG: options.fibreTargetG,
      sodiumTargetMg: options.sodiumTargetMg,
      ...rollingOpts,
    }),
    mealDistribution14d: buildMealDistribution14d(daysByDate, canonicalEnd),
    adherence5w: buildAdherenceStrip5w(daysByDate, canonicalEnd, DETAILED_ADHERENCE_WEEKS, failedDates),
    topFoods30d: buildTopFoods30d(daysByDate, canonicalEnd),
  };
}

/**
 * Computes the synchronous initial inner chart width for DetailedNutritionModal
 * from the window width (scroll padding 32 + card padding 28 + 2px border = 62px),
 * eliminating the 296 -> actual width mount-flicker snap on 390px+ screens.
 */
export function computeInitialDetailedChartWidth(
  windowWidth: number,
  fallback = 296
): number {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return fallback;
  const computed = Math.floor(windowWidth) - 62;
  return computed >= 200 ? computed : fallback;
}
