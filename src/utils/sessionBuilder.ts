import { Routine, WorkoutSession } from '../types/fitness';
import { isIsometricExerciseName } from './exerciseHelpers';
import { getLocalDateString } from '../services/storage';
import { pick } from '../i18n/core';

/**
 * Builds a fresh (not completed) workout session from a saved routine.
 *
 * Shared by the Antrenman tab and the Bugün cockpit so the one-tap start from
 * Home produces exactly the same warm-up / working-set scaffold as starting a
 * routine from the Programs list.
 */
export function buildSessionFromRoutine(
  routine: Routine,
  defaultRir = 1,
  now: number = Date.now()
): WorkoutSession {
  const exercises = routine.exercises.map((rEx, idx) => {
    const isCardio = rEx.category === 'Kardiyo';
    const isIso =
      !isCardio && (isIsometricExerciseName(rEx.exerciseName) || !!rEx.targetDurationSeconds);
    const warmupCount = rEx.targetWarmupSets || 0;

    const warmupSets = Array.from({ length: warmupCount }, (_, i) => ({
      id: `set_${idx}_w_${i}_${now}`,
      setNumber: i + 1,
      weight: 0,
      reps: isCardio || isIso ? 0 : rEx.targetReps || 10,
      rir: undefined as number | undefined,
      isWarmup: true,
      durationSeconds: isIso ? rEx.targetDurationSeconds || 60 : undefined,
      durationMinutes: isCardio ? rEx.targetDurationMinutes || 15 : undefined,
      distanceKm: isCardio ? rEx.targetDistanceKm || 2.5 : undefined,
      completed: false,
    }));

    const workingSets = Array.from({ length: rEx.targetSets }, (_, i) => ({
      id: `set_${idx}_${i}_${now}`,
      setNumber: i + 1,
      weight: rEx.targetWeight || 0,
      reps: isCardio || isIso ? 0 : rEx.targetReps || 10,
      rir: isCardio ? undefined : rEx.targetRir ?? defaultRir,
      isWarmup: false,
      durationSeconds: isIso ? rEx.targetDurationSeconds || 60 : undefined,
      durationMinutes: isCardio ? rEx.targetDurationMinutes || 15 : undefined,
      distanceKm: isCardio ? rEx.targetDistanceKm || 2.5 : undefined,
      completed: false,
    }));

    return {
      id: `wex_${idx}_${now}`,
      exerciseId: rEx.exerciseId,
      exerciseName: rEx.exerciseName,
      category: rEx.category,
      equipment: rEx.equipment,
      sets: [...warmupSets, ...workingSets],
    };
  });

  return {
    id: `session_${now}`,
    name: routine.name,
    routineId: routine.id,
    date: getLocalDateString(),
    startTime: now,
    durationSeconds: 0,
    exercises,
    totalVolume: 0,
    totalSets: 0,
    completed: false,
  };
}

/** Empty freestyle session ("Serbest Antrenman" / "Freestyle Workout"). */
export function buildFreestyleSession(now: number = Date.now()): WorkoutSession {
  return {
    id: `session_${now}`,
    name: pick('Serbest Antrenman', 'Freestyle Workout'),
    date: getLocalDateString(),
    startTime: now,
    durationSeconds: 0,
    exercises: [],
    totalVolume: 0,
    totalSets: 0,
    completed: false,
  };
}
