import { describe, it, expect } from 'vitest';
import {
  buildDetailedNutritionReport,
  buildSemiCircleArcPath,
  computeCalorieChartGeometry,
  computeDonutSegments,
  computeMacroAreaGeometry,
  computeProteinPerKgGeometry,
  getSemiCircleTickLine,
} from '../src/services/fatsecret/detailedAnalytics';
import { dateToEpochDay } from '../src/services/fatsecret/date';
import { getLastNDates } from '../src/services/fatsecret/analytics';
import type { DiaryDay, DiaryEntry } from '../src/services/fatsecret/types';

function makeEntry(overrides: Partial<DiaryEntry> = {}): DiaryEntry {
  return {
    entryId: overrides.entryId ?? 'e1',
    foodId: overrides.foodId ?? 'f1',
    name: overrides.name ?? 'Tavuk Göğsü',
    meal: overrides.meal ?? 'Lunch',
    servingDescription: overrides.servingDescription ?? '200 g',
    numberOfUnits: overrides.numberOfUnits ?? 200,
    calories: overrides.calories ?? 330,
    protein: overrides.protein ?? 62,
    carbs: overrides.carbs ?? 0,
    fat: overrides.fat ?? 7,
    ...(overrides.fiber !== undefined ? { fiber: overrides.fiber } : {}),
    ...(overrides.sodium !== undefined ? { sodium: overrides.sodium } : {}),
  };
}

function makeDay(date: string, entries: DiaryEntry[]): DiaryDay {
  const meals: DiaryDay['meals'] = {
    Breakfast: [],
    Lunch: [],
    Dinner: [],
    Other: [],
  };
  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  for (const e of entries) {
    meals[e.meal].push(e);
    calories += e.calories;
    protein += e.protein;
    carbs += e.carbs;
    fat += e.fat;
  }

  return {
    date,
    epochDay: dateToEpochDay(date),
    entries,
    meals,
    totals: {
      calories: Math.round(calories),
      protein: Math.round(protein * 10) / 10,
      carbs: Math.round(carbs * 10) / 10,
      fat: Math.round(fat * 10) / 10,
    },
  };
}

function assertNoNaNDeep(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} should be finite, got ${value}`).toBe(true);
    return;
  }
  if (typeof value === 'string') {
    expect(value.includes('NaN'), `${path} string contains NaN: "${value}"`).toBe(false);
    expect(value.includes('Infinity'), `${path} string contains Infinity: "${value}"`).toBe(false);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoNaNDeep(item, `${path}[${idx}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoNaNDeep(v, `${path}.${k}`);
    }
  }
}

describe('detailedAnalytics — zero data & single data point NaN safety', () => {
  const END_DATE = '2026-11-28';

  it('renders all 7 charts cleanly with zero data points and produces no NaN/Infinity', () => {
    const report = buildDetailedNutritionReport([], END_DATE, { bodyWeightKg: 80 });

    expect(report.calorie30d.loggedCount).toBe(0);
    expect(report.calorie30d.latestRollingAvg).toBeNull();
    expect(report.calorie30d.bandLow).toBe(1450);
    expect(report.calorie30d.bandHigh).toBe(1750);

    expect(report.macroArea30d.loggedCount).toBe(0);
    expect(report.macroArea30d.currentSplit.hasData).toBe(false);

    expect(report.proteinPerKg30d?.loggedCount).toBe(0);
    expect(report.proteinPerKg30d?.avg7dGPerKg).toBeNull();

    expect(report.microGauges7d.fibre.avg).toBeNull();
    expect(report.microGauges7d.fibre.status).toBe('none');
    expect(report.microGauges7d.fibre.ratio).toBe(0);
    expect(report.microGauges7d.sodium.avg).toBeNull();
    expect(report.microGauges7d.sodium.status).toBe('none');
    expect(report.microGauges7d.sodium.ratio).toBe(0);

    expect(report.mealDistribution14d.hasData).toBe(false);
    expect(report.mealDistribution14d.slices.map(s => s.meal)).toEqual(['Lunch', 'Dinner', 'Other']);

    expect(report.adherence5w.loggedDays).toBe(0);
    expect(report.adherence5w.adherencePct).toBe(0);
    expect(report.adherence5w.cells).toHaveLength(35);

    expect(report.topFoods30d).toEqual([]);

    // Exercise every SVG geometry generator with zero data
    const calGeom = computeCalorieChartGeometry(report.calorie30d, 320, 172);
    const macroGeom = computeMacroAreaGeometry(report.macroArea30d, 320, 152);
    const protGeom = computeProteinPerKgGeometry(report.proteinPerKg30d!, 320, 148);
    const fibreArc = buildSemiCircleArcPath(68, 68, 50, 0, report.microGauges7d.fibre.ratio);
    const trackArc = buildSemiCircleArcPath(68, 68, 50, 0, 1);
    const tick = getSemiCircleTickLine(68, 68, 43, 57, report.microGauges7d.fibre.targetRatio);
    const donutSegs = computeDonutSegments(report.mealDistribution14d.slices, 42);

    expect(calGeom.bars).toHaveLength(0);
    expect(macroGeom.runs).toHaveLength(0);
    expect(protGeom.dots).toHaveLength(0);
    expect(fibreArc).toBe('');
    expect(trackArc.length).toBeGreaterThan(0);
    expect(donutSegs).toHaveLength(0);

    assertNoNaNDeep({ report, calGeom, macroGeom, protGeom, fibreArc, trackArc, tick, donutSegs });
  });

  it('renders all 7 charts cleanly with exactly ONE data point and produces no NaN/Infinity', () => {
    const singleDay = makeDay(END_DATE, [
      makeEntry({
        entryId: 'only_1',
        foodId: 'chicken_1',
        name: 'Tavuk Göğsü',
        meal: 'Lunch',
        calories: 1620,
        protein: 120,
        carbs: 150,
        fat: 60,
        fiber: 24,
        sodium: 2600,
      }),
    ]);

    const report = buildDetailedNutritionReport([singleDay], END_DATE, { bodyWeightKg: 80 });

    expect(report.calorie30d.loggedCount).toBe(1);
    expect(report.calorie30d.latestRollingAvg).toBe(1620);

    expect(report.macroArea30d.loggedCount).toBe(1);
    expect(report.macroArea30d.currentSplit.hasData).toBe(true);

    // 120 g / 80 kg = 1.5 g/kg
    expect(report.proteinPerKg30d?.loggedCount).toBe(1);
    expect(report.proteinPerKg30d?.avg7dGPerKg).toBe(1.5);

    expect(report.microGauges7d.fibre.status).toBe('amber');
    expect(report.microGauges7d.sodium.status).toBe('amber');

    expect(report.mealDistribution14d.hasData).toBe(true);
    expect(report.mealDistribution14d.slices[0].pct).toBe(100);

    expect(report.adherence5w.loggedDays).toBe(1);
    expect(report.topFoods30d).toHaveLength(1);
    expect(report.topFoods30d[0]).toMatchObject({
      name: 'Tavuk Göğsü',
      daysEaten: 1,
      avgKcalPerDayEaten: 1620,
      barRatio: 1,
    });

    const calGeom = computeCalorieChartGeometry(report.calorie30d, 320, 172);
    const macroGeom = computeMacroAreaGeometry(report.macroArea30d, 320, 152);
    const protGeom = computeProteinPerKgGeometry(report.proteinPerKg30d!, 320, 148);
    const fibreArc = buildSemiCircleArcPath(68, 68, 50, 0, report.microGauges7d.fibre.ratio);
    const sodiumArc = buildSemiCircleArcPath(68, 68, 50, 0, report.microGauges7d.sodium.ratio);
    const donutSegs = computeDonutSegments(report.mealDistribution14d.slices, 42);

    expect(calGeom.bars).toHaveLength(1);
    expect(calGeom.rollingSingleDots).toHaveLength(1);
    expect(macroGeom.runs).toHaveLength(1);
    expect(macroGeom.runs[0].kind).toBe('single');
    expect(protGeom.dots).toHaveLength(1);
    expect(fibreArc.length).toBeGreaterThan(0);
    expect(sodiumArc.length).toBeGreaterThan(0);
    expect(donutSegs).toHaveLength(1);

    assertNoNaNDeep({
      report,
      calGeom,
      macroGeom,
      protGeom,
      fibreArc,
      sodiumArc,
      donutSegs,
    });
  });

  it('hides Chart 3 (protein/kg) completely when stored bodyweight is absent or invalid', () => {
    const day = makeDay(END_DATE, [makeEntry({ protein: 110, calories: 1500 })]);

    expect(buildDetailedNutritionReport([day], END_DATE).proteinPerKg30d).toBeNull();
    expect(buildDetailedNutritionReport([day], END_DATE, { bodyWeightKg: undefined }).proteinPerKg30d).toBeNull();
    expect(buildDetailedNutritionReport([day], END_DATE, { bodyWeightKg: 0 }).proteinPerKg30d).toBeNull();
    expect(buildDetailedNutritionReport([day], END_DATE, { bodyWeightKg: -70 }).proteinPerKg30d).toBeNull();
    expect(buildDetailedNutritionReport([day], END_DATE, { bodyWeightKg: Number.NaN }).proteinPerKg30d).toBeNull();
  });
});

describe('detailedAnalytics — multi-day calculations for all 7 charts', () => {
  const END_DATE = '2026-11-28';

  it('computes 30d bars/rolling, 100% stacked macro polygons, fibre/sodium red/amber states, 14d two-meal donut, 5w adherence, and top 8 foods with avg kcal', () => {
    const dates35 = getLastNDates(END_DATE, 35);
    const foodCatalog = [
      { id: 'f1', name: 'Tavuk Göğsü', kcal: 330, p: 62, c: 0, f: 7 },
      { id: 'f2', name: 'Pirinç Pilavı', kcal: 260, p: 5, c: 55, f: 2 },
      { id: 'f3', name: 'Süzme Yoğurt', kcal: 180, p: 16, c: 8, f: 9 },
      { id: 'f4', name: 'Yumurta', kcal: 210, p: 18, c: 2, f: 14 },
      { id: 'f5', name: 'Zeytinyağı', kcal: 120, p: 0, c: 0, f: 13.5 },
      { id: 'f6', name: 'Yulaf Ezmesi', kcal: 300, p: 11, c: 52, f: 5 },
      { id: 'f7', name: 'Muz', kcal: 105, p: 1.3, c: 27, f: 0.4 },
      { id: 'f8', name: 'Ceviz', kcal: 185, p: 4.3, c: 3.9, f: 18.5 },
      { id: 'f9', name: 'Badem', kcal: 160, p: 6, c: 6, f: 14 },
    ];

    // Log 28 of the 35 days (leave gaps on every 5th day)
    const days: DiaryDay[] = [];
    dates35.forEach((d, idx) => {
      if (idx % 5 === 0) return; // visible adherence gap

      const entries: DiaryEntry[] = [
        makeEntry({
          entryId: `${d}_lunch`,
          foodId: foodCatalog[0].id,
          name: foodCatalog[0].name,
          meal: 'Lunch',
          calories: 660,
          protein: 65,
          carbs: 60,
          fat: 18,
          fiber: 8,
          sodium: 1800,
        }),
        makeEntry({
          entryId: `${d}_dinner`,
          foodId: foodCatalog[1].id,
          name: foodCatalog[1].name,
          meal: 'Dinner',
          calories: 780,
          protein: 45,
          carbs: 85,
          fat: 28,
          fiber: 7,
          sodium: 1500,
        }),
        makeEntry({
          entryId: `${d}_snack`,
          foodId: foodCatalog[2 + (idx % 7)].id,
          name: foodCatalog[2 + (idx % 7)].name,
          meal: 'Other',
          calories: 160,
          protein: 10,
          carbs: 15,
          fat: 6,
          fiber: 2,
          sodium: 200,
        }),
      ];
      days.push(makeDay(d, entries));
    });

    const report = buildDetailedNutritionReport(days, END_DATE, { bodyWeightKg: 80 });

    // 1. 30-day calories: 1600 kcal/day -> inside 1450..1750 band
    expect(report.calorie30d.points).toHaveLength(30);
    expect(report.calorie30d.latestRollingAvg).toBe(1600);
    expect(report.calorie30d.points.filter(p => p.inTargetBand).length).toBeGreaterThan(20);

    // 2. Macro area polygons: 100% stacked
    const macroGeom = computeMacroAreaGeometry(report.macroArea30d, 320, 152);
    expect(macroGeom.runs.some(r => r.kind === 'polygon')).toBe(true);
    expect(
      Math.round(
        report.macroArea30d.currentSplit.proteinPct +
          report.macroArea30d.currentSplit.carbsPct +
          report.macroArea30d.currentSplit.fatPct
      )
    ).toBe(100);

    // 3. Protein per kg: 120g / 80kg = 1.5 g/kg >= 1.2
    expect(report.proteinPerKg30d?.avg7dGPerKg).toBe(1.5);

    // 4. Fibre (17g < 20 -> red) & Sodium (3500mg > 3000 -> red)
    expect(report.microGauges7d.fibre.avg).toBe(17);
    expect(report.microGauges7d.fibre.status).toBe('red');
    expect(report.microGauges7d.sodium.avg).toBe(3500);
    expect(report.microGauges7d.sodium.status).toBe('red');

    // 5. Meal distribution 14d: two-meal pattern (Lunch / Dinner / Other; no Breakfast clutter)
    expect(report.mealDistribution14d.slices.map(s => s.meal)).toEqual(['Lunch', 'Dinner', 'Other']);
    expect(report.mealDistribution14d.avgDailyKcal).toBe(1600);
    const dinnerSlice = report.mealDistribution14d.slices.find(s => s.meal === 'Dinner');
    expect(dinnerSlice?.avgKcalPerLoggedDay).toBe(780);

    // 6. 5-week adherence strip: 35 cells with visible gaps
    expect(report.adherence5w.cells).toHaveLength(35);
    expect(report.adherence5w.loggedDays).toBeGreaterThan(20);
    expect(report.adherence5w.loggedDays).toBeLessThan(report.adherence5w.eligibleDays);

    // 7. Top 8 foods capped at 8 with avg kcal contribution
    expect(report.topFoods30d).toHaveLength(8);
    expect(report.topFoods30d[0]).toMatchObject({
      name: 'Pirinç Pilavı', // ties with Tavuk Göğsü on daysEaten/entries, higher avgKcal (780 > 660)
      avgKcalPerDayEaten: 780,
      barRatio: 1,
    });
    expect(report.topFoods30d[1]).toMatchObject({
      name: 'Tavuk Göğsü',
      avgKcalPerDayEaten: 660,
      barRatio: 1,
    });

    assertNoNaNDeep({ report, macroGeom });
  });

  it('keeps right-edge macro series labels and calorie target-band geometry within container bounds at mobile and desktop widths', () => {
    const day = makeDay(END_DATE, [
      makeEntry({
        entryId: 'bounds_1',
        calories: 1620,
        protein: 93,
        carbs: 190,
        fat: 54,
      }),
    ]);
    const report = buildDetailedNutritionReport([day], END_DATE, { bodyWeightKg: 80 });

    for (const width of [296, 360, 1793]) {
      const macroGeom = computeMacroAreaGeometry(report.macroArea30d, width, 152);
      const visibleLabels = macroGeom.directLabels.filter(l => l.visible);
      expect(visibleLabels).toHaveLength(3);
      for (const lbl of visibleLabels) {
        // Reserve at least 44px inside the SVG right edge so labels like "P %100" / "K %47" never clip
        expect(lbl.x).toBeGreaterThan(macroGeom.plotLeft + macroGeom.plotWidth);
        expect(width - lbl.x).toBeGreaterThanOrEqual(44);
      }

      const calGeom = computeCalorieChartGeometry(report.calorie30d, width, 172);
      expect(width - (calGeom.plotLeft + calGeom.plotWidth)).toBeGreaterThanOrEqual(14);
    }
  });
});
