import { describe, it, expect } from 'vitest';
import { getExerciseSubstitutes } from '../src/services/exerciseSubstitutionService';
import { INITIAL_EXERCISES } from '../src/data/exerciseLibrary';
import { getExercises } from '../src/services/storage';
import { Exercise } from '../src/types/fitness';

const byName = (name: string): Exercise => {
  const found = INITIAL_EXERCISES.find(ex => ex.name === name);
  if (!found) throw new Error(`Exercise not found in library: ${name}`);
  return found;
};

const subsFor = (name: string) =>
  getExerciseSubstitutes({ ...byName(name), lastWeight: 60, lastReps: 10, lastRir: 1 }, INITIAL_EXERCISES);

const chestPool: Exercise[] = [
  { id: 'src', name: 'Incline Dumbbell Press', category: 'Göğüs', equipment: 'Dumbbell', targetMuscle: 'Üst Göğüs', primaryMuscles: ['upper-pec'], secondaryMuscles: ['mid-pec'] },
  { id: 'e1', name: 'Dumbbell Flye', category: 'Göğüs', equipment: 'Dumbbell', targetMuscle: 'Göğüs İzolasyon', primaryMuscles: ['mid-pec'], secondaryMuscles: ['front-delt'] },
  { id: 'e2', name: 'Cable Crossover / Fly', category: 'Göğüs', equipment: 'Kablo', targetMuscle: 'Alt & İç Göğüs', primaryMuscles: ['mid-pec'], secondaryMuscles: ['front-delt'] },
  { id: 'e3', name: 'Barbell Bench Press', category: 'Göğüs', equipment: 'Barbell', targetMuscle: 'Orta Göğüs', primaryMuscles: ['mid-pec'], secondaryMuscles: ['triceps'] },
  // Same name as the source but different id: must be excluded.
  { id: 'e5', name: 'Incline Dumbbell Press', category: 'Göğüs', equipment: 'Makine', targetMuscle: 'Üst Göğüs', primaryMuscles: ['upper-pec'] },
  // Unrelated cross-category exercise: must be excluded from the pool.
  { id: 'e4', name: 'Barbell Back Squat', category: 'Bacak', equipment: 'Barbell', targetMuscle: 'Ön Bacak & Kalça', primaryMuscles: ['quads'], secondaryMuscles: ['glutes'] },
];

const inclineSource = {
  id: 'src',
  name: 'Incline Dumbbell Press',
  category: 'Göğüs' as const,
  equipment: 'Dumbbell',
  targetMuscle: 'Üst Göğüs',
  primaryMuscles: ['upper-pec' as const],
  secondaryMuscles: ['mid-pec' as const],
  lastWeight: 30,
  lastReps: 10,
  lastRir: 1,
};

describe('getExerciseSubstitutes — the eight required pairs', () => {
  it('1. Seated Cable Row -> Face Pull: <= 40 (capped 35), not in the top 3, labelled different pattern, no weight', () => {
    const result = subsFor('Seated Cable Row');

    const idx = result.findIndex(c => c.exercise.name === 'Face Pull');
    expect(idx).toBeGreaterThanOrEqual(3);

    const facePull = result[idx];
    expect(facePull.matchScore).toBeLessThanOrEqual(40);
    expect(facePull.matchScore).toBeLessThanOrEqual(35);
    expect(facePull.patternMatch).toBe('MISMATCH');
    expect(facePull.primaryOverlap).toBe('NONE');
    expect(facePull.isLessSuitable).toBe(true);
    expect(facePull.matchReason).toContain('Farklı hareket modeli');
    expect(facePull.recommendedStartingWeight).toBe(0);
    // Rear delt is a shoulder muscle, not a back muscle: it must never sit in the row pool.
    expect(facePull.primaryMuscles).toEqual(['rear-delt']);

    result.slice(0, 3).forEach(c => {
      expect(c.movementPattern).toBe('HORIZONTAL_PULL');
      expect(c.patternMatch).toBe('EXACT');
      expect(c.isLessSuitable).toBe(false);
    });
  });

  it('2. Seated Cable Row -> Lat Pulldown: 55-75, related pattern, shared lats, no weight carry-over', () => {
    const pulldown = subsFor('Seated Cable Row').find(c => c.exercise.name === 'Lat Pulldown');
    expect(pulldown).toBeDefined();
    expect(pulldown!.matchScore).toBeGreaterThanOrEqual(55);
    expect(pulldown!.matchScore).toBeLessThanOrEqual(75);
    expect(pulldown!.patternMatch).toBe('RELATED');
    expect(pulldown!.primaryOverlap).toBe('PARTIAL');
    expect(pulldown!.sharedPrimaryMuscles).toContain('lats');
    expect(pulldown!.isLessSuitable).toBe(false);
    expect(pulldown!.recommendedStartingWeight).toBe(0);
  });

  it('3. Bench Press -> Incline Press: 60-80, same pattern but a different pec region', () => {
    const result = subsFor('Barbell Bench Press');

    for (const name of ['Incline Barbell Bench Press', 'Incline Press MCH']) {
      const incline = result.find(c => c.exercise.name === name);
      expect(incline, name).toBeDefined();
      expect(incline!.matchScore).toBeGreaterThanOrEqual(60);
      expect(incline!.matchScore).toBeLessThanOrEqual(80);
      expect(incline!.patternMatch).toBe('EXACT');
      // Different region: partial overlap, so the load is NOT carried over.
      expect(incline!.primaryOverlap).toBe('PARTIAL');
      expect(incline!.primaryMuscles).toContain('upper-pec');
      expect(incline!.recommendedStartingWeight).toBe(0);
    }
  });

  it('4. Bench Press -> Cable Fly: 45-65, same region but a different pattern, below the press variants', () => {
    const result = subsFor('Barbell Bench Press');

    const cableFly = result.find(c => c.exercise.name === 'Cable Crossover / Fly');
    const benchMch = result.find(c => c.exercise.name === 'Bench Press MCH');
    const inclineBarbell = result.find(c => c.exercise.name === 'Incline Barbell Bench Press');

    expect(cableFly).toBeDefined();
    expect(cableFly!.matchScore).toBeGreaterThanOrEqual(45);
    expect(cableFly!.matchScore).toBeLessThanOrEqual(65);
    expect(cableFly!.matchScore).toBeLessThanOrEqual(60);
    expect(cableFly!.patternMatch).toBe('RELATED');
    expect(cableFly!.primaryOverlap).toBe('FULL');
    expect(cableFly!.isLessSuitable).toBe(false);
    expect(cableFly!.recommendedStartingWeight).toBe(0);

    expect(benchMch!.matchScore).toBeGreaterThan(cableFly!.matchScore);
    expect(inclineBarbell!.matchScore).toBeGreaterThan(cableFly!.matchScore);
  });

  it('5. Leg Extension -> Squat: 55-75, shared quads primary, different pattern', () => {
    const result = subsFor('Leg Extension');

    const squat = result.find(c => c.exercise.name === 'Barbell Back Squat');
    expect(squat).toBeDefined();
    expect(squat!.matchScore).toBeGreaterThanOrEqual(55);
    expect(squat!.matchScore).toBeLessThanOrEqual(75);
    expect(squat!.patternMatch).toBe('RELATED');
    expect(squat!.primaryOverlap).toBe('FULL');
    expect(squat!.sharedPrimaryMuscles).toEqual(['quads']);
    expect(squat!.isLessSuitable).toBe(false);
    expect(squat!.recommendedStartingWeight).toBe(0);
  });

  it('6. Leg Curl -> Leg Extension: <= 40 (hamstrings vs quads, different pattern)', () => {
    const legExt = subsFor('Leg Curl').find(c => c.exercise.name === 'Leg Extension');
    expect(legExt).toBeDefined();
    expect(legExt!.matchScore).toBeLessThanOrEqual(40);
    expect(legExt!.patternMatch).toBe('MISMATCH');
    expect(legExt!.primaryOverlap).toBe('NONE');
    expect(legExt!.isLessSuitable).toBe(true);
    expect(legExt!.recommendedStartingWeight).toBe(0);
  });

  it('7. Shrug -> Seated Cable Row: low score, different pattern and different primary', () => {
    const row = subsFor('Barbell Shrug').find(c => c.exercise.name === 'Seated Cable Row');
    expect(row).toBeDefined();
    expect(row!.matchScore).toBeLessThanOrEqual(40);
    expect(row!.patternMatch).toBe('MISMATCH');
    expect(row!.isLessSuitable).toBe(true);
    expect(row!.recommendedStartingWeight).toBe(0);

    // The only real substitute for a shrug is other direct trap work.
    const traps = subsFor('Barbell Shrug')[0];
    expect(traps.exercise.name).toBe('Dumbbell Shrug');
    expect(traps.matchScore).toBeGreaterThanOrEqual(80);
  });

  it('8. Invariant: no candidate above 60 without an exact pattern match, ever', () => {
    for (const src of INITIAL_EXERCISES) {
      const subs = getExerciseSubstitutes({ ...src, lastWeight: 60, lastReps: 10 }, INITIAL_EXERCISES);
      for (const c of subs) {
        if (c.patternMatch !== 'EXACT') {
          expect(c.matchScore, `${src.name} -> ${c.exercise.name} (${c.patternMatch})`).toBeLessThanOrEqual(60);
          expect(c.recommendedStartingWeight, `${src.name} -> ${c.exercise.name}`).toBe(0);
        }
        if (c.patternMatch === 'MISMATCH') {
          expect(c.matchScore).toBeLessThanOrEqual(35);
          expect(c.isLessSuitable).toBe(true);
          expect(c.matchReason).toContain('Farklı hareket modeli');
        }
        if (c.primaryOverlap === 'NONE') {
          expect(c.matchScore, `${src.name} -> ${c.exercise.name} has no shared primary`).toBeLessThanOrEqual(40);
        }
        if (c.recommendedStartingWeight > 0) {
          expect(c.patternMatch).toBe('EXACT');
          expect(c.primaryOverlap).toBe('FULL');
        }
      }
    }
  });
});

describe('getExerciseSubstitutes — new science-based library exercises', () => {
  it('exposes all five new exercises via getExercises() (picker source) and matches search terms', async () => {
    const all = await getExercises();
    const expectedNames = [
      'Keenan Flap (Sagittal)',
      'Keenan Flap (Frontal)',
      'Kelso Shrug',
      'Bayesian Cable Curl',
      'JM Press',
    ];
    for (const name of expectedNames) {
      expect(all.some(ex => ex.name === name), `missing ${name} in getExercises()`).toBe(true);
    }

    const search = (q: string) =>
      all.filter(
        ex =>
          ex.name.toLowerCase().includes(q) ||
          (ex.targetMuscle && ex.targetMuscle.toLowerCase().includes(q))
      );
    expect(search('keenan').map(e => e.name).sort()).toEqual([
      'Keenan Flap (Frontal)',
      'Keenan Flap (Sagittal)',
    ]);
    expect(search('kelso').map(e => e.name)).toContain('Kelso Shrug');
    expect(search('bayesian').map(e => e.name)).toContain('Bayesian Cable Curl');
    expect(search('jm press').map(e => e.name)).toContain('JM Press');
  });

  it('supports Sagittal & Frontal Keenan Flap as substitution sources with exact PULLOVER twins and RELATED vertical pulls', () => {
    const sagSubs = subsFor('Keenan Flap (Sagittal)');
    expect(sagSubs[0].exercise.name).toBe('Keenan Flap (Frontal)');
    expect(sagSubs[0].movementPattern).toBe('PULLOVER');
    expect(sagSubs[0].patternMatch).toBe('EXACT');
    expect(sagSubs[0].primaryOverlap).toBe('FULL');
    expect(sagSubs[0].matchScore).toBeGreaterThanOrEqual(90);

    const pulldown = sagSubs.find(c => c.exercise.name === 'Lat Pulldown');
    expect(pulldown).toBeDefined();
    expect(pulldown!.patternMatch).toBe('RELATED');
    expect(pulldown!.matchScore).toBeLessThanOrEqual(60);

    const frontSubs = subsFor('Keenan Flap (Frontal)');
    expect(frontSubs[0].exercise.name).toBe('Keenan Flap (Sagittal)');
    expect(frontSubs[0].patternMatch).toBe('EXACT');
  });

  it('supports Kelso Shrug as a source and distinguishes its mid-traps focus from upper-traps shrugs', () => {
    const kelsoSubs = subsFor('Kelso Shrug');
    const barbellShrug = kelsoSubs.find(c => c.exercise.name === 'Barbell Shrug');
    expect(barbellShrug).toBeDefined();
    expect(barbellShrug!.patternMatch).toBe('EXACT');
    expect(barbellShrug!.primaryOverlap).toBe('PARTIAL');
    expect(barbellShrug!.canCarryOverLoad).toBe(false);
    expect(barbellShrug!.recommendedStartingWeight).toBe(0);
  });

  it('supports Bayesian Cable Curl and JM Press as substitution sources', () => {
    const bayesianSubs = subsFor('Bayesian Cable Curl');
    expect(bayesianSubs.length).toBeGreaterThan(0);
    expect(bayesianSubs[0].movementPattern).toBe('BICEP_CURL');
    expect(bayesianSubs[0].patternMatch).toBe('EXACT');
    expect(bayesianSubs[0].primaryOverlap).toBe('FULL');
    expect(bayesianSubs.some(c => c.exercise.name === 'Incline Dumbbell Curl')).toBe(true);

    const jmSubs = subsFor('JM Press');
    expect(jmSubs.length).toBeGreaterThan(0);
    expect(jmSubs[0].movementPattern).toBe('TRICEP_EXTENSION');
    expect(jmSubs[0].patternMatch).toBe('EXACT');
    expect(jmSubs[0].primaryOverlap).toBe('FULL');
    expect(jmSubs.some(c => c.exercise.name === 'EZ-Bar Skullcrusher')).toBe(true);
  });
});

describe('getExerciseSubstitutes — taxonomy gates & pool filtering', () => {
  it('filters same-id, same-name and unrelated cross-category exercises out of the pool', () => {
    const result = getExerciseSubstitutes(inclineSource, chestPool);
    expect(result.map(c => c.exercise.id).sort()).toEqual(['e1', 'e2', 'e3']);
  });

  it('ranks an exact-pattern press above related flyes when swapping Incline Dumbbell Press', () => {
    const result = getExerciseSubstitutes(inclineSource, chestPool);
    expect(result[0].exercise.id).toBe('e3'); // Barbell Bench Press
    expect(result[0].patternMatch).toBe('EXACT');
    expect(result[0].matchScore).toBeGreaterThan(60);

    const flye = result.find(c => c.exercise.id === 'e1')!;
    expect(flye.patternMatch).toBe('RELATED');
    expect(flye.matchScore).toBeLessThanOrEqual(60);
    expect(flye.recommendedStartingWeight).toBe(0);
  });

  it('caps at 40 when the primary sub-muscles do not intersect, even on the same movement pattern', () => {
    const source = {
      name: 'Özel Göğüs Presi',
      category: 'Göğüs' as const,
      equipment: 'Dumbbell',
      targetMuscle: 'Ön Omuz',
      primaryMuscles: ['front-delt' as const],
    };
    const pool: Exercise[] = [
      {
        id: 'p1',
        name: 'Incline Dumbbell Press',
        category: 'Göğüs',
        equipment: 'Dumbbell',
        targetMuscle: 'Üst Göğüs',
        primaryMuscles: ['upper-pec'],
      },
    ];
    const [cand] = getExerciseSubstitutes(source, pool);
    expect(cand.patternMatch).toBe('EXACT');
    expect(cand.primaryOverlap).toBe('NONE');
    expect(cand.matchScore).toBeLessThanOrEqual(40);
    expect(cand.matchReason).toContain('Farklı birincil kas bölgesi');
    expect(cand.recommendedStartingWeight).toBe(0);
  });

  it('excludes exercises whose muscles are UNKNOWN instead of guessing them', () => {
    const pool: Exercise[] = [
      { id: 'u1', name: 'Gizemli Alet', category: 'Sırt', equipment: 'Makine', primaryMuscles: ['unknown'] },
      { id: 'u2', name: 'Lat Pulldown', category: 'Sırt', equipment: 'Kablo', primaryMuscles: ['lats'] },
    ];
    const result = getExerciseSubstitutes(
      { name: 'Seated Cable Row', category: 'Sırt', equipment: 'Kablo', primaryMuscles: ['lats', 'mid-traps'] },
      pool
    );
    expect(result.map(c => c.exercise.id)).toEqual(['u2']);
  });

  it('classifies legacy custom candidates that have no muscle fields yet', () => {
    const pool: Exercise[] = [
      // Persisted before the taxonomy: no primaryMuscles/secondaryMuscles.
      { id: 'legacy', name: 'Cable Row', category: 'Sırt', equipment: 'Kablo', targetMuscle: 'Orta Sırt' },
    ];
    const [legacy] = getExerciseSubstitutes(
      { name: 'Seated Cable Row', category: 'Sırt', equipment: 'Kablo', primaryMuscles: ['lats', 'mid-traps'] },
      pool
    );
    expect(legacy).toBeDefined();
    expect(legacy.primaryMuscles).toEqual(['lats', 'mid-traps']);
    expect(legacy.patternMatch).toBe('EXACT');
    expect(legacy.matchScore).toBeGreaterThan(60);
  });

  it('returns no substitutes for a source that cannot be classified', () => {
    const result = getExerciseSubstitutes(
      { name: 'Bilinmeyen Hareket', category: 'Kardiyo', equipment: 'Kardiyo Cihazı', primaryMuscles: ['unknown'] },
      INITIAL_EXERCISES
    );
    expect(result).toEqual([]);
  });

  it('applies equipment leverage ratios only when pattern matches AND primary overlap is full', () => {
    // Barbell -> Machine (1.05x) on a full mid-pec overlap: 100 kg -> 105 kg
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
          primaryMuscles: ['mid-pec'],
        },
      ]
    );
    expect(machine.recommendedStartingWeight).toBe(105);
    expect(machine.matchScore).toBeGreaterThanOrEqual(80);
    expect(machine.primaryOverlap).toBe('FULL');

    // Dumbbell -> Barbell on a *partial* (region-adjacent) overlap: no carry-over.
    const inclineBench = getExerciseSubstitutes(inclineSource, chestPool).find(c => c.exercise.id === 'e3')!;
    expect(inclineBench.patternMatch).toBe('EXACT');
    expect(inclineBench.primaryOverlap).toBe('PARTIAL');
    expect(inclineBench.recommendedStartingWeight).toBe(0);
  });

  it('resolves muscles from the library when the caller omits them (ActiveWorkoutModal / RoutineBuilderModal)', () => {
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
      { id: 'd1', name: 'Barbell Deadlift', category: 'Bacak', equipment: 'Barbell', targetMuscle: 'Arka Zincir & Bel', primaryMuscles: ['hamstrings'] },
      { id: 'h1', name: 'Hack Squat Machine', category: 'Bacak', equipment: 'Makine', targetMuscle: 'Ön Bacak (Quadriceps)', primaryMuscles: ['quads'] },
      { id: 'b1', name: 'Bulgarian Split Squat', category: 'Bacak', equipment: 'Dumbbell', targetMuscle: 'Tek Bacak & Kalça', primaryMuscles: ['quads'] },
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

  it('scores identical-biomechanics twins at 90+ and carries the load over', () => {
    const source = {
      name: 'Cable Crossover / Fly',
      category: 'Göğüs' as const,
      equipment: 'Kablo',
      targetMuscle: 'İç Göğüs',
      lastWeight: 40,
      lastReps: 12,
    };
    const candidates: Exercise[] = [
      { id: 'cf', name: 'Cable Fly', category: 'Göğüs', equipment: 'Kablo', targetMuscle: 'İç Göğüs', primaryMuscles: ['mid-pec'] },
    ];
    const [fly] = getExerciseSubstitutes(source, candidates);
    expect(fly.matchScore).toBeGreaterThanOrEqual(90);
    expect(fly.matchScore).toBeLessThanOrEqual(100);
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
      { id: 'cp', name: 'Cable Pullover', category: 'Sırt', equipment: 'Kablo', targetMuscle: 'Kanat (Latissimus)', primaryMuscles: ['lats'] },
    ];
    const [pullover] = getExerciseSubstitutes(source, candidates);
    expect(pullover.patternMatch).toBe('MISMATCH');
    expect(pullover.matchScore).toBeLessThanOrEqual(35);
    expect(pullover.recommendedStartingWeight).toBe(0);
  });

  it('recommends zero weight when the source has no load history', () => {
    const result = getExerciseSubstitutes({ name: 'Incline Dumbbell Press', category: 'Göğüs' }, chestPool);
    expect(result.length).toBeGreaterThan(0);
    result.forEach(c => expect(c.recommendedStartingWeight).toBe(0));
  });

  it('returns an empty list when pool is empty', () => {
    expect(getExerciseSubstitutes(inclineSource, [])).toEqual([]);
  });
});
