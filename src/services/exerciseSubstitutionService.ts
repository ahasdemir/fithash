import { Exercise, MuscleCategory, EquipmentType } from '../types/fitness';
import { getBiomechanicalProfile, calculateAutoregulatedE1RM } from './progressionEngine';
import {
  MovementPattern,
  PatternRelation,
  MOVEMENT_PATTERN_LABELS_TR,
  classifyMovementPattern,
  getPatternRelation,
  extractPrimeMovers,
  extractMuscleSubRegions,
  normalizeMovementText,
} from './movementPattern';

export interface ExerciseSubstitutionCandidate {
  exercise: Exercise;
  matchScore: number; // 0 - 100
  matchReason: string;
  recommendedStartingWeight: number; // in kg (0 when movement pattern does not match)
  stretchBiasScore: number;
  axialRating: 0 | 1 | 2 | 3;
  resistanceProfile: 'LENGTHENED' | 'UNIFORM' | 'SHORTENED';
  movementPattern: MovementPattern;
  patternMatch: PatternRelation;
  isLessSuitable: boolean;
}

const WEIGHT_PATTERN = 30;
const WEIGHT_PRIME_MOVER = 20;
const WEIGHT_RESISTANCE_PROFILE = 15;
const WEIGHT_EQUIPMENT = 10;
const WEIGHT_AXIAL = 10;
const MAX_RAW_SCORE =
  WEIGHT_PATTERN +
  WEIGHT_PRIME_MOVER +
  WEIGHT_RESISTANCE_PROFILE +
  WEIGHT_EQUIPMENT +
  WEIGHT_AXIAL;

const CAP_PATTERN_MISMATCH = 35;
const CAP_PRIME_MOVER_MISMATCH = 45;
const CAP_PATTERN_RELATED = 60;

const PATTERN_SORT_PRIORITY: Record<PatternRelation, number> = {
  EXACT: 2,
  RELATED: 1,
  MISMATCH: 0,
};

function intersectSets<T>(a: Set<T>, b: Set<T>): Set<T> {
  const result = new Set<T>();
  for (const item of a) {
    if (b.has(item)) {
      result.add(item);
    }
  }
  return result;
}

/**
 * Biomechanical Exercise Substitution Engine:
 * Classifies movement pattern + prime movers first as hard gates, then scores from 0:
 * - Movement pattern: 30 pts (hard gate: mismatch capped at 35 & moved to "Daha az uygun"; related capped at 60)
 * - Prime mover overlap: 20 pts (hard gate: no intersection capped at 45)
 * - Resistance profile: 15 pts
 * - Equipment match: 10 pts
 * - Axial fatigue loading: 10 pts
 * e1RM / starting weight carry-over is enabled ONLY on exact pattern match.
 */
export function getExerciseSubstitutes(
  sourceExercise: {
    id?: string;
    name: string;
    category: MuscleCategory;
    equipment?: EquipmentType | string;
    targetMuscle?: string;
    lastWeight?: number;
    lastReps?: number;
    lastRir?: number;
    e1rm?: number;
  },
  allExercises: Exercise[],
  options?: {
    allowDifferentEquipment?: boolean;
    lowerAxialOnly?: boolean;
  }
): ExerciseSubstitutionCandidate[] {
  const exercises = allExercises && allExercises.length > 0 ? allExercises : [];
  const srcNameNorm = normalizeMovementText(sourceExercise.name);

  // Resolve targetMuscle from library when callers (ActiveWorkoutModal / RoutineBuilderModal) omit it
  const matchedLibrarySource = exercises.find(
    ex =>
      (sourceExercise.id && ex.id === sourceExercise.id) ||
      normalizeMovementText(ex.name) === srcNameNorm
  );
  const resolvedTargetMuscle = sourceExercise.targetMuscle || matchedLibrarySource?.targetMuscle;
  const resolvedEquipment = sourceExercise.equipment || matchedLibrarySource?.equipment || '';

  const srcPattern = classifyMovementPattern({
    name: sourceExercise.name,
    equipment: resolvedEquipment,
    targetMuscle: resolvedTargetMuscle,
    category: sourceExercise.category,
  });
  const srcMovers = extractPrimeMovers(
    {
      name: sourceExercise.name,
      equipment: resolvedEquipment,
      targetMuscle: resolvedTargetMuscle,
      category: sourceExercise.category,
    },
    srcPattern
  );
  const srcSubRegions = extractMuscleSubRegions(resolvedTargetMuscle);

  const srcBiomech = getBiomechanicalProfile(
    sourceExercise.name,
    resolvedEquipment,
    sourceExercise.category
  );

  // Compute source e1RM (used for exact pattern carry-over)
  let srcE1RM = sourceExercise.e1rm || 0;
  if (
    srcE1RM === 0 &&
    sourceExercise.lastWeight &&
    sourceExercise.lastWeight > 0 &&
    sourceExercise.lastReps &&
    sourceExercise.lastReps > 0
  ) {
    srcE1RM = calculateAutoregulatedE1RM(
      sourceExercise.lastWeight,
      sourceExercise.lastReps,
      sourceExercise.lastRir ?? 1
    );
  }
  void srcE1RM;

  const candidates: ExerciseSubstitutionCandidate[] = [];

  for (const ex of exercises) {
    if (ex.id && sourceExercise.id && ex.id === sourceExercise.id) continue;
    if (normalizeMovementText(ex.name) === srcNameNorm) continue;

    const candPattern = classifyMovementPattern({
      name: ex.name,
      equipment: ex.equipment,
      targetMuscle: ex.targetMuscle,
      category: ex.category,
    });
    const patternRelation = getPatternRelation(srcPattern, candPattern);
    const candMovers = extractPrimeMovers(
      {
        name: ex.name,
        equipment: ex.equipment,
        targetMuscle: ex.targetMuscle,
        category: ex.category,
      },
      candPattern
    );
    const sharedMovers = intersectSets(srcMovers, candMovers);

    // Pool filter:
    // Include same category OR cross-category exact pattern matches (e.g. RDL in Sırt <-> DB RDL in Bacak,
    // Face Pull in Sırt <-> Reverse Fly in Omuz) OR cross-category related pattern matches with shared prime mover
    // (e.g. RDL in Sırt <-> Leg Curl in Bacak).
    const sameCategory = ex.category === sourceExercise.category;
    const crossCategoryCompatible =
      patternRelation === 'EXACT' ||
      (patternRelation === 'RELATED' && sharedMovers.size > 0);

    if (!sameCategory && !crossCategoryCompatible) {
      continue;
    }

    const candidateBiomech = getBiomechanicalProfile(ex.name, ex.equipment, ex.category);

    // If lowerAxialOnly is requested, discard higher axial options
    if (
      options?.lowerAxialOnly &&
      candidateBiomech.axialLoadingIndex > srcBiomech.axialLoadingIndex
    ) {
      continue;
    }

    let rawScore = 0;
    const reasons: string[] = [];

    // 1. Movement Pattern (max 30 pts) — hard gate
    if (patternRelation === 'EXACT') {
      rawScore += WEIGHT_PATTERN;
      reasons.push(`Aynı hareket modeli: ${MOVEMENT_PATTERN_LABELS_TR[candPattern]}`);
    } else if (patternRelation === 'RELATED') {
      rawScore += 10;
      reasons.push(`Yakın hareket modeli: ${MOVEMENT_PATTERN_LABELS_TR[candPattern]}`);
    } else {
      reasons.push('Farklı hareket modeli');
    }

    // 2. Prime Mover Overlap (max 20 pts) — hard gate
    const hasPrimeMoverIntersection =
      srcMovers.size > 0 && candMovers.size > 0 && sharedMovers.size > 0;

    if (hasPrimeMoverIntersection) {
      const candSubRegions = extractMuscleSubRegions(ex.targetMuscle);
      const sharedSubRegions = intersectSets(srcSubRegions, candSubRegions);
      const subRegionMismatch =
        srcSubRegions.size > 0 && candSubRegions.size > 0 && sharedSubRegions.size === 0;

      const coverage = sharedMovers.size / srcMovers.size;
      let primeMoverPts: number;

      if (coverage >= 1 && !subRegionMismatch) {
        primeMoverPts = WEIGHT_PRIME_MOVER; // 20
      } else if (coverage >= 1 && subRegionMismatch) {
        primeMoverPts = 16;
      } else if (sharedMovers.size >= 1) {
        primeMoverPts = subRegionMismatch ? 14 : 16;
      } else {
        primeMoverPts = 0;
      }

      rawScore += primeMoverPts;
      if (ex.targetMuscle) {
        reasons.push(`Hedef kas uyumlu: ${ex.targetMuscle}`);
      }
    } else {
      reasons.push('Farklı birincil kas grubu');
    }

    // 3. Resistance Profile Match (max 15 pts)
    if (candidateBiomech.resistanceProfile === srcBiomech.resistanceProfile) {
      rawScore += WEIGHT_RESISTANCE_PROFILE;
      reasons.push(`Direnç profili eşleşiyor: ${candidateBiomech.resistanceProfile}`);
    } else if (
      (srcBiomech.resistanceProfile === 'LENGTHENED' &&
        candidateBiomech.resistanceProfile === 'UNIFORM') ||
      (srcBiomech.resistanceProfile === 'UNIFORM' &&
        candidateBiomech.resistanceProfile === 'LENGTHENED')
    ) {
      rawScore += 5;
    }

    // 4. Equipment Match (max 10 pts)
    const srcEqNorm = normalizeMovementText(resolvedEquipment);
    const candEqNorm = normalizeMovementText(ex.equipment);
    if (srcEqNorm && candEqNorm && srcEqNorm === candEqNorm) {
      rawScore += WEIGHT_EQUIPMENT;
      reasons.push(`Aynı ekipman: ${ex.equipment}`);
    }

    // 5. Axial Loading Consideration (max 10 pts)
    if (candidateBiomech.axialLoadingIndex < srcBiomech.axialLoadingIndex) {
      rawScore += WEIGHT_AXIAL;
      reasons.push(
        `Daha düşük omurga/aksiyel yük (A:${candidateBiomech.axialLoadingIndex} vs A:${srcBiomech.axialLoadingIndex})`
      );
    } else if (candidateBiomech.axialLoadingIndex === srcBiomech.axialLoadingIndex) {
      rawScore += candidateBiomech.axialLoadingIndex === 0 ? WEIGHT_AXIAL : 8;
    }

    // Scale 0..85 weighted sum onto 0..100, then enforce hard caps
    let score = Math.round((rawScore / MAX_RAW_SCORE) * 100);

    if (patternRelation === 'MISMATCH') {
      score = Math.min(score, CAP_PATTERN_MISMATCH);
    } else if (patternRelation === 'RELATED') {
      score = Math.min(score, CAP_PATTERN_RELATED);
    }

    if (!hasPrimeMoverIntersection) {
      score = Math.min(score, CAP_PRIME_MOVER_MISMATCH);
    }

    score = Math.max(0, Math.min(100, score));

    // e1RM / starting weight carry-over ONLY when the movement pattern matches exactly
    let recWeight = 0;
    if (patternRelation === 'EXACT' && sourceExercise.lastWeight && sourceExercise.lastWeight > 0) {
      let leverageRatio = 1.0;

      if (srcEqNorm.includes('barbell') && candEqNorm.includes('dumbbell')) {
        leverageRatio = 0.42;
      } else if (srcEqNorm.includes('dumbbell') && candEqNorm.includes('barbell')) {
        leverageRatio = 2.2;
      } else if (srcEqNorm.includes('barbell') && candEqNorm.includes('makine')) {
        leverageRatio = 1.05;
      } else if (srcEqNorm.includes('dumbbell') && candEqNorm.includes('makine')) {
        leverageRatio = 2.1;
      } else if (srcEqNorm.includes('makine') && candEqNorm.includes('dumbbell')) {
        leverageRatio = 0.45;
      }

      if (srcBiomech.axialLoadingIndex >= 3 && candidateBiomech.axialLoadingIndex === 0) {
        leverageRatio *= 0.6;
      }

      recWeight = Math.round((sourceExercise.lastWeight * leverageRatio) / 2.5) * 2.5;
      if (recWeight <= 0) {
        recWeight = candidateBiomech.axialLoadingIndex > 0 ? 20 : 10;
      }
    }

    candidates.push({
      exercise: ex,
      matchScore: score,
      matchReason: reasons.join(' • '),
      recommendedStartingWeight: recWeight,
      stretchBiasScore: candidateBiomech.stimulusMultiplier,
      axialRating: candidateBiomech.axialLoadingIndex,
      resistanceProfile: candidateBiomech.resistanceProfile,
      movementPattern: candPattern,
      patternMatch: patternRelation,
      isLessSuitable: patternRelation === 'MISMATCH',
    });
  }

  // Sort: primary candidates (!isLessSuitable) first, then score desc, then pattern match priority,
  // then lower axial load, then name ascending for deterministic ordering.
  return candidates.sort((a, b) => {
    if (a.isLessSuitable !== b.isLessSuitable) {
      return a.isLessSuitable ? 1 : -1;
    }
    if (b.matchScore !== a.matchScore) {
      return b.matchScore - a.matchScore;
    }
    if (PATTERN_SORT_PRIORITY[b.patternMatch] !== PATTERN_SORT_PRIORITY[a.patternMatch]) {
      return PATTERN_SORT_PRIORITY[b.patternMatch] - PATTERN_SORT_PRIORITY[a.patternMatch];
    }
    if (a.axialRating !== b.axialRating) {
      return a.axialRating - b.axialRating;
    }
    return a.exercise.name.localeCompare(b.exercise.name);
  });
}
