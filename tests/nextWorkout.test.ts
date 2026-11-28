import { describe, it, expect } from 'vitest';
import {
  addDays,
  buildWeekPulse,
  countWorkoutsThisWeek,
  daysBetween,
  estimateRoutineMinutes,
  isTrainingDay,
  selectNextPlannedWorkout,
  startOfWeekMonday,
  summarizeRoutine,
  toDateString,
  parseLocalDay,
} from '../src/utils/nextWorkout';
import { Routine, WorkoutSession } from '../src/types/fitness';

let seq = 0;
const session = (over: Partial<WorkoutSession>): WorkoutSession => ({
  id: `s_${++seq}`,
  name: 'Antrenman',
  date: '2026-11-24',
  startTime: 1000 + seq,
  durationSeconds: 3600,
  exercises: [],
  totalVolume: 5000,
  totalSets: 12,
  completed: true,
  ...over,
});

const routine = (id: string, name = id): Routine => ({
  id,
  name,
  description: '',
  category: 'Push',
  createdAt: '2026-01-01',
  exercises: [
    { exerciseId: 'e1', exerciseName: 'Bench', category: 'Göğüs', equipment: 'Barbell', targetSets: 4, targetReps: 8, targetWarmupSets: 2 },
    { exerciseId: 'e2', exerciseName: 'Fly', category: 'Göğüs', equipment: 'Kablo', targetSets: 3, targetReps: 12 },
  ],
});

describe('date helpers', () => {
  it('parses local dates without UTC drift', () => {
    expect(toDateString(parseLocalDay('2026-11-29'))).toBe('2026-11-29');
    expect(parseLocalDay('2026-11-29').getHours()).toBe(0);
  });

  it('anchors weeks to Monday, including on Sunday', () => {
    expect(startOfWeekMonday('2026-11-29')).toBe('2026-11-23'); // Sunday
    expect(startOfWeekMonday('2026-11-23')).toBe('2026-11-23'); // Monday
    expect(startOfWeekMonday('2026-11-25')).toBe('2026-11-23'); // Wednesday
  });

  it('adds days and measures gaps across month boundaries', () => {
    expect(addDays('2026-11-29', 2)).toBe('2026-12-01');
    expect(daysBetween('2026-11-25', '2026-11-29')).toBe(4);
    expect(daysBetween('2026-11-29', '2026-11-25')).toBe(-4);
  });

  it('reads workoutDays with JS getDay semantics (0 = Sunday)', () => {
    expect(isTrainingDay([1, 2, 3], '2026-11-23')).toBe(true); // Monday
    expect(isTrainingDay([1, 2, 3], '2026-11-29')).toBe(false); // Sunday
    expect(isTrainingDay([], '2026-11-23')).toBe(false);
  });
});

describe('buildWeekPulse', () => {
  it('marks training + nutrition days for the current Mon-Sun week', () => {
    const workouts = [
      session({ date: '2026-11-23' }),
      session({ date: '2026-11-25' }),
      session({ date: '2026-11-26', completed: false }), // in-progress, ignored
      session({ date: '2026-11-16' }), // previous week, ignored
    ];
    const logged = new Set(['2026-11-23', '2026-11-26']);
    const cells = buildWeekPulse('2026-11-29', workouts, logged);

    expect(cells).toHaveLength(7);
    expect(cells.map(c => c.label)).toEqual(['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz']);
    expect(cells.map(c => c.date)).toEqual([
      '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26',
      '2026-11-27', '2026-11-28', '2026-11-29',
    ]);
    expect(cells.filter(c => c.trained).map(c => c.date)).toEqual(['2026-11-23', '2026-11-25']);
    expect(cells.filter(c => c.logged).map(c => c.date)).toEqual(['2026-11-23', '2026-11-26']);
    expect(cells.filter(c => c.isToday).map(c => c.date)).toEqual(['2026-11-29']);
  });
});

describe('countWorkoutsThisWeek', () => {
  it('counts distinct training days in the current week only', () => {
    const workouts = [
      session({ date: '2026-11-23' }),
      session({ date: '2026-11-23' }), // same day twice -> one day
      session({ date: '2026-11-25' }),
      session({ date: '2026-11-20' }), // previous week
      session({ date: '2026-11-26', completed: false }),
    ];
    expect(countWorkoutsThisWeek(workouts, '2026-11-29')).toBe(2);
    expect(countWorkoutsThisWeek([], '2026-11-29')).toBe(0);
  });
});

describe('selectNextPlannedWorkout', () => {
  const days = [1, 2, 3, 4, 5, 6];

  it('reports the completed state when a workout already happened today', () => {
    const today = session({ date: '2026-11-29', name: 'Push A' });
    const plan = selectNextPlannedWorkout([routine('a')], [today], '2026-11-29', days);
    expect(plan.kind).toBe('completed');
    expect(plan.completedSession?.name).toBe('Push A');
    expect(plan.routine).toBeNull();
  });

  it('follows the routines array order after the most recent routine', () => {
    const routines = [routine('a'), routine('b'), routine('c')];
    const workouts = [session({ date: '2026-11-26', routineId: 'a' })];
    expect(selectNextPlannedWorkout(routines, workouts, '2026-11-29', days).routine?.id).toBe('b');
  });

  it('wraps around from the last routine to the first', () => {
    const routines = [routine('a'), routine('b'), routine('c')];
    const workouts = [session({ date: '2026-11-26', routineId: 'c' })];
    expect(selectNextPlannedWorkout(routines, workouts, '2026-11-29', days).routine?.id).toBe('a');
  });

  it('falls back to the first routine when the last routine was deleted', () => {
    const routines = [routine('a'), routine('b')];
    const workouts = [session({ date: '2026-11-26', routineId: 'gone' })];
    expect(selectNextPlannedWorkout(routines, workouts, '2026-11-29', days).routine?.id).toBe('a');
  });

  it('returns freestyle when no routines exist', () => {
    const plan = selectNextPlannedWorkout([], [session({ date: '2026-11-20' })], '2026-11-29', days);
    expect(plan.kind).toBe('freestyle');
    expect(plan.routine).toBeNull();
  });

  it('flags rest days without blocking a manual start', () => {
    const plan = selectNextPlannedWorkout([routine('a')], [], '2026-11-29', [1, 2, 3]);
    expect(plan.isRestDay).toBe(true);
    expect(plan.kind).toBe('routine');
  });

  it('exposes the last completed session of the next routine', () => {
    const routines = [routine('a'), routine('b')];
    const workouts = [
      session({ date: '2026-11-19', routineId: 'a', startTime: 100 }),
      session({ date: '2026-11-26', routineId: 'b', startTime: 500, totalVolume: 12000 }),
      session({ date: '2026-11-24', routineId: 'a', startTime: 300 }),
    ];
    const plan = selectNextPlannedWorkout(routines, workouts, '2026-11-29', days);
    // most recent routine session is b, so next is a; last a session is 11-24
    expect(plan.routine?.id).toBe('a');
    expect(plan.lastSession?.date).toBe('2026-11-24');
  });
});

describe('routine summaries', () => {
  it('counts exercises/sets and rounds the duration estimate to 5 minutes', () => {
    const r = routine('a');
    const summary = summarizeRoutine(r);
    expect(summary.exerciseCount).toBe(2);
    expect(summary.setCount).toBe(7);
    // 7*2.75 + 2*1.5 + 6 = 28.25 -> 30
    expect(summary.estimatedMinutes).toBe(30);
    expect(estimateRoutineMinutes(r)).toBe(summary.estimatedMinutes);
  });

  it('adds cardio duration and never returns less than 10 minutes', () => {
    const cardio: Routine = {
      ...routine('c'),
      exercises: [
        { exerciseId: 'c1', exerciseName: 'Koşu', category: 'Kardiyo', equipment: 'Kardiyo Cihazı', targetSets: 1, targetReps: 0, targetDurationMinutes: 30 },
      ],
    };
    expect(estimateRoutineMinutes(cardio)).toBeGreaterThanOrEqual(40);
    expect(estimateRoutineMinutes({ ...routine('e'), exercises: [] })).toBe(10);
  });
});
