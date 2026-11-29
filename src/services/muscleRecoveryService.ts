import { WorkoutSession, MuscleCategory, SubMuscle, Exercise, WorkoutExercise } from '../types/fitness';
import { getBiomechanicalProfile } from './progressionEngine';
import { parseLocalDateString } from '../utils/exerciseHelpers';
import { INITIAL_EXERCISES } from '../data/exerciseLibrary';
import { normalizeMovementText } from './movementPattern';
import {
  SUB_MUSCLES,
  SUB_MUSCLE_LABELS_TR,
  MUSCLE_GROUP_SUB_MUSCLES,
  SUB_MUSCLE_PARENT_CATEGORY,
  resolveExerciseMuscles,
} from './muscleTaxonomy';

export interface MuscleRecoveryStatus {
  muscleId: MuscleCategory;
  muscleName: string;
  recoveryPercentage: number; // 0 to 100
  hoursSinceTrained: number;
  status: 'FATIGUED' | 'RECOVERING' | 'RECOVERED';
  colorHex: string;
  lastTrainedDateStr?: string;
  accumulatedFatigueMultiplier: number;
  hardSetsInWindow: number;
}

export interface SubMuscleRecoveryStatus {
  subMuscleId: SubMuscle;
  parentCategory: MuscleCategory;
  muscleName: string;
  recoveryPercentage: number; // 0 to 100
  hoursSinceTrained: number;
  status: 'FATIGUED' | 'RECOVERING' | 'RECOVERED';
  colorHex: string;
  lastTrainedDateStr?: string;
  accumulatedFatigueMultiplier: number;
  hardSetsInWindow: number;
}

/**
 * RP Hypertrophy recommended weekly direct working set targets per coarse muscle group.
 */
export const RP_WEEKLY_SET_TARGET: Record<MuscleCategory, number> = {
  Göğüs: 14,
  Sırt: 14,
  Bacak: 14,
  Omuz: 12,
  'Ön Kol': 10,
  'Arka Kol': 10,
  Karın: 10,
  Kardiyo: 3,
};

export const MUSCLE_RECOVERY_CONFIG: Record<
  MuscleCategory,
  {
    displayName: string;
    baseHalfLifeHours: number; // quads/chest/back ~48h, small isolations/biceps ~36h
    iconName: string;
  }
> = {
  Göğüs: { displayName: 'Göğüs', baseHalfLifeHours: 48, iconName: 'body' },
  Sırt: { displayName: 'Sırt', baseHalfLifeHours: 48, iconName: 'shield' },
  Bacak: { displayName: 'Bacak / Kalça', baseHalfLifeHours: 54, iconName: 'walk' },
  Omuz: { displayName: 'Omuz', baseHalfLifeHours: 40, iconName: 'fitness' },
  'Ön Kol': { displayName: 'Ön Kol (Biceps)', baseHalfLifeHours: 36, iconName: 'barbell' },
  'Arka Kol': { displayName: 'Arka Kol (Triceps)', baseHalfLifeHours: 36, iconName: 'flash' },
  Karın: { displayName: 'Karın / Core', baseHalfLifeHours: 32, iconName: 'disc' },
  Kardiyo: { displayName: 'Kardiyo & Kondisyon', baseHalfLifeHours: 24, iconName: 'heart' },
};

const ALL_CATEGORIES: MuscleCategory[] = [
  'Göğüs',
  'Sırt',
  'Bacak',
  'Omuz',
  'Ön Kol',
  'Arka Kol',
  'Karın',
  'Kardiyo',
];

/**
 * Hill-equation recovery calculation:
 * Recovery(t) = 100 / (1 + (t_half / Delta_t)^Hill)
 *
 * Modified Hill Recovery decay:
 * - Delta_t: Elapsed hours since the last completed working set on muscle j
 * - Hill exponent: beta = 2.4 (Sigmoidal biological repair curve)
 * - t_half = baseHalfLife * damageModifier
 *   - damageModifier modulated by:
 *     - Lengthened-bias multiplier (S_i >= 1.25 increases t_half to 60-72h)
 *     - High axial load (A_i >= 2 adds +12h system recovery)
 *     - Soreness rating from RP feedback (soreness=3 adds +16h, soreness=1 reduces by 6h)
 *     - Hard set count in recent window (>5 sets adds compounding fatigue)
 */
export function calculateHillRecoveryPercentage(
  elapsedHours: number,
  effectiveHalfLifeHours: number,
  hillBeta: number = 2.4
): number {
  const safeElapsedHours = Math.max(0, elapsedHours);
  if (safeElapsedHours <= 0) return 0;
  if (safeElapsedHours >= 168) return 100; // 7+ days = full recovery

  // Recovery(t) = 100 / (1 + (t_half / t)^beta)
  // Which is mathematically identical to (t^beta / (t^beta + t_half^beta)) * 100
  const tBeta = Math.pow(safeElapsedHours, hillBeta);
  const halfBeta = Math.pow(Math.max(12, effectiveHalfLifeHours), hillBeta);
  const recovery = (tBeta / (tBeta + halfBeta)) * 100;

  return Math.min(100, Math.max(0, Math.round(recovery)));
}

export function getRecoveryCategoryAndColor(percentage: number): {
  status: 'FATIGUED' | 'RECOVERING' | 'RECOVERED';
  colorHex: string;
} {
  if (percentage <= 40) {
    return {
      status: 'FATIGUED',
      colorHex: '#EF4444', // Coral / Red (Fatigued)
    };
  }
  if (percentage <= 79) {
    return {
      status: 'RECOVERING',
      colorHex: '#F59E0B', // Amber (Recovering)
    };
  }
  return {
    status: 'RECOVERED',
    colorHex: '#10B981', // Emerald Green (Recovered / Ready)
  };
}

interface RecoveryWindowAccumulator {
  latestTimestamp: number;
  latestDateStr?: string;
  hasLengthened: boolean;
  maxAxial: number;
  worstSorenessRating: number | null;
  recentHardSets: number;
}

interface EvaluatedRecoveryCore {
  recoveryPercentage: number;
  hoursSinceTrained: number;
  status: 'FATIGUED' | 'RECOVERING' | 'RECOVERED';
  colorHex: string;
  lastTrainedDateStr?: string;
  accumulatedFatigueMultiplier: number;
  hardSetsInWindow: number;
}

/**
 * Single shared recovery rule used for both coarse categories and individual sub-muscles.
 */
function evaluateRecoveryWindow(
  acc: RecoveryWindowAccumulator,
  baseHalfLifeHours: number,
  nowMs: number
): EvaluatedRecoveryCore {
  if (acc.latestTimestamp === 0) {
    return {
      recoveryPercentage: 100,
      hoursSinceTrained: 168,
      status: 'RECOVERED',
      colorHex: '#10B981',
      accumulatedFatigueMultiplier: 1.0,
      hardSetsInWindow: 0,
    };
  }

  const elapsedHours = Math.max(
    0,
    Math.round(((nowMs - acc.latestTimestamp) / (1000 * 3600)) * 10) / 10
  );

  let effectiveHalfLife = baseHalfLifeHours;

  // 1. Lengthened bias increases half life (e.g. 48h -> 60-72h)
  if (acc.hasLengthened) {
    effectiveHalfLife *= 1.3;
  }

  // 2. High axial loading adds up to +12h system recovery
  if (acc.maxAxial >= 2) {
    effectiveHalfLife += acc.maxAxial === 3 ? 12 : 6;
  }

  // 3. Soreness/fatigue rating modifier
  if (acc.worstSorenessRating === 3) {
    effectiveHalfLife += 16; // Excessive fatigue/DOMS requires prolonged recovery
  } else if (acc.worstSorenessRating === 1) {
    effectiveHalfLife -= 6; // Recovered earlier than baseline
  }

  // 4. Volume penalty: > 5 hard sets in window adds +4% per extra hard set
  if (acc.recentHardSets > 5) {
    effectiveHalfLife *= 1 + (acc.recentHardSets - 5) * 0.04;
  }

  const recoveryPct = calculateHillRecoveryPercentage(elapsedHours, effectiveHalfLife);
  const { status, colorHex } = getRecoveryCategoryAndColor(recoveryPct);

  return {
    recoveryPercentage: recoveryPct,
    hoursSinceTrained: elapsedHours,
    status,
    colorHex,
    lastTrainedDateStr: acc.latestDateStr,
    accumulatedFatigueMultiplier:
      Math.round((effectiveHalfLife / baseHalfLifeHours) * 100) / 100,
    hardSetsInWindow: Math.round(acc.recentHardSets * 100) / 100,
  };
}

function getWorkoutEndMs(w: WorkoutSession): number {
  return (
    w.endTime ||
    (w.startTime
      ? w.startTime + (w.durationSeconds || 3600) * 1000
      : parseLocalDateString(w.date).getTime())
  );
}

interface CatalogIndex {
  byId: Map<string, Exercise>;
  byName: Map<string, Exercise>;
}

function buildCatalogIndex(catalog: readonly Exercise[]): CatalogIndex {
  const byId = new Map<string, Exercise>();
  const byName = new Map<string, Exercise>();
  for (const ex of catalog) {
    byId.set(ex.id, ex);
    const norm = normalizeMovementText(ex.name);
    if (norm && !byName.has(norm)) {
      byName.set(norm, ex);
    }
  }
  return { byId, byName };
}

function resolveWorkoutExerciseMuscles(ex: WorkoutExercise, index: CatalogIndex) {
  const catalogMatch =
    (ex.exerciseId ? index.byId.get(ex.exerciseId) : undefined) ??
    index.byName.get(normalizeMovementText(ex.exerciseName));

  return resolveExerciseMuscles({
    name: ex.exerciseName,
    category: ex.category,
    equipment: ex.equipment,
    targetMuscle: catalogMatch?.targetMuscle,
    primaryMuscles: catalogMatch?.primaryMuscles,
    secondaryMuscles: catalogMatch?.secondaryMuscles,
  });
}

function countCompletedWorkingSets(ex: WorkoutExercise): number {
  if (ex.category === 'Kardiyo') {
    return ex.sets?.some(s => s.completed) ? 1 : 0;
  }
  return ex.sets?.filter(s => s.completed && !s.isWarmup).length ?? 0;
}

/**
 * Pure derivation of effective set counts per SubMuscle from logged workout sessions.
 *
 * Weighting rule:
 * - Primary muscles share a total weight of 1.0 per working set (split evenly across
 *   `primaryMuscles.length`, so an exercise with two primaries splits its sets between
 *   them rather than doubling them).
 * - Each secondary muscle receives weight 0.5 per working set.
 * - Uncompleted sessions, uncompleted sets, and warmup sets are excluded.
 */
export function deriveSubMuscleSetCounts(
  workouts: readonly WorkoutSession[],
  exerciseCatalog: readonly Exercise[] = INITIAL_EXERCISES
): Record<SubMuscle, number> {
  const counts = {} as Record<SubMuscle, number>;
  for (const sub of SUB_MUSCLES) {
    counts[sub] = 0;
  }

  const index = buildCatalogIndex(exerciseCatalog);

  for (const w of workouts) {
    if (w.completed === false) continue;

    for (const ex of w.exercises ?? []) {
      const setCount = countCompletedWorkingSets(ex);
      if (setCount <= 0) continue;

      const { primaryMuscles, secondaryMuscles } = resolveWorkoutExerciseMuscles(ex, index);

      if (primaryMuscles.length > 0) {
        const primaryShare = setCount / primaryMuscles.length;
        for (const m of primaryMuscles) {
          counts[m] += primaryShare;
        }
      }

      for (const m of secondaryMuscles) {
        counts[m] += setCount * 0.5;
      }
    }
  }

  for (const sub of SUB_MUSCLES) {
    counts[sub] = Math.round(counts[sub] * 100) / 100;
  }

  return counts;
}

/**
 * Distributes each coarse MuscleCategory's RP weekly set target across its member
 * SubMuscles, weighted by how many exercises in the catalog target each sub-muscle.
 *
 * Distribution rule:
 * 1. For each sub-muscle in a group, its raw weight is the count of catalog exercises
 *    listing it in `primaryMuscles`. If no exercise lists a sub-muscle as a primary
 *    (e.g. `lower-traps`, `rotator-cuff`), we fall back to `0.5 * secondaryCount` so
 *    stabilizer sub-muscles still receive a positive proportional share. (If every
 *    sub-muscle in a group has weight 0, weights fall back to equal 1s.)
 * 2. When the coarse group target is at least the number of positive-weight sub-muscles
 *    in the group, each active sub-muscle is reserved a 1-set floor and the remaining
 *    sets are allocated proportionally via the largest-remainder (Hamilton) method so
 *    the sub-muscle targets always sum exactly to `RP_WEEKLY_SET_TARGET[category]`.
 */
export function deriveSubMuscleWeeklyTargets(
  exerciseCatalog: readonly Exercise[] = INITIAL_EXERCISES,
  coarseTargets: Record<MuscleCategory, number> = RP_WEEKLY_SET_TARGET
): Record<SubMuscle, number> {
  const primaryCounts = {} as Record<SubMuscle, number>;
  const secondaryCounts = {} as Record<SubMuscle, number>;
  for (const sub of SUB_MUSCLES) {
    primaryCounts[sub] = 0;
    secondaryCounts[sub] = 0;
  }

  for (const ex of exerciseCatalog) {
    const { primaryMuscles, secondaryMuscles } = resolveExerciseMuscles(ex);
    for (const m of primaryMuscles) {
      primaryCounts[m] += 1;
    }
    for (const m of secondaryMuscles) {
      secondaryCounts[m] += 1;
    }
  }

  const targets = {} as Record<SubMuscle, number>;
  for (const sub of SUB_MUSCLES) {
    targets[sub] = 0;
  }

  for (const cat of ALL_CATEGORIES) {
    const subMuscles = MUSCLE_GROUP_SUB_MUSCLES[cat];
    const groupTarget = Math.max(0, Math.round(coarseTargets[cat] ?? 0));

    if (subMuscles.length === 0) continue;
    if (subMuscles.length === 1) {
      targets[subMuscles[0]] = groupTarget;
      continue;
    }

    const rawWeights = subMuscles.map(sub => {
      const p = primaryCounts[sub] ?? 0;
      if (p > 0) return p;
      const s = secondaryCounts[sub] ?? 0;
      return s > 0 ? s * 0.5 : 0;
    });

    const totalRaw = rawWeights.reduce((acc, w) => acc + w, 0);
    const weights = totalRaw > 0 ? rawWeights : subMuscles.map(() => 1);
    const weightSum = weights.reduce((acc, w) => acc + w, 0);

    const activeIndices = weights
      .map((w, idx) => (w > 0 ? idx : -1))
      .filter(idx => idx >= 0);

    const useFloorOne = groupTarget >= activeIndices.length && activeIndices.length > 0;
    const baseAlloc: number[] = subMuscles.map((_, idx) => (useFloorOne && weights[idx] > 0 ? 1 : 0));
    const distributable = groupTarget - baseAlloc.reduce((acc, n) => acc + n, 0);

    const exactExtra = weights.map(w => (distributable * w) / weightSum);
    const floorExtra = exactExtra.map(v => Math.floor(v));
    let remainder = distributable - floorExtra.reduce((acc, n) => acc + n, 0);

    const order = exactExtra
      .map((v, idx) => ({ idx, frac: v - floorExtra[idx], weight: weights[idx] }))
      .sort((a, b) => {
        if (b.frac !== a.frac) return b.frac - a.frac;
        if (b.weight !== a.weight) return b.weight - a.weight;
        return a.idx - b.idx;
      });

    for (let i = 0; i < remainder; i++) {
      floorExtra[order[i % order.length].idx] += 1;
    }

    subMuscles.forEach((sub, idx) => {
      targets[sub] = baseAlloc[idx] + floorExtra[idx];
    });
  }

  return targets;
}

/**
 * Evaluates muscle recovery state at SubMuscle granularity using the exact same
 * Hill-equation recovery rule used per category, with weighted set counts derived
 * from `deriveSubMuscleSetCounts`.
 */
export function calculateAllSubMuscleRecovery(
  workouts: WorkoutSession[],
  nowMs: number = Date.now(),
  exerciseCatalog: readonly Exercise[] = INITIAL_EXERCISES
): Record<SubMuscle, SubMuscleRecoveryStatus> {
  const index = buildCatalogIndex(exerciseCatalog);

  const windowWorkouts = workouts.filter(w => {
    if (w.completed === false) return false;
    const hoursAgo = (nowMs - getWorkoutEndMs(w)) / (1000 * 3600);
    return hoursAgo >= 0 && hoursAgo < 168;
  });

  const windowSetCounts = deriveSubMuscleSetCounts(windowWorkouts, exerciseCatalog);

  const accumulators = {} as Record<SubMuscle, RecoveryWindowAccumulator>;
  for (const sub of SUB_MUSCLES) {
    accumulators[sub] = {
      latestTimestamp: 0,
      latestDateStr: undefined,
      hasLengthened: false,
      maxAxial: 0,
      worstSorenessRating: null,
      recentHardSets: windowSetCounts[sub],
    };
  }

  for (const w of windowWorkouts) {
    const wTime = getWorkoutEndMs(w);

    for (const ex of w.exercises ?? []) {
      const setCount = countCompletedWorkingSets(ex);
      if (setCount <= 0) continue;

      const { primaryMuscles, secondaryMuscles } = resolveWorkoutExerciseMuscles(ex, index);
      const touched = [...primaryMuscles, ...secondaryMuscles];
      if (touched.length === 0) continue;

      const biomech = getBiomechanicalProfile(ex.exerciseName, ex.equipment, ex.category);
      const isLengthened =
        biomech.stimulusMultiplier >= 1.25 || biomech.resistanceProfile === 'LENGTHENED';
      const rating = ex.feedback?.sorenessRating ?? w.sessionFeedback?.effortRating;

      for (const sub of touched) {
        const acc = accumulators[sub];
        if (wTime > acc.latestTimestamp) {
          acc.latestTimestamp = wTime;
          acc.latestDateStr = w.date;
        }
        if (isLengthened) {
          acc.hasLengthened = true;
        }
        if (biomech.axialLoadingIndex > acc.maxAxial) {
          acc.maxAxial = biomech.axialLoadingIndex;
        }
        if (rating !== undefined) {
          acc.worstSorenessRating =
            acc.worstSorenessRating === null ? rating : Math.max(acc.worstSorenessRating, rating);
        }
      }
    }
  }

  const result = {} as Record<SubMuscle, SubMuscleRecoveryStatus>;
  for (const sub of SUB_MUSCLES) {
    const parentCategory = SUB_MUSCLE_PARENT_CATEGORY[sub];
    const baseHalfLifeHours = MUSCLE_RECOVERY_CONFIG[parentCategory].baseHalfLifeHours;
    const core = evaluateRecoveryWindow(accumulators[sub], baseHalfLifeHours, nowMs);

    result[sub] = {
      subMuscleId: sub,
      parentCategory,
      muscleName: SUB_MUSCLE_LABELS_TR[sub],
      ...core,
    };
  }

  return result;
}

/**
 * Summarizes each coarse MuscleCategory by selecting its worst (least recovered)
 * sub-muscle so coarse tiles reflect localized fatigue (e.g. a tired rear delt
 * turns the Omuz tile fatigued even when front/side delts are fresh).
 */
export function summarizeCategoryFromSubMuscles(
  subRecoveryMap: Record<SubMuscle, SubMuscleRecoveryStatus>
): Record<MuscleCategory, MuscleRecoveryStatus> {
  const result = {} as Record<MuscleCategory, MuscleRecoveryStatus>;

  for (const cat of ALL_CATEGORIES) {
    const config = MUSCLE_RECOVERY_CONFIG[cat];
    const members = MUSCLE_GROUP_SUB_MUSCLES[cat];

    let worst: SubMuscleRecoveryStatus | null = null;
    let totalSetsInWindow = 0;

    for (const sub of members) {
      const entry = subRecoveryMap[sub];
      if (!entry) continue;
      totalSetsInWindow += entry.hardSetsInWindow;

      if (
        !worst ||
        entry.recoveryPercentage < worst.recoveryPercentage ||
        (entry.recoveryPercentage === worst.recoveryPercentage &&
          entry.hoursSinceTrained < worst.hoursSinceTrained)
      ) {
        worst = entry;
      }
    }

    if (!worst) {
      result[cat] = {
        muscleId: cat,
        muscleName: config.displayName,
        recoveryPercentage: 100,
        hoursSinceTrained: 168,
        status: 'RECOVERED',
        colorHex: '#10B981',
        accumulatedFatigueMultiplier: 1.0,
        hardSetsInWindow: 0,
      };
    } else {
      result[cat] = {
        muscleId: cat,
        muscleName: config.displayName,
        recoveryPercentage: worst.recoveryPercentage,
        hoursSinceTrained: worst.hoursSinceTrained,
        status: worst.status,
        colorHex: worst.colorHex,
        lastTrainedDateStr: worst.lastTrainedDateStr,
        accumulatedFatigueMultiplier: worst.accumulatedFatigueMultiplier,
        hardSetsInWindow: Math.round(totalSetsInWindow * 100) / 100,
      };
    }
  }

  return result;
}

/**
 * Evaluates muscle recovery state across all categories from historical workouts.
 */
export function calculateAllMuscleRecovery(
  workouts: WorkoutSession[],
  nowMs: number = Date.now()
): Record<MuscleCategory, MuscleRecoveryStatus> {
  const result: Partial<Record<MuscleCategory, MuscleRecoveryStatus>> = {};

  ALL_CATEGORIES.forEach(cat => {
    const config = MUSCLE_RECOVERY_CONFIG[cat];
    const acc: RecoveryWindowAccumulator = {
      latestTimestamp: 0,
      latestDateStr: undefined,
      hasLengthened: false,
      maxAxial: 0,
      worstSorenessRating: null,
      recentHardSets: 0,
    };

    workouts
      .filter(w => w.completed !== false)
      .forEach(w => {
        const wTime = getWorkoutEndMs(w);
        const hoursAgo = (nowMs - wTime) / (1000 * 3600);

        if (hoursAgo >= 0 && hoursAgo < 168) {
          w.exercises?.forEach(ex => {
            if (ex.category === cat) {
              const completedSets = ex.sets?.filter(s => s.completed && !s.isWarmup) || [];
              if (completedSets.length > 0) {
                if (wTime > acc.latestTimestamp) {
                  acc.latestTimestamp = wTime;
                  acc.latestDateStr = w.date;
                }
                acc.recentHardSets += completedSets.length;

                const biomech = getBiomechanicalProfile(ex.exerciseName, ex.equipment, ex.category);
                if (
                  biomech.stimulusMultiplier >= 1.25 ||
                  biomech.resistanceProfile === 'LENGTHENED'
                ) {
                  acc.hasLengthened = true;
                }
                if (biomech.axialLoadingIndex > acc.maxAxial) {
                  acc.maxAxial = biomech.axialLoadingIndex;
                }

                const rating = ex.feedback?.sorenessRating ?? w.sessionFeedback?.effortRating;
                if (rating !== undefined) {
                  acc.worstSorenessRating =
                    acc.worstSorenessRating === null
                      ? rating
                      : Math.max(acc.worstSorenessRating, rating);
                }
              }
            }
          });
        }
      });

    const core = evaluateRecoveryWindow(acc, config.baseHalfLifeHours, nowMs);
    result[cat] = {
      muscleId: cat,
      muscleName: config.displayName,
      ...core,
    };
  });

  return result as Record<MuscleCategory, MuscleRecoveryStatus>;
}
