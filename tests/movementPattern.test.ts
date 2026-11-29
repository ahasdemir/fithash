import { describe, it, expect } from 'vitest';
import {
  classifyMovementPattern,
  getPatternRelation,
  MovementPattern,
  MOVEMENT_PATTERN_LABELS_TR,
} from '../src/services/movementPattern';
import { INITIAL_EXERCISES } from '../src/data/exerciseLibrary';

const ALL_PATTERNS: MovementPattern[] = [
  'HORIZONTAL_PUSH',
  'VERTICAL_PUSH',
  'HORIZONTAL_PULL',
  'VERTICAL_PULL',
  'PULLOVER',
  'REAR_DELT',
  'FLYE',
  'LATERAL_RAISE',
  'SHRUG',
  'BICEP_CURL',
  'TRICEP_EXTENSION',
  'SQUAT',
  'HINGE',
  'LUNGE',
  'LEG_EXTENSION',
  'LEG_CURL',
  'CALF',
  'CORE',
  'CARRY',
  'UNKNOWN',
];

describe('classifyMovementPattern', () => {
  it('defines Turkish UI labels for all 20 canonical movement patterns', () => {
    for (const pattern of ALL_PATTERNS) {
      expect(MOVEMENT_PATTERN_LABELS_TR[pattern]).toBeTruthy();
    }
    expect(Object.keys(MOVEMENT_PATTERN_LABELS_TR)).toHaveLength(ALL_PATTERNS.length);
  });

  it('classifies representative exercises into every one of the 20 movement patterns', () => {
    const cases: Array<[Parameters<typeof classifyMovementPattern>[0], MovementPattern]> = [
      [{ name: 'Barbell Bench Press', equipment: 'Barbell', targetMuscle: 'Orta Göğüs', category: 'Göğüs' }, 'HORIZONTAL_PUSH'],
      [{ name: 'Incline Dumbbell Press', equipment: 'Dumbbell', targetMuscle: 'Üst Göğüs', category: 'Göğüs' }, 'HORIZONTAL_PUSH'],
      [{ name: 'Overhead Barbell Press (OHP)', equipment: 'Barbell', targetMuscle: 'Ön & Yan Omuz', category: 'Omuz' }, 'VERTICAL_PUSH'],
      [{ name: 'Seated Cable Row', equipment: 'Kablo', targetMuscle: 'Orta Sırt & Kalınlık', category: 'Sırt' }, 'HORIZONTAL_PULL'],
      [{ name: 'Lat Pulldown', equipment: 'Kablo', targetMuscle: 'Kanat (Latissimus)', category: 'Sırt' }, 'VERTICAL_PULL'],
      [{ name: 'Pull-Up', equipment: 'Vücut Ağırlığı', targetMuscle: 'Üst Sırt & Kanat', category: 'Sırt' }, 'VERTICAL_PULL'],
      [{ name: 'Keenan Flap (Sagittal)', equipment: 'Kablo', targetMuscle: 'Kanat (Latissimus · Unilateral)', category: 'Sırt' }, 'PULLOVER'],
      [{ name: 'Keenan Flap (Frontal)', equipment: 'Kablo', targetMuscle: 'Kanat (Latissimus · Adduksiyon / Unilateral)', category: 'Sırt' }, 'PULLOVER'],
      [{ name: 'Face Pull', equipment: 'Kablo', targetMuscle: 'Üst Sırt & Arka Omuz', category: 'Sırt' }, 'REAR_DELT'],
      [{ name: 'Reverse Fly', equipment: 'Makine', targetMuscle: 'Arka Omuz', category: 'Omuz' }, 'REAR_DELT'],
      [{ name: 'Cable Crossover / Fly', equipment: 'Kablo', targetMuscle: 'Alt & İç Göğüs', category: 'Göğüs' }, 'FLYE'],
      [{ name: 'Cable Lateral Raise', equipment: 'Kablo', targetMuscle: 'Yan Omuz İzolasyon', category: 'Omuz' }, 'LATERAL_RAISE'],
      [{ name: 'Barbell Shrug', equipment: 'Barbell', targetMuscle: 'Trapezler', category: 'Omuz' }, 'SHRUG'],
      [{ name: 'Kelso Shrug', equipment: 'Makine', targetMuscle: 'Orta Trapez (Skapular Retraksiyon)', category: 'Sırt' }, 'SHRUG'],
      [{ name: 'Barbell Curl', equipment: 'Barbell', targetMuscle: 'Biceps Hacim', category: 'Ön Kol' }, 'BICEP_CURL'],
      [{ name: 'Bayesian Cable Curl', equipment: 'Kablo', targetMuscle: 'Biceps Uzun Baş (Unilateral)', category: 'Ön Kol' }, 'BICEP_CURL'],
      [{ name: 'Rope Pushdown', equipment: 'Kablo', targetMuscle: 'Triceps', category: 'Arka Kol' }, 'TRICEP_EXTENSION'],
      [{ name: 'JM Press', equipment: 'Barbell', targetMuscle: 'Triceps (Hibrit Bench / Skullcrusher)', category: 'Arka Kol' }, 'TRICEP_EXTENSION'],
      [{ name: 'Barbell Back Squat', equipment: 'Barbell', targetMuscle: 'Ön Bacak & Kalça', category: 'Bacak' }, 'SQUAT'],
      [{ name: 'Romanian Deadlift (RDL)', equipment: 'Barbell', targetMuscle: 'Bel & Arka Bacak', category: 'Sırt' }, 'HINGE'],
      [{ name: 'Bulgarian Split Squat', equipment: 'Dumbbell', targetMuscle: 'Tek Bacak & Kalça', category: 'Bacak' }, 'LUNGE'],
      [{ name: 'Leg Extension', equipment: 'Makine', targetMuscle: 'Ön Bacak İzolasyon', category: 'Bacak' }, 'LEG_EXTENSION'],
      [{ name: 'Leg Curl', equipment: 'Makine', targetMuscle: 'Arka Bacak (Hamstrings)', category: 'Bacak' }, 'LEG_CURL'],
      [{ name: 'Standing Calf Raise', equipment: 'Makine', targetMuscle: 'Gastrocnemius (Üst Kalf)', category: 'Bacak' }, 'CALF'],
      [{ name: 'Plank', equipment: 'Vücut Ağırlığı', targetMuscle: 'Derin Core', category: 'Karın' }, 'CORE'],
      [{ name: 'Farmer Carry', equipment: 'Dumbbell', targetMuscle: 'Trapez & Core', category: 'Sırt' }, 'CARRY'],
      [{ name: 'Sled Push', equipment: 'Diğer', targetMuscle: 'Tüm Bacak, Kalça & Kardiyo', category: 'Kardiyo' }, 'CARRY'],
      [{ name: 'Koşu Bandı', equipment: 'Kardiyo Cihazı', targetMuscle: 'Kardiyovasküler', category: 'Kardiyo' }, 'UNKNOWN'],
      [{ name: 'Özel Hareket', equipment: 'Diğer' }, 'UNKNOWN'],
    ];

    for (const [input, expected] of cases) {
      expect(classifyMovementPattern(input), `for "${input.name}"`).toBe(expected);
    }
  });

  it('handles keyword-collision edge cases via strict rule precedence', () => {
    expect(classifyMovementPattern({ name: 'Calf Raise (Hacksquat)', category: 'Bacak', equipment: 'Makine' })).toBe('CALF');
    expect(classifyMovementPattern({ name: 'Leg Press Calf Raise', category: 'Bacak', equipment: 'Makine' })).toBe('CALF');
    expect(classifyMovementPattern({ name: 'Reverse Fly', category: 'Omuz', equipment: 'Makine', targetMuscle: 'Arka Omuz' })).toBe('REAR_DELT');
    expect(classifyMovementPattern({ name: 'Barbell Upright Row', category: 'Omuz', equipment: 'Barbell', targetMuscle: 'Yan Omuz & Trapez' })).toBe('LATERAL_RAISE');
    expect(classifyMovementPattern({ name: 'Pallof Press', category: 'Karın', equipment: 'Kablo' })).toBe('CORE');
    expect(classifyMovementPattern({ name: 'Decline Bench Crunch', category: 'Karın', equipment: 'Vücut Ağırlığı' })).toBe('CORE');
    expect(classifyMovementPattern({ name: 'Triceps Press MCH', category: 'Arka Kol', equipment: 'Makine' })).toBe('TRICEP_EXTENSION');
    expect(classifyMovementPattern({ name: 'Close-Grip Bench Press', category: 'Arka Kol', equipment: 'Barbell', targetMuscle: 'Triceps & İç Göğüs' })).toBe('HORIZONTAL_PUSH');
    expect(classifyMovementPattern({ name: 'Narrow Grip Bench Press', category: 'Göğüs', equipment: 'Barbell' })).toBe('HORIZONTAL_PUSH');
    expect(classifyMovementPattern({ name: 'Assisted Dip & Pull-Up Machine', category: 'Sırt', equipment: 'Makine', targetMuscle: 'Kanat, Göğüs & Triceps' })).toBe('VERTICAL_PULL');
    expect(classifyMovementPattern({ name: 'Back Extension (Hyperextension)', category: 'Sırt', equipment: 'Vücut Ağırlığı' })).toBe('HINGE');
    expect(classifyMovementPattern({ name: 'Seated Leg Curl', category: 'Bacak', equipment: 'Makine' })).toBe('LEG_CURL');
    expect(classifyMovementPattern({ name: 'Kürek Ergometresi', category: 'Kardiyo', equipment: 'Kardiyo Cihazı' })).toBe('UNKNOWN');
    expect(classifyMovementPattern({ name: 'Machine Pullover', category: 'Sırt', equipment: 'Makine', targetMuscle: 'Kanat (Latissimus) & Göğüs Kafesi' })).toBe('PULLOVER');
    expect(classifyMovementPattern({ name: 'Straight-Arm Cable Pulldown', category: 'Sırt', equipment: 'Kablo', targetMuscle: 'Kanat (Latissimus)' })).toBe('PULLOVER');
    expect(classifyMovementPattern({ name: 'Dumbbell Pullover', category: 'Göğüs', equipment: 'Dumbbell', targetMuscle: 'Üst Göğüs & Latissimus' })).toBe('FLYE');
  });

  it('classifies every exercise in INITIAL_EXERCISES without leaving resistance lifts UNKNOWN', () => {
    const allowedUnknown = new Set([
      'Hip Abductor Machine',
      'Hip Adductor Machine',
      'Anterior Tibialis Raise',
      'Dumbbell Front Raise',
    ]);

    for (const ex of INITIAL_EXERCISES) {
      const pattern = classifyMovementPattern(ex);
      expect(ALL_PATTERNS).toContain(pattern);
      if (ex.category !== 'Kardiyo' && !allowedUnknown.has(ex.name)) {
        expect(pattern, `"${ex.name}" (${ex.category}) should not be UNKNOWN`).not.toBe('UNKNOWN');
      }
    }
  });
});

describe('getPatternRelation', () => {
  it('marks identical non-UNKNOWN patterns as EXACT and UNKNOWN as MISMATCH', () => {
    expect(getPatternRelation('HORIZONTAL_PULL', 'HORIZONTAL_PULL')).toBe('EXACT');
    expect(getPatternRelation('VERTICAL_PULL', 'VERTICAL_PULL')).toBe('EXACT');
    expect(getPatternRelation('PULLOVER', 'PULLOVER')).toBe('EXACT');
    expect(getPatternRelation('UNKNOWN', 'UNKNOWN')).toBe('MISMATCH');
    expect(getPatternRelation('HORIZONTAL_PULL', 'UNKNOWN')).toBe('MISMATCH');
  });

  it('recognizes biomechanically adjacent pairs as RELATED and unrelated pairs as MISMATCH', () => {
    expect(getPatternRelation('HORIZONTAL_PULL', 'VERTICAL_PULL')).toBe('RELATED');
    expect(getPatternRelation('VERTICAL_PULL', 'HORIZONTAL_PULL')).toBe('RELATED');
    expect(getPatternRelation('PULLOVER', 'VERTICAL_PULL')).toBe('RELATED');
    expect(getPatternRelation('VERTICAL_PULL', 'PULLOVER')).toBe('RELATED');
    expect(getPatternRelation('HORIZONTAL_PUSH', 'FLYE')).toBe('RELATED');
    expect(getPatternRelation('HINGE', 'LEG_CURL')).toBe('RELATED');
    expect(getPatternRelation('SQUAT', 'LUNGE')).toBe('RELATED');
    // Quad-dominant isolation vs. quad-dominant squat: same prime mover, adjacent pattern.
    expect(getPatternRelation('LEG_EXTENSION', 'SQUAT')).toBe('RELATED');
    expect(getPatternRelation('LEG_EXTENSION', 'LUNGE')).toBe('RELATED');

    expect(getPatternRelation('HORIZONTAL_PULL', 'REAR_DELT')).toBe('MISMATCH');
    expect(getPatternRelation('LEG_CURL', 'LEG_EXTENSION')).toBe('MISMATCH');
    expect(getPatternRelation('HORIZONTAL_PULL', 'HINGE')).toBe('MISMATCH');
    expect(getPatternRelation('SQUAT', 'HINGE')).toBe('MISMATCH');
    expect(getPatternRelation('VERTICAL_PUSH', 'LATERAL_RAISE')).toBe('MISMATCH');
    expect(getPatternRelation('SHRUG', 'HORIZONTAL_PULL')).toBe('MISMATCH');
    expect(getPatternRelation('PULLOVER', 'HINGE')).toBe('MISMATCH');
  });
});
