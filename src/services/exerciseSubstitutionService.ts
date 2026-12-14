import { Exercise, MuscleCategory, EquipmentType } from '../types/fitness';
import type { SubMuscle } from '../types/fitness';
import { getBiomechanicalProfile } from './progressionEngine';
import {
  MovementPattern,
  PatternRelation,
  MOVEMENT_PATTERN_LABELS_TR,
  classifyMovementPattern,
  getPatternRelation,
  normalizeMovementText,
} from './movementPattern';
import {
  expandSubMuscleFamily,
  isUnknownMuscleSet,
  resolveExerciseMuscles,
} from './muscleTaxonomy';
import { pick } from '../i18n/core';
import { translateEquipment, translateSubMuscle } from '../i18n/domain';

export type PrimaryOverlap = 'FULL' | 'PARTIAL' | 'NONE';

export interface ExerciseSubstitutionCandidate {
  exercise: Exercise;
  matchScore: number; // 0 - 100
  matchReason: string;
  /** kg — 0 unless the movement pattern matches AND the primary muscle overlap is full. */
  recommendedStartingWeight: number;
  stretchBiasScore: number;
  axialRating: 0 | 1 | 2 | 3;
  resistanceProfile: 'LENGTHENED' | 'UNIFORM' | 'SHORTENED';
  movementPattern: MovementPattern;
  patternMatch: PatternRelation;
  isLessSuitable: boolean;
  /** Candidate's sub-muscle data, resolved from explicit fields or the classifier. */
  primaryMuscles: SubMuscle[];
  secondaryMuscles: SubMuscle[];
  /** Primary sub-muscles shared with the source (strict overlap first, then region-adjacent). */
  sharedPrimaryMuscles: SubMuscle[];
  primaryOverlap: PrimaryOverlap;
  /** True when the load can be carried over (exact pattern + full primary overlap). */
  canCarryOverLoad: boolean;
}

/**
 * Additive evidence weights. Total hard maximum is exactly 100.
 * Movement pattern and primary sub-muscle overlap are gates first, points second.
 */
const W_PATTERN_EXACT = 32;
const W_PATTERN_RELATED = 22;
const W_PRIMARY_FULL = 24;
const W_PRIMARY_PARTIAL = 12;
const W_RESISTANCE_SAME = 14;
const W_RESISTANCE_ADJACENT = 5;
const W_EQUIPMENT_SAME = 10;
const W_EQUIPMENT_FAMILY = 5;
const W_AXIAL_LOWER = 10;
const W_AXIAL_EQUAL = 5;
const W_SECONDARY = 5;
const W_SAME_GROUP = 5;

/** Hard gate 1: a different movement pattern can never look like a real substitute. */
export const CAP_PATTERN_MISMATCH = 35;
/** Hard gate 2: no primary sub-muscle in common with the source. */
export const CAP_NO_PRIMARY_OVERLAP = 40;
/** Biomechanically adjacent patterns may be useful, but are never a drop-in replacement. */
export const CAP_PATTERN_RELATED = 60;

const PATTERN_SORT_PRIORITY: Record<PatternRelation, number> = {
  EXACT: 2,
  RELATED: 1,
  MISMATCH: 0,
};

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

const RESISTANCE_ADJACENT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['LENGTHENED', 'UNIFORM'],
  ['UNIFORM', 'SHORTENED'],
];

const EQUIPMENT_FAMILIES: ReadonlyArray<readonly string[]> = [
  ['barbell', 'dumbbell', 'ez-bar', 'ez bar', 'smith'],
  ['makine', 'kablo', 'machine', 'cable'],
];

function setsIntersect<T>(a: Iterable<T>, b: Iterable<T>): T[] {
  const bSet = new Set(b);
  return Array.from(new Set(Array.from(a).filter(item => bSet.has(item))));
}

function isAdjacentResistanceProfile(a: string, b: string): boolean {
  return RESISTANCE_ADJACENT_PAIRS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function sameEquipmentFamily(a: string, b: string): boolean {
  if (!a || !b) return false;
  return EQUIPMENT_FAMILIES.some(family => family.some(t => a.includes(t)) && family.some(t => b.includes(t)));
}

function getMovementPatternLabel(pattern: MovementPattern): string {
  return pick(MOVEMENT_PATTERN_LABELS_TR[pattern], MOVEMENT_PATTERN_LABELS_EN[pattern]);
}

function labels(muscles: readonly SubMuscle[]): string {
  return muscles.map(m => translateSubMuscle(m)).join(', ');
}

/**
 * Biomechanical Exercise Substitution Engine (sub-muscle taxonomy).
 *
 * Hard gates, applied before any points are read as a score:
 *  1. Movement pattern mismatch -> capped at 35, labelled "Farklı hareket modeli",
 *     pushed into the collapsed "Daha az uygun" section.
 *  2. No primary sub-muscle intersection (region-adjacent siblings count as partial)
 *     -> capped at 40.
 *
 * Additive evidence: pattern +32 exact / +22 related, primary overlap +24 full /
 * +12 partial, resistance profile +14 same / +5 adjacent, equipment +10 same / +5 family,
 * axial load +10 lower / +5 equal, secondary overlap +5 once, same muscle group +5.
 *
 * e1RM / starting-weight carry-over requires EXACT pattern AND full primary overlap.
 */
export function getExerciseSubstitutes(
  sourceExercise: {
    id?: string;
    name: string;
    category: MuscleCategory;
    equipment?: EquipmentType | string;
    targetMuscle?: string;
    primaryMuscles?: SubMuscle[];
    secondaryMuscles?: SubMuscle[];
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
  if (exercises.length === 0) return [];

  const srcNameNorm = normalizeMovementText(sourceExercise.name);

  // Resolve targetMuscle/muscles from the library when callers omit them.
  const matchedLibrarySource = exercises.find(
    ex =>
      (sourceExercise.id && ex.id === sourceExercise.id) ||
      normalizeMovementText(ex.name) === srcNameNorm
  );
  const resolvedTargetMuscle = sourceExercise.targetMuscle || matchedLibrarySource?.targetMuscle;
  const resolvedEquipment = sourceExercise.equipment || matchedLibrarySource?.equipment || '';

  const srcInput = {
    name: sourceExercise.name,
    equipment: resolvedEquipment,
    targetMuscle: resolvedTargetMuscle,
    category: sourceExercise.category,
  };
  const srcPattern = classifyMovementPattern(srcInput);
  const srcMuscles = resolveExerciseMuscles({
    ...srcInput,
    primaryMuscles: sourceExercise.primaryMuscles ?? matchedLibrarySource?.primaryMuscles,
    secondaryMuscles: sourceExercise.secondaryMuscles ?? matchedLibrarySource?.secondaryMuscles,
  });

  // Unclassifiable sources cannot be matched honestly — return no substitutes.
  if (isUnknownMuscleSet(srcMuscles.primaryMuscles)) return [];

  const srcPrimary = new Set(srcMuscles.primaryMuscles);
  const srcAll = new Set<SubMuscle>([...srcMuscles.primaryMuscles, ...srcMuscles.secondaryMuscles]);
  const srcPrimaryFamily = expandSubMuscleFamily(srcMuscles.primaryMuscles);

  const srcBiomech = getBiomechanicalProfile(
    sourceExercise.name,
    resolvedEquipment,
    sourceExercise.category
  );

  const srcEqNorm = normalizeMovementText(resolvedEquipment);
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

    // Legacy custom exercises without explicit fields fall back to the classifier;
    // genuinely unclassifiable ones are excluded, never guessed.
    const candMuscles = resolveExerciseMuscles(ex);
    if (isUnknownMuscleSet(candMuscles.primaryMuscles)) continue;

    const candPrimary = new Set(candMuscles.primaryMuscles);
    const strictShared = setsIntersect(srcPrimary, candPrimary);
    // Region-adjacent siblings (upper vs mid pec, front vs side delt, trapezius regions)
    // earn partial credit but never full overlap.
    const adjacentShared = strictShared.length
      ? []
      : setsIntersect(srcPrimaryFamily, candPrimary).filter(m => !srcPrimary.has(m));

    const primaryOverlap: PrimaryOverlap =
      strictShared.length === 0
        ? adjacentShared.length > 0
          ? 'PARTIAL'
          : 'NONE'
        : strictShared.length >= srcPrimary.size
        ? 'FULL'
        : 'PARTIAL';

    const hasPrimaryOverlap = primaryOverlap !== 'NONE';

    // Pool filter: same coarse group, or a compatible pattern / real muscle overlap.
    const sameCategory = ex.category === sourceExercise.category;
    const crossCategoryCompatible =
      primaryOverlap !== 'NONE' || patternRelation === 'EXACT';
    if (!sameCategory && !crossCategoryCompatible) continue;

    const candidateBiomech = getBiomechanicalProfile(ex.name, ex.equipment, ex.category);

    if (
      options?.lowerAxialOnly &&
      candidateBiomech.axialLoadingIndex > srcBiomech.axialLoadingIndex
    ) {
      continue;
    }

    let score = 0;
    const reasons: string[] = [];

    // 1. Movement pattern
    const patternLabel = getMovementPatternLabel(candPattern);
    if (patternRelation === 'EXACT') {
      score += W_PATTERN_EXACT;
      reasons.push(
        pick(`Aynı hareket modeli: ${patternLabel}`, `Same movement pattern: ${patternLabel}`)
      );
    } else if (patternRelation === 'RELATED') {
      score += W_PATTERN_RELATED;
      reasons.push(
        pick(`Yakın hareket modeli: ${patternLabel}`, `Related movement pattern: ${patternLabel}`)
      );
    } else {
      reasons.push(pick('Farklı hareket modeli', 'Different movement pattern'));
    }

    // 2. Primary sub-muscle overlap (the actual gate)
    const primaryCredit = strictShared.length > 0 ? strictShared : adjacentShared;
    if (primaryOverlap === 'FULL') {
      score += W_PRIMARY_FULL;
    } else if (primaryOverlap === 'PARTIAL') {
      score += W_PRIMARY_PARTIAL;
    }

    if (hasPrimaryOverlap) {
      const sharedLabel = labels(primaryCredit);
      reasons.push(
        primaryOverlap === 'FULL'
          ? pick(`Birincil kas tam örtüşme: ${sharedLabel}`, `Full primary muscle match: ${sharedLabel}`)
          : pick(`Birincil kas kısmi örtüşme: ${sharedLabel}`, `Partial primary muscle match: ${sharedLabel}`)
      );
    } else {
      const candPrimaryLabel = labels(candMuscles.primaryMuscles);
      const srcPrimaryLabel = labels(srcMuscles.primaryMuscles);
      reasons.push(
        pick(
          `Farklı birincil kas bölgesi: ${candPrimaryLabel} vs ${srcPrimaryLabel}`,
          `Different primary muscle region: ${candPrimaryLabel} vs ${srcPrimaryLabel}`
        )
      );
    }

    // 3. Resistance profile
    if (candidateBiomech.resistanceProfile === srcBiomech.resistanceProfile) {
      score += W_RESISTANCE_SAME;
      reasons.push(
        pick(
          `Direnç profili eşleşiyor: ${candidateBiomech.resistanceProfile}`,
          `Matching resistance profile: ${candidateBiomech.resistanceProfile}`
        )
      );
    } else if (isAdjacentResistanceProfile(candidateBiomech.resistanceProfile, srcBiomech.resistanceProfile)) {
      score += W_RESISTANCE_ADJACENT;
    }

    // 4. Equipment
    const candEqNorm = normalizeMovementText(ex.equipment);
    if (srcEqNorm && candEqNorm && srcEqNorm === candEqNorm) {
      score += W_EQUIPMENT_SAME;
      const equipmentLabel = translateEquipment(ex.equipment);
      reasons.push(pick(`Aynı ekipman: ${equipmentLabel}`, `Same equipment: ${equipmentLabel}`));
    } else if (sameEquipmentFamily(srcEqNorm, candEqNorm)) {
      score += W_EQUIPMENT_FAMILY;
    }

    // 5. Axial load: a lower spinal cost is a real reason to pick the swap
    if (candidateBiomech.axialLoadingIndex < srcBiomech.axialLoadingIndex) {
      score += W_AXIAL_LOWER;
      reasons.push(
        pick(
          `Daha düşük omurga/aksiyel yük (A:${candidateBiomech.axialLoadingIndex} vs A:${srcBiomech.axialLoadingIndex})`,
          `Lower spinal/axial load (A:${candidateBiomech.axialLoadingIndex} vs A:${srcBiomech.axialLoadingIndex})`
        )
      );
    } else if (candidateBiomech.axialLoadingIndex === srcBiomech.axialLoadingIndex) {
      score += W_AXIAL_EQUAL;
    }

    // 6. Secondary overlap — a small bonus, and only once
    const secondaryShared = setsIntersect(candMuscles.secondaryMuscles, srcAll);
    if (secondaryShared.length > 0) {
      score += W_SECONDARY;
      const secondaryLabel = labels(secondaryShared);
      reasons.push(
        pick(`İkincil kas desteği: ${secondaryLabel}`, `Secondary muscle support: ${secondaryLabel}`)
      );
    }

    // 7. Same coarse group (UI grouping still carries real signal)
    if (sameCategory) {
      score += W_SAME_GROUP;
    }

    // --- Hard caps, applied after the additive evidence
    if (patternRelation === 'MISMATCH') {
      score = Math.min(score, CAP_PATTERN_MISMATCH);
    } else if (patternRelation === 'RELATED') {
      score = Math.min(score, CAP_PATTERN_RELATED);
    }
    if (!hasPrimaryOverlap) {
      score = Math.min(score, CAP_NO_PRIMARY_OVERLAP);
    }
    score = Math.max(0, Math.min(100, score));

    // e1RM / starting weight carry-over: exact pattern AND full primary overlap only.
    const canCarryOverLoad = patternRelation === 'EXACT' && primaryOverlap === 'FULL';
    let recWeight = 0;
    if (canCarryOverLoad && sourceExercise.lastWeight && sourceExercise.lastWeight > 0) {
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
      primaryMuscles: candMuscles.primaryMuscles,
      secondaryMuscles: candMuscles.secondaryMuscles,
      sharedPrimaryMuscles: primaryCredit,
      primaryOverlap,
      canCarryOverLoad,
    });
  }

  // Sort: viable candidates first, then score, pattern priority, lower axial load, name.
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
