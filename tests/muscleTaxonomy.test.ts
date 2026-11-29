import { describe, it, expect } from 'vitest';
import { INITIAL_EXERCISES } from '../src/data/exerciseLibrary';
import { Exercise, MuscleCategory } from '../src/types/fitness';
import { classifyMovementPattern } from '../src/services/movementPattern';
import {
  SUB_MUSCLES,
  SUB_MUSCLE_LABELS_TR,
  MUSCLE_GROUP_SUB_MUSCLES,
  areSubMusclesAdjacent,
  classifySubMuscles,
  formatSubMusclesTR,
  isUnknownMuscleSet,
  resolveExerciseMuscles,
} from '../src/services/muscleTaxonomy';

const byId = (id: string): Exercise => {
  const found = INITIAL_EXERCISES.find(ex => ex.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};

const musclesOf = (id: string) => resolveExerciseMuscles(byId(id));

describe('sub-muscle taxonomy', () => {
  it('defines every sub-muscle from the owner spec exactly once, plus UNKNOWN', () => {
    expect([...SUB_MUSCLES].sort()).toEqual(
      [
        'abs',
        'adductors',
        'biceps',
        'calves',
        'forearms',
        'front-delt',
        'glutes',
        'hamstrings',
        'lats',
        'lower-traps',
        'mid-pec',
        'mid-traps',
        'quads',
        'rear-delt',
        'rotator-cuff',
        'side-delt',
        'tibialis',
        'triceps',
        'unknown',
        'upper-pec',
        'upper-traps',
      ].sort()
    );
    for (const m of SUB_MUSCLES) {
      expect(SUB_MUSCLE_LABELS_TR[m], m).toBeTruthy();
    }
  });

  it('keeps the rear delt in SHOULDERS and lists it in back only as a secondary contributor', () => {
    expect(MUSCLE_GROUP_SUB_MUSCLES.Omuz).toContain('rear-delt');
    expect(MUSCLE_GROUP_SUB_MUSCLES.Sırt).not.toContain('rear-delt');
    // The only rear-delt-led lifts are shoulder movements...
    const rearDeltLed = INITIAL_EXERCISES.filter(ex =>
      resolveExerciseMuscles(ex).primaryMuscles.includes('rear-delt')
    );
    expect(rearDeltLed.map(ex => ex.name).sort()).toEqual(['Face Pull', 'Reverse Fly']);
    for (const ex of rearDeltLed) {
      expect(classifyMovementPattern(ex), ex.name).toBe('REAR_DELT');
    }

    // ...and no row is ever classified as rear-delt work.
    const rowPrimaries = INITIAL_EXERCISES.filter(ex => /\brow\b/i.test(ex.name)).flatMap(
      ex => resolveExerciseMuscles(ex).primaryMuscles
    );
    expect(rowPrimaries).not.toContain('rear-delt');
  });

  it('keeps abs and the four leg groups unsplit where the owner said so', () => {
    expect(MUSCLE_GROUP_SUB_MUSCLES.Karın).toEqual(['abs']);
    expect(MUSCLE_GROUP_SUB_MUSCLES.Bacak).toEqual(
      expect.arrayContaining(['quads', 'adductors', 'hamstrings', 'glutes', 'calves', 'tibialis'])
    );
  });

  it('treats region-adjacent muscles as partial overlap only, never as the same muscle', () => {
    expect(areSubMusclesAdjacent('upper-pec', 'mid-pec')).toBe(true);
    expect(areSubMusclesAdjacent('front-delt', 'side-delt')).toBe(true);
    expect(areSubMusclesAdjacent('hamstrings', 'quads')).toBe(false);
    expect(areSubMusclesAdjacent('lats', 'mid-traps')).toBe(false);
    expect(areSubMusclesAdjacent('rear-delt', 'mid-traps')).toBe(false);
  });
});

describe('exercise library migration', () => {
  it('gives every exercise at least one primary sub-muscle', () => {
    for (const ex of INITIAL_EXERCISES) {
      expect(ex.primaryMuscles, `${ex.name} is missing primaryMuscles`).toBeDefined();
      expect(ex.primaryMuscles!.length, `${ex.name} has no primary muscle`).toBeGreaterThan(0);
    }
  });

  it('marks only non-resistance cardio apparatus as UNKNOWN', () => {
    for (const ex of INITIAL_EXERCISES) {
      const { primaryMuscles } = resolveExerciseMuscles(ex);
      if (ex.category === 'Kardiyo') {
        expect(isUnknownMuscleSet(primaryMuscles), `${ex.name}`).toBe(true);
      } else {
        expect(isUnknownMuscleSet(primaryMuscles), `${ex.name} (${ex.category}) is UNKNOWN`).toBe(false);
      }
    }
  });

  it('never repeats a muscle as both primary and secondary', () => {
    for (const ex of INITIAL_EXERCISES) {
      const { primaryMuscles, secondaryMuscles } = resolveExerciseMuscles(ex);
      for (const m of secondaryMuscles) {
        expect(primaryMuscles, `${ex.name}: ${m}`).not.toContain(m);
      }
    }
  });

  it('maps the active exercises to the muscles the anatomy says they train', () => {
    const expectations: Array<[string, string[], string[]]> = [
      // Rows: lats + middle traps
      ['ex_seated_cable_row', ['lats', 'mid-traps'], ['biceps', 'rear-delt']],
      ['ex_tbar_row', ['lats', 'mid-traps'], ['biceps', 'rear-delt']],
      ['ex_db_row', ['lats', 'mid-traps'], ['biceps', 'rear-delt']],
      // Vertical pulls: lats, biceps assist
      ['ex_lat_pulldown', ['lats'], ['biceps', 'mid-traps']],
      ['ex_pullup', ['lats'], ['biceps', 'mid-traps']],
      // Pullovers (Keenan Flap sagittal & frontal): lats primary, lower-traps + biceps secondary
      ['ex_sagittal_keenan_flap', ['lats'], ['lower-traps', 'biceps']],
      ['ex_frontal_keenan_flap', ['lats'], ['lower-traps', 'biceps']],
      // Face pull & reverse fly: rear delt is the prime mover
      ['ex_face_pull', ['rear-delt'], ['mid-traps', 'rotator-cuff']],
      ['ex_reverse_fly', ['rear-delt'], ['mid-traps']],
      // Shrugs: Barbell Shrug is upper-traps; Kelso Shrug is mid-traps
      ['ex_barbell_shrug', ['upper-traps'], ['forearms']],
      ['ex_kelso_shrug', ['mid-traps'], ['lower-traps', 'rear-delt']],
      // Presses
      ['ex_barbell_bench', ['mid-pec'], ['triceps', 'front-delt']],
      ['ex_incline_barbell_bench', ['upper-pec'], ['mid-pec', 'front-delt', 'triceps']],
      ['ex_shoulders_1', ['front-delt'], ['side-delt', 'triceps']],
      ['ex_db_lateral_raise', ['side-delt'], ['upper-traps']],
      // Legs
      ['ex_legs_1', ['quads'], ['glutes', 'adductors']],
      ['ex_leg_extension', ['quads'], []],
      ['ex_leg_curl', ['hamstrings'], ['glutes', 'calves']],
      ['ex_hip_thrust', ['glutes'], ['hamstrings']],
      ['ex_seated_calf_raise', ['calves'], ['tibialis']],
      ['ex_anterior_tibialis_raise', ['tibialis'], ['calves']],
      ['ex_hip_adductor', ['adductors'], ['glutes']],
      // Arms
      ['ex_biceps_curl', ['biceps'], ['forearms']],
      ['ex_bayesian_cable_curl', ['biceps'], ['forearms']],
      ['ex_rope_pushdown', ['triceps'], []],
      ['ex_jm_press', ['triceps'], ['mid-pec', 'front-delt']],
      ['ex_reverse_barbell_curl', ['forearms'], ['biceps']],
    ];

    for (const [id, primary, secondary] of expectations) {
      const muscles = musclesOf(id);
      expect(muscles.primaryMuscles, id).toEqual(primary);
      expect(muscles.secondaryMuscles, id).toEqual(secondary);
    }
  });

  it('includes science-based exercises with unilateral flags, search-friendly names, and biomechanical notes', () => {
    const sagittal = byId('ex_sagittal_keenan_flap');
    const frontal = byId('ex_frontal_keenan_flap');
    const kelso = byId('ex_kelso_shrug');
    const bayesian = byId('ex_bayesian_cable_curl');
    const jm = byId('ex_jm_press');

    expect(sagittal.name.toLowerCase()).toContain('keenan flap');
    expect(sagittal.name.toLowerCase()).toContain('sagittal');
    expect(sagittal.unilateral).toBe(true);
    expect(classifyMovementPattern(sagittal)).toBe('PULLOVER');

    expect(frontal.name.toLowerCase()).toContain('keenan flap');
    expect(frontal.name.toLowerCase()).toContain('frontal');
    expect(frontal.unilateral).toBe(true);
    expect(frontal.instructions?.toLowerCase()).toContain('adduksiyon');
    expect(classifyMovementPattern(frontal)).toBe('PULLOVER');

    expect(kelso.name.toLowerCase()).toContain('kelso shrug');
    expect(classifyMovementPattern(kelso)).toBe('SHRUG');
    expect(kelso.primaryMuscles).toEqual(['mid-traps']);

    expect(bayesian.name.toLowerCase()).toContain('bayesian');
    expect(bayesian.unilateral).toBe(true);
    expect(classifyMovementPattern(bayesian)).toBe('BICEP_CURL');

    expect(jm.name.toLowerCase()).toContain('jm press');
    expect(classifyMovementPattern(jm)).toBe('TRICEP_EXTENSION');
  });
});

describe('classifySubMuscles', () => {
  it('seeds a custom exercise from name/keywords and stays honest when it cannot', () => {
    expect(classifySubMuscles({ name: 'Cable Row', category: 'Sırt', equipment: 'Kablo' }).primaryMuscles).toEqual([
      'lats',
      'mid-traps',
    ]);
    expect(classifySubMuscles({ name: 'Incline Smith Press', category: 'Göğüs', equipment: 'Makine' }).primaryMuscles).toEqual([
      'upper-pec',
    ]);
    expect(classifySubMuscles({ name: 'Kelso Shrug', category: 'Sırt', equipment: 'Makine' })).toEqual({
      primaryMuscles: ['mid-traps'],
      secondaryMuscles: ['lower-traps', 'rear-delt'],
    });
    expect(classifySubMuscles({ name: 'Keenan Flap', category: 'Sırt', equipment: 'Kablo' })).toEqual({
      primaryMuscles: ['lats'],
      secondaryMuscles: ['lower-traps', 'biceps'],
    });
    expect(classifySubMuscles({ name: 'JM Press', category: 'Arka Kol', equipment: 'Barbell' })).toEqual({
      primaryMuscles: ['triceps'],
      secondaryMuscles: ['mid-pec', 'front-delt'],
    });
    expect(
      classifySubMuscles({ name: 'Bilinmeyen Alet', category: 'Kardiyo', equipment: 'Kardiyo Cihazı' }).primaryMuscles
    ).toEqual(['unknown']);
    expect(classifySubMuscles({ name: 'Zzz', category: 'Kardiyo', equipment: 'Diğer' }).primaryMuscles).toEqual([
      'unknown',
    ]);
  });

  it('does not read an incline curl or a glute kickback as chest / triceps work', () => {
    expect(classifySubMuscles({ name: 'Incline Dumbbell Curl', category: 'Ön Kol', equipment: 'Dumbbell' }).primaryMuscles).toEqual([
      'biceps',
    ]);
    expect(
      classifySubMuscles({ name: 'Cable Glute Kickback', category: 'Bacak', equipment: 'Kablo', targetMuscle: 'Kalça' })
        .primaryMuscles
    ).toEqual(['glutes']);
  });
});

describe('resolveExerciseMuscles', () => {
  it('prefers explicit fields over the classifier (the library is the authority)', () => {
    const resolved = resolveExerciseMuscles({
      name: 'Barbell Bench Press',
      category: 'Göğüs',
      primaryMuscles: ['upper-pec'],
      secondaryMuscles: ['triceps'],
    });
    expect(resolved.primaryMuscles).toEqual(['upper-pec']);
    expect(resolved.secondaryMuscles).toEqual(['triceps']);
  });

  it('falls back to the classifier for persisted custom exercises that predate the taxonomy', () => {
    const resolved = resolveExerciseMuscles({
      name: 'Seated Cable Row',
      category: 'Sırt',
      equipment: 'Kablo',
      targetMuscle: 'Orta Sırt & Kalınlık',
    });
    expect(resolved.primaryMuscles).toEqual(['lats', 'mid-traps']);
  });

  it('drops duplicate and unknown entries and formats Turkish labels', () => {
    const resolved = resolveExerciseMuscles({
      name: 'X',
      category: 'Sırt',
      primaryMuscles: ['lats', 'lats'],
      secondaryMuscles: ['lats', 'biceps'],
    });
    expect(resolved.primaryMuscles).toEqual(['lats']);
    expect(resolved.secondaryMuscles).toEqual(['biceps']);
    expect(formatSubMusclesTR(['lats', 'mid-traps', 'unknown'])).toBe('Kanat, Orta Trapez');
    expect(isUnknownMuscleSet(['unknown'])).toBe(true);
    expect(isUnknownMuscleSet([])).toBe(true);
    expect(isUnknownMuscleSet(['lats'])).toBe(false);
  });
});

describe('muscle group coverage', () => {
  it('maps every coarse category to at least one sub-muscle', () => {
    const categories: MuscleCategory[] = ['Göğüs', 'Sırt', 'Bacak', 'Omuz', 'Ön Kol', 'Arka Kol', 'Karın', 'Kardiyo'];
    for (const cat of categories) {
      expect(MUSCLE_GROUP_SUB_MUSCLES[cat].length, cat).toBeGreaterThan(0);
    }
  });
});
