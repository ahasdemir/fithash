import { describe, it, expect } from 'vitest';
import { getExerciseSubstitutes } from '../src/services/exerciseSubstitutionService';
import { INITIAL_EXERCISES } from '../src/data/exerciseLibrary';
import { Exercise } from '../src/types/fitness';

const byName = (name: string): Exercise => {
  const found = INITIAL_EXERCISES.find(ex => ex.name === name);
  if (!found) throw new Error(`Exercise not found in library: ${name}`);
  return found;
};

const chestPool: Exercise[] = [
  { id: 'src', name: 'Incline Dumbbell Press', category: 'Göğüs', equipment: 'Dumbbell', targetMuscle: 'Üst Göğüs' },
  { id: 'e1', name: 'Dumbbell Flye', category: 'Göğüs', equipment: 'Dumbbell', targetMuscle: 'Göğüs İzolasyon' },
  { id: 'e2', name: 'Cable Crossover / Fly', category: 'Göğüs', equipment: 'Kablo', targetMuscle: 'Alt & İç Göğüs' },
  { id: 'e3', name: 'Barbell Bench Press', category: 'Göğüs', equipment: 'Barbell', targetMuscle: 'Orta Göğüs' },
  // Same name as the source but different id: must be excluded.
  { id: 'e5', name: 'Incline Dumbbell Press', category: 'Göğüs', equipment: 'Makine', targetMuscle: 'Üst Göğüs' },
  // Unrelated cross-category exercise: must be excluded from the pool.
  { id: 'e4', name: 'Barbell Back Squat', category: 'Bacak', equipment: 'Barbell', targetMuscle: 'Ön Bacak & Kalça' },
];

const inclineSource = {
  id: 'src',
  name: 'Incline Dumbbell Press',
  category: 'Göğüs' as const,
  equipment: 'Dumbbell',
  targetMuscle: 'Üst Göğüs',
  lastWeight: 30,
  lastReps: 10,
  lastRir: 1,
};

describe('getExerciseSubstitutes — regression pairs & hard gates', () => {
  it('1. Seated Cable Row -> Face Pull: score <= 40, capped at 35, not in top 3, labelled Farklı hareket modeli, no recommended weight', () => {
    const src = byName('Seated Cable Row');
    const result = getExerciseSubstitutes(
      { ...src, lastWeight: 60, lastReps: 10, lastRir: 1 },
      INITIAL_EXERCISES
    );

    const facePullIndex = result.findIndex(c => c.exercise.name === 'Face Pull');
    expect(facePullIndex).toBeGreaterThanOrEqual(3);

    const facePull = result[facePullIndex];
    expect(facePull.matchScore).toBeLessThanOrEqual(40);
    expect(facePull.matchScore).toBeLessThanOrEqual(35);
    expect(facePull.patternMatch).toBe('MISMATCH');
    expect(facePull.isLessSuitable).toBe(true);
    expect(facePull.matchReason).toContain('Farklı hareket modeli');
    expect(facePull.recommendedStartingWeight).toBe(0);

    // Top 3 must all be actual horizontal rows
    const top3 = result.slice(0, 3);
    top3.forEach(c => {
      expect(c.movementPattern).toBe('HORIZONTAL_PULL');
      expect(c.patternMatch).toBe('EXACT');
      expect(c.isLessSuitable).toBe(false);
    });
  });

  it('2. Seated Cable Row -> Lat Pulldown: score in 55-75 (capped <= 60 as related pattern, no weight carry-over)', () => {
    const src = byName('Seated Cable Row');
    const result = getExerciseSubstitutes(
      { ...src, lastWeight: 60, lastReps: 10 },
      INITIAL_EXERCISES
    );

    const pulldown = result.find(c => c.exercise.name === 'Lat Pulldown');
    expect(pulldown).toBeDefined();
    expect(pulldown!.matchScore).toBeGreaterThanOrEqual(55);
    expect(pulldown!.matchScore).toBeLessThanOrEqual(75);
    expect(pulldown!.matchScore).toBeLessThanOrEqual(60);
    expect(pulldown!.patternMatch).toBe('RELATED');
    expect(pulldown!.isLessSuitable).toBe(false);
    expect(pulldown!.recommendedStartingWeight).toBe(0);
  });

  it('3. Bench Press -> Cable Fly: allowed in main list, strictly below a second bench variant', () => {
    const src = byName('Barbell Bench Press');
    const result = getExerciseSubstitutes(
      { ...src, lastWeight: 100, lastReps: 8 },
      INITIAL_EXERCISES
    );

    const cableFly = result.find(c => c.exercise.name === 'Cable Crossover / Fly');
    const benchMch = result.find(c => c.exercise.name === 'Bench Press MCH');
    const inclineBarbell = result.find(c => c.exercise.name === 'Incline Barbell Bench Press');

    expect(cableFly).toBeDefined();
    expect(benchMch).toBeDefined();
    expect(inclineBarbell).toBeDefined();

    expect(cableFly!.isLessSuitable).toBe(false);
    expect(cableFly!.patternMatch).toBe('RELATED');
    expect(cableFly!.matchScore).toBeLessThanOrEqual(60);
    expect(cableFly!.recommendedStartingWeight).toBe(0);

    expect(benchMch!.patternMatch).toBe('EXACT');
    expect(benchMch!.matchScore).toBeGreaterThan(cableFly!.matchScore);
    expect(inclineBarbell!.matchScore).toBeGreaterThan(cableFly!.matchScore);
  });

  it('4. Leg Extension -> Squat: hard-capped <= 35, labelled Farklı hareket modeli, collapsed', () => {
    const src = byName('Leg Extension');
    const result = getExerciseSubstitutes(
      { ...src, lastWeight: 50, lastReps: 12 },
      INITIAL_EXERCISES
    );

    const backSquat = result.find(c => c.exercise.name === 'Barbell Back Squat');
    const hackSquat = result.find(c => c.exercise.name === 'Hack Squat Machine');

    expect(backSquat).toBeDefined();
    expect(backSquat!.matchScore).toBeLessThanOrEqual(35);
    expect(backSquat!.patternMatch).toBe('MISMATCH');
    expect(backSquat!.isLessSuitable).toBe(true);
    expect(backSquat!.matchReason).toContain('Farklı hareket modeli');
    expect(backSquat!.recommendedStartingWeight).toBe(0);

    expect(hackSquat).toBeDefined();
    expect(hackSquat!.matchScore).toBeLessThanOrEqual(35);
    expect(hackSquat!.isLessSuitable).toBe(true);
  });

  it('5. Lat Pulldown -> Pull-Up: score >= 75, exact pattern match, carries over weight', () => {
    const src = byName('Lat Pulldown');
    const result = getExerciseSubstitutes(
      { ...src, lastWeight: 65, lastReps: 10 },
      INITIAL_EXERCISES
    );

    const pullUp = result.find(c => c.exercise.name === 'Pull-Up');
    expect(pullUp).toBeDefined();
    expect(pullUp!.matchScore).toBeGreaterThanOrEqual(75);
    expect(pullUp!.patternMatch).toBe('EXACT');
    expect(pullUp!.isLessSuitable).toBe(false);
    expect(pullUp!.recommendedStartingWeight).toBeGreaterThan(0);
  });

  it('6. Romanian Deadlift -> Leg Curl: mid score, strictly below top HINGE substitutes (for both RDL variants)', () => {
    for (const rdlName of ['Romanian Deadlift (RDL)', 'Dumbbell Romanian Deadlift']) {
      const src = byName(rdlName);
      const result = getExerciseSubstitutes(
        { ...src, lastWeight: 80, lastReps: 8 },
        INITIAL_EXERCISES
      );

      const legCurlIdx = result.findIndex(c => c.exercise.name === 'Leg Curl');
      expect(legCurlIdx, `for ${rdlName}`).toBeGreaterThan(0);

      const legCurl = result[legCurlIdx];
      expect(legCurl.matchScore).toBeGreaterThanOrEqual(40);
      expect(legCurl.matchScore).toBeLessThanOrEqual(60);
      expect(legCurl.patternMatch).toBe('RELATED');
      expect(legCurl.isLessSuitable).toBe(false);
      expect(legCurl.recommendedStartingWeight).toBe(0);

      // Top candidate must be an exact HINGE match scoring well above Leg Curl
      expect(result[0].movementPattern).toBe('HINGE');
      expect(result[0].patternMatch).toBe('EXACT');
      expect(result[0].matchScore).toBeGreaterThan(legCurl.matchScore);
    }
  });

  it('7. Global invariant: no candidate above 60 without an exact matching pattern, and no weight carry-over on non-exact pattern', () => {
    for (const src of INITIAL_EXERCISES) {
      const subs = getExerciseSubstitutes(
        { ...src, lastWeight: 60, lastReps: 10 },
        INITIAL_EXERCISES
      );
      for (const c of subs) {
        if (c.patternMatch !== 'EXACT') {
          expect(
            c.matchScore,
            `${src.name} -> ${c.exercise.name} (${c.patternMatch})`
          ).toBeLessThanOrEqual(60);
          expect(
            c.recommendedStartingWeight,
            `${src.name} -> ${c.exercise.name} should not carry over weight`
          ).toBe(0);
        }
        if (c.patternMatch === 'MISMATCH') {
          expect(c.matchScore).toBeLessThanOrEqual(35);
          expect(c.isLessSuitable).toBe(true);
          expect(c.matchReason).toContain('Farklı hareket modeli');
        }
      }
    }
  });
});

describe('getExerciseSubstitutes — gates, leverage carry-over & pool filtering', () => {
  it('filters same-id, same-name and unrelated cross-category exercises out of the pool', () => {
    const result = getExerciseSubstitutes(inclineSource, chestPool);
    expect(result.map(c => c.exercise.id).sort()).toEqual(['e1', 'e2', 'e3']);
  });

  it('ranks exact-pattern press above related flyes when swapping Incline Dumbbell Press', () => {
    const result = getExerciseSubstitutes(inclineSource, chestPool);
    expect(result[0].exercise.id).toBe('e3'); // Barbell Bench Press (HORIZONTAL_PUSH)
    expect(result[0].patternMatch).toBe('EXACT');
    expect(result[0].matchScore).toBeGreaterThan(60);

    const flye = result.find(c => c.exercise.id === 'e1')!;
    expect(flye.patternMatch).toBe('RELATED');
    expect(flye.matchScore).toBeLessThanOrEqual(60);
    expect(flye.recommendedStartingWeight).toBe(0);
  });

  it('caps score at 45 when prime-mover targetMuscle sets have no intersection even on the same pattern', () => {
    const source = {
      name: 'Custom Dumbbell Press',
      category: 'Göğüs' as const,
      equipment: 'Dumbbell',
      targetMuscle: 'Ön Omuz',
    };
    const pool: Exercise[] = [
      {
        id: 'p1',
        name: 'Incline Dumbbell Press',
        category: 'Göğüs',
        equipment: 'Dumbbell',
        targetMuscle: 'Üst Göğüs',
      },
    ];
    const [cand] = getExerciseSubstitutes(source, pool);
    expect(cand.patternMatch).toBe('EXACT');
    expect(cand.matchScore).toBeLessThanOrEqual(45);
    expect(cand.matchReason).toContain('Farklı birincil kas grubu');
  });

  it('applies equipment leverage ratios only when movement pattern matches exactly', () => {
    // Dumbbell -> Barbell (2.2x): Incline Dumbbell Press (30 kg) -> Barbell Bench Press (65 kg)
    const inclineResult = getExerciseSubstitutes(inclineSource, chestPool);
    const bench = inclineResult.find(c => c.exercise.id === 'e3')!;
    expect(bench.recommendedStartingWeight).toBe(65);

    // Barbell -> Machine (1.05x): Barbell Bench Press (100 kg) -> Bench Press MCH (105 kg)
    const [machine] = getExerciseSubstitutes(
      {
        name: 'Barbell Bench Press',
        category: 'Göğüs',
        equipment: 'Barbell',
        targetMuscle: 'Orta Göğüs',
        lastWeight: 100,
        lastReps: 8,
      },
      [
        {
          id: 'm1',
          name: 'Bench Press MCH',
          category: 'Göğüs',
          equipment: 'Makine',
          targetMuscle: 'Orta Göğüs',
        },
      ]
    );
    expect(machine.recommendedStartingWeight).toBe(105);
    expect(machine.matchScore).toBeGreaterThanOrEqual(80);
  });

  it('resolves targetMuscle from the library when caller omits it (ActiveWorkoutModal / RoutineBuilderModal)', () => {
    const result = getExerciseSubstitutes(
      {
        id: 'ex_seated_cable_row',
        name: 'Seated Cable Row',
        category: 'Sırt',
        equipment: 'Kablo',
        lastWeight: 60,
        lastReps: 10,
      },
      INITIAL_EXERCISES
    );
    const facePull = result.find(c => c.exercise.name === 'Face Pull')!;
    const latPulldown = result.find(c => c.exercise.name === 'Lat Pulldown')!;
    expect(facePull.matchScore).toBeLessThanOrEqual(35);
    expect(latPulldown.matchScore).toBeGreaterThanOrEqual(55);
    expect(latPulldown.matchScore).toBeLessThanOrEqual(60);
  });

  it('discards higher-axial candidates when lowerAxialOnly is requested', () => {
    const legsPool: Exercise[] = [
      { id: 'd1', name: 'Barbell Deadlift', category: 'Bacak', equipment: 'Barbell', targetMuscle: 'Arka Zincir & Bel' },
      { id: 'h1', name: 'Hack Squat Machine', category: 'Bacak', equipment: 'Makine', targetMuscle: 'Ön Bacak (Quadriceps)' },
      { id: 'b1', name: 'Bulgarian Split Squat', category: 'Bacak', equipment: 'Dumbbell', targetMuscle: 'Tek Bacak & Kalça' },
    ];
    const source = {
      name: 'Leg Press',
      category: 'Bacak' as const,
      equipment: 'Makine',
      targetMuscle: 'Ön Bacak & Kalça',
      lastWeight: 100,
      lastReps: 10,
    };

    const all = getExerciseSubstitutes(source, legsPool);
    expect(all[0].exercise.id).toBe('h1');
    expect(all[0].patternMatch).toBe('EXACT');

    const lowerAxial = getExerciseSubstitutes(source, legsPool, { lowerAxialOnly: true });
    expect(lowerAxial.map(c => c.exercise.id)).toEqual(['h1']);
  });

  it('caps the match score at 100 for identical-biomechanics twins', () => {
    const source = {
      name: 'Cable Crossover / Fly',
      category: 'Göğüs' as const,
      equipment: 'Kablo',
      targetMuscle: 'İç Göğüs',
      lastWeight: 40,
      lastReps: 12,
    };
    const candidates: Exercise[] = [
      { id: 'cf', name: 'Cable Fly', category: 'Göğüs', equipment: 'Kablo', targetMuscle: 'İç Göğüs' },
    ];
    const [fly] = getExerciseSubstitutes(source, candidates);
    expect(fly.matchScore).toBe(100);
    expect(fly.recommendedStartingWeight).toBe(40);
  });

  it('does not carry over load when swapping a heavy-axial hinge for an unrelated isolation', () => {
    const source = {
      name: 'Barbell Deadlift',
      category: 'Sırt' as const,
      equipment: 'Barbell',
      targetMuscle: 'Arka Zincir & Bel',
      lastWeight: 100,
      lastReps: 5,
    };
    const candidates: Exercise[] = [
      { id: 'cp', name: 'Cable Pullover', category: 'Sırt', equipment: 'Kablo', targetMuscle: 'Kanat (Latissimus)' },
    ];
    const [pullover] = getExerciseSubstitutes(source, candidates);
    expect(pullover.patternMatch).toBe('MISMATCH');
    expect(pullover.matchScore).toBeLessThanOrEqual(35);
    expect(pullover.recommendedStartingWeight).toBe(0);
  });

  it('recommends zero weight when the source has no load history', () => {
    const result = getExerciseSubstitutes(
      { name: 'Incline Dumbbell Press', category: 'Göğüs' },
      chestPool
    );
    expect(result.length).toBeGreaterThan(0);
    result.forEach(c => expect(c.recommendedStartingWeight).toBe(0));
  });

  it('returns an empty list when pool is empty', () => {
    const result = getExerciseSubstitutes(inclineSource, []);
    expect(result).toEqual([]);
  });
});
