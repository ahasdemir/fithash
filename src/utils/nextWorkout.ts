import { Routine, WorkoutSession } from '../types/fitness';
import { getWeekdaysShortMonFirst } from '../i18n/domain';

/**
 * Deterministic "next planned workout" + weekly pulse helpers for the Bugün
 * (Home) cockpit. Pure functions only: no storage, no network, no React.
 *
 * Rotation rule (docs/navigation-redesign.md §2): the user's routine order IS
 * their rotation order (WorkoutTab supports drag-to-reorder), so the next
 * routine is the one that follows the most recently completed routine in the
 * `routines` array, wrapping around from the last routine to index 0.
 */

export const WEEKDAY_SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'] as const;

/** Parses a local `YYYY-MM-DD` string into a local-midnight Date (no UTC drift). */
export function parseLocalDay(dateStr: string): Date {
  const [y, m, d] = dateStr.split('T')[0].split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

/** Formats a Date as local `YYYY-MM-DD` (mirrors services/storage.getLocalDateString). */
export function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(dateStr: string, delta: number): string {
  const d = parseLocalDay(dateStr);
  d.setDate(d.getDate() + delta);
  return toDateString(d);
}

/** Monday of the week containing `dateStr` (weeks are Monday→Sunday). */
export function startOfWeekMonday(dateStr: string): string {
  const d = parseLocalDay(dateStr);
  const jsDay = d.getDay(); // 0 = Sunday
  const diff = jsDay === 0 ? -6 : 1 - jsDay;
  d.setDate(d.getDate() + diff);
  return toDateString(d);
}

/** Whole days between two local dates (positive when `to` is later). */
export function daysBetween(fromDateStr: string, toDateStr: string): number {
  const from = parseLocalDay(fromDateStr).getTime();
  const to = parseLocalDay(toDateStr).getTime();
  return Math.round((to - from) / 86400000);
}

const isCompleted = (w: WorkoutSession): boolean => w.completed !== false;

/** `workoutDays` follows JS `getDay()` (0 = Sunday). */
export function isTrainingDay(workoutDays: readonly number[], dateStr: string): boolean {
  if (!workoutDays.length) return false;
  return workoutDays.includes(parseLocalDay(dateStr).getDay());
}

export interface WeekCell {
  date: string;
  label: string;
  isToday: boolean;
  isFuture: boolean;
  trained: boolean;
  /** True when a verified nutrition diary entry exists for that day. */
  logged: boolean;
}

/**
 * Monday→Sunday pulse for the week containing `todayStr`. `loggedDates` is
 * optional: when nutrition data is unavailable every cell reports `logged: false`.
 */
export function buildWeekPulse(
  todayStr: string,
  workouts: readonly WorkoutSession[],
  loggedDates?: ReadonlySet<string>
): WeekCell[] {
  const monday = startOfWeekMonday(todayStr);
  const trainedDates = new Set(
    workouts.filter(isCompleted).map(w => w.date)
  );
  const weekdayLabels = getWeekdaysShortMonFirst();

  return weekdayLabels.map((label, idx) => {
    const date = addDays(monday, idx);
    return {
      date,
      label,
      isToday: date === todayStr,
      isFuture: date > todayStr,
      trained: trainedDates.has(date),
      logged: loggedDates ? loggedDates.has(date) : false,
    };
  });
}

/**
 * Distinct training days in the current (Monday→Sunday) week. Counting days
 * instead of sessions keeps "4/5 antrenman" comparable with the weekly goal,
 * which is expressed in days (`workoutDays.length`).
 */
export function countWorkoutsThisWeek(
  workouts: readonly WorkoutSession[],
  todayStr: string
): number {
  const monday = startOfWeekMonday(todayStr);
  const sunday = addDays(monday, 6);
  const days = new Set<string>();
  workouts.forEach(w => {
    if (!isCompleted(w)) return;
    if (w.date < monday || w.date > sunday) return;
    days.add(w.date);
  });
  return days.size;
}

export type NextWorkoutKind = 'completed' | 'routine' | 'freestyle';

export interface NextWorkoutPlan {
  kind: NextWorkoutKind;
  /** Routine to start (null for freestyle / completed states). */
  routine: Routine | null;
  /** A workout already completed today, when `kind === 'completed'`. */
  completedSession: WorkoutSession | null;
  /** True when today is not configured as a training day. */
  isRestDay: boolean;
  /** Most recent completed session of `routine`, used for the "Son: ..." line. */
  lastSession: WorkoutSession | null;
}

const byMostRecent = (a: WorkoutSession, b: WorkoutSession): number => {
  if (b.startTime !== a.startTime) return b.startTime - a.startTime;
  return b.date.localeCompare(a.date);
};

export function selectNextPlannedWorkout(
  routines: readonly Routine[],
  workouts: readonly WorkoutSession[],
  todayStr: string,
  workoutDays: readonly number[]
): NextWorkoutPlan {
  const isRestDay = !isTrainingDay(workoutDays, todayStr);
  const completedSessions = workouts.filter(isCompleted);
  const completedToday = completedSessions.find(w => w.date === todayStr) ?? null;

  if (completedToday) {
    return { kind: 'completed', routine: null, completedSession: completedToday, isRestDay, lastSession: null };
  }

  if (routines.length === 0) {
    return { kind: 'freestyle', routine: null, completedSession: null, isRestDay, lastSession: null };
  }

  const lastRoutineSession = [...completedSessions]
    .filter(w => !!w.routineId)
    .sort(byMostRecent)[0];

  let nextRoutine: Routine;
  if (!lastRoutineSession) {
    nextRoutine = routines[0];
  } else {
    const lastIdx = routines.findIndex(r => r.id === lastRoutineSession.routineId);
    // Deleted routine (or unknown id) falls back to the head of the rotation.
    nextRoutine = lastIdx === -1 ? routines[0] : routines[(lastIdx + 1) % routines.length];
  }

  const lastSession =
    [...completedSessions]
      .filter(w => w.routineId === nextRoutine.id)
      .sort(byMostRecent)[0] ?? null;

  return {
    kind: 'routine',
    routine: nextRoutine,
    completedSession: null,
    isRestDay,
    lastSession,
  };
}

export interface RoutineSummary {
  exerciseCount: number;
  setCount: number;
  estimatedMinutes: number;
}

/** Working-set estimate plus warm-up overhead, rounded to 5 minutes. */
export function estimateRoutineMinutes(routine: Routine): number {
  const exercises = routine.exercises ?? [];
  const workingSets = exercises.reduce((sum, ex) => sum + (ex.targetSets || 0), 0);
  const warmupSets = exercises.reduce((sum, ex) => sum + (ex.targetWarmupSets || 0), 0);
  const cardioMinutes = exercises.reduce(
    (sum, ex) => sum + (ex.category === 'Kardiyo' ? ex.targetDurationMinutes || 15 : 0),
    0
  );
  const raw = workingSets * 2.75 + warmupSets * 1.5 + cardioMinutes + 6;
  return Math.max(10, Math.round(raw / 5) * 5);
}

export function summarizeRoutine(routine: Routine): RoutineSummary {
  const exercises = routine.exercises ?? [];
  return {
    exerciseCount: exercises.length,
    setCount: exercises.reduce((sum, ex) => sum + (ex.targetSets || 0), 0),
    estimatedMinutes: estimateRoutineMinutes(routine),
  };
}
