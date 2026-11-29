import { MuscleCategory } from '../types/fitness';
import { normalizeMovementText } from './movementPattern';
import type { SubMuscle } from '../types/fitness';

/**
 * Sub-muscle taxonomy (see docs/muscle-taxonomy.md).
 *
 * The coarse `MuscleCategory` stays as the UI grouping key; substitution matching
 * runs on primary sub-muscle overlap instead. Depth varies per group on purpose:
 * the anatomy supports splitting pecs, delts and trapezius, and does not support
 * splitting quads / hamstrings / glutes / calves further for matching purposes.
 */
export const SUB_MUSCLES: readonly SubMuscle[] = [
  'upper-pec',
  'mid-pec',
  'front-delt',
  'side-delt',
  'rear-delt',
  'upper-traps',
  'mid-traps',
  'lower-traps',
  'lats',
  'rotator-cuff',
  'abs',
  'quads',
  'adductors',
  'hamstrings',
  'glutes',
  'calves',
  'tibialis',
  'biceps',
  'triceps',
  'forearms',
  'unknown',
] as const;

export const SUB_MUSCLE_LABELS_TR: Record<SubMuscle, string> = {
  'upper-pec': 'Üst Göğüs',
  'mid-pec': 'Orta Göğüs',
  'front-delt': 'Ön Omuz',
  'side-delt': 'Yan Omuz',
  'rear-delt': 'Arka Omuz',
  'upper-traps': 'Üst Trapez',
  'mid-traps': 'Orta Trapez',
  'lower-traps': 'Alt Trapez',
  lats: 'Kanat',
  'rotator-cuff': 'Rotator Manşet',
  abs: 'Karın',
  quads: 'Ön Bacak',
  adductors: 'İç Bacak',
  hamstrings: 'Arka Bacak',
  glutes: 'Kalça',
  calves: 'Kalf',
  tibialis: 'Kaval Kemiği',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Ön Kol',
  unknown: 'Belirsiz',
};

/** Sub-muscles that make up each coarse UI group. */
export const MUSCLE_GROUP_SUB_MUSCLES: Record<MuscleCategory, readonly SubMuscle[]> = {
  Göğüs: ['upper-pec', 'mid-pec'],
  Omuz: ['front-delt', 'side-delt', 'rear-delt'],
  Sırt: ['upper-traps', 'mid-traps', 'lower-traps', 'lats', 'rotator-cuff'],
  Karın: ['abs'],
  Bacak: ['quads', 'adductors', 'hamstrings', 'glutes', 'calves', 'tibialis'],
  'Ön Kol': ['biceps', 'forearms'],
  'Arka Kol': ['triceps'],
  Kardiyo: ['unknown'],
};

/** Reverse lookup from each sub-muscle to its parent coarse MuscleCategory. */
export const SUB_MUSCLE_PARENT_CATEGORY: Record<SubMuscle, MuscleCategory> = (
  Object.entries(MUSCLE_GROUP_SUB_MUSCLES) as [MuscleCategory, readonly SubMuscle[]][]
).reduce((acc, [category, subMuscles]) => {
  for (const sub of subMuscles) {
    acc[sub] = category;
  }
  return acc;
}, {} as Record<SubMuscle, MuscleCategory>);

/**
 * Regionally adjacent sub-muscles inside the same anatomical structure.
 * Used only for a *partial* primary-overlap credit (never a full one): an incline
 * press trains the same pectoral mass at a different fibre angle, a flat press does
 * not train the clavicular head as a prime mover.
 */
export const SUB_MUSCLE_ADJACENCY: ReadonlyArray<readonly [SubMuscle, SubMuscle]> = [
  ['upper-pec', 'mid-pec'],
  ['front-delt', 'side-delt'],
  ['upper-traps', 'mid-traps'],
  ['mid-traps', 'lower-traps'],
];

export function areSubMusclesAdjacent(a: SubMuscle, b: SubMuscle): boolean {
  if (a === b) return true;
  return SUB_MUSCLE_ADJACENCY.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/** Expands a set of sub-muscles with its regionally adjacent siblings. */
export function expandSubMuscleFamily(muscles: Iterable<SubMuscle>): Set<SubMuscle> {
  const family = new Set<SubMuscle>();
  for (const m of muscles) {
    family.add(m);
    for (const other of SUB_MUSCLES) {
      if (areSubMusclesAdjacent(m, other)) family.add(other);
    }
  }
  return family;
}

export interface SubMuscleClassification {
  primaryMuscles: SubMuscle[];
  secondaryMuscles: SubMuscle[];
}

export interface SubMuscleInput {
  name: string;
  equipment?: string;
  targetMuscle?: string;
  category?: MuscleCategory | string;
}

interface MuscleRule {
  primary: readonly SubMuscle[];
  secondary?: readonly SubMuscle[];
  nameKeywords?: readonly (string | RegExp)[];
  targetKeywords?: readonly (string | RegExp)[];
  categoryKeywords?: readonly (string | RegExp)[];
  equipmentKeywords?: readonly (string | RegExp)[];
  excludeNameKeywords?: readonly (string | RegExp)[];
  /** All non-empty predicate groups must match (default: any). */
  requireAllGroups?: boolean;
}

function matchesAny(haystack: string, keywords: readonly (string | RegExp)[] | undefined): boolean {
  if (!haystack || !keywords) return false;
  return keywords.some(kw => (typeof kw === 'string' ? haystack.includes(kw) : kw.test(haystack)));
}

/**
 * Priority-ordered keyword rules. The classifier is a seed for migrating the library,
 * never the authority: every exercise carries explicit, editable muscles afterwards.
 */
const SUB_MUSCLE_RULES: readonly MuscleRule[] = [
  // --- Non-resistance cardio apparatus: honestly unknown, excluded from substitution.
  { primary: ['unknown'], equipmentKeywords: ['kardiyo'] },
  { primary: ['unknown'], categoryKeywords: ['kardiyo'], equipmentKeywords: ['kardiyo cihazi', 'diger'] },

  // --- Loaded carries
  {
    primary: ['forearms', 'upper-traps'],
    secondary: ['abs'],
    nameKeywords: ['farmer', /\bcarry\b/, 'suitcase carry', 'yoke', 'sled push', 'prowler', 'tasima'],
  },

  // --- Lower leg
  { primary: ['calves'], secondary: ['tibialis'], nameKeywords: ['calf', 'kalf', 'soleus', 'gastrocnemius'] },
  { primary: ['tibialis'], nameKeywords: ['tibialis', 'kaval kemi'] },
  { primary: ['tibialis'], targetKeywords: ['tibialis'] },

  // --- Core (single 'abs', owner's call)
  { primary: ['abs'], categoryKeywords: ['karin'] },
  {
    primary: ['abs'],
    nameKeywords: ['crunch', 'plank', 'ab wheel', 'rollout', 'woodchop', 'russian twist', 'leg raise', 'knee raise', 'pallof', 'dragon flag', 'toes-to-bar', 'toes to bar', 'mountain climber', 'dead bug', 'bird dog', 'flutter kick', 'hollow body', 'sit-up', 'sit up'],
  },

  // --- Rear delt (belongs to SHOULDERS: this is what stops Face Pull being a row swap)
  {
    primary: ['rear-delt'],
    secondary: ['mid-traps', 'rotator-cuff'],
    nameKeywords: ['face pull', 'rear delt', 'reverse fly', 'reverse pec', 'rear pec', 'pull-apart', 'pull apart', 'arka omuz', 'bent-over lateral', 'bent over lateral'],
  },

  // --- Traps (Kelso Shrug is scapular retraction -> mid-traps, distinct from upper-traps shrugs)
  {
    primary: ['mid-traps'],
    secondary: ['lower-traps', 'rear-delt'],
    nameKeywords: ['kelso'],
  },
  { primary: ['upper-traps'], secondary: ['forearms'], nameKeywords: ['shrug', 'silme'] },
  { primary: ['upper-traps', 'side-delt'], nameKeywords: ['upright row'] },

  // --- Delt isolation
  { primary: ['side-delt'], secondary: ['upper-traps'], nameKeywords: ['lateral raise', 'side raise', 'y-raise', 'y raise'] },
  { primary: ['front-delt'], nameKeywords: ['front raise'] },
  { primary: ['rotator-cuff'], nameKeywords: ['external rotation', 'internal rotation', 'rotator cuff'] },

  // --- Overhead press
  {
    primary: ['front-delt'],
    secondary: ['side-delt', 'triceps'],
    nameKeywords: ['overhead press', /\bohp\b/, 'shoulder press', 'military press', 'arnold press', 'viking press', 'push press', 'z press', 'omuz pres'],
    excludeNameKeywords: ['tricep', 'squat', 'carry', 'landmine'],
  },

  // --- Chest isolation
  {
    primary: ['mid-pec'],
    secondary: ['front-delt'],
    nameKeywords: [/\bflye?s?\b/, 'pec deck', 'crossover', 'butterfly'],
    excludeNameKeywords: ['reverse'],
  },
  {
    primary: ['upper-pec'],
    secondary: ['mid-pec', 'front-delt'],
    nameKeywords: ['incline'],
    excludeNameKeywords: ['curl', 'fly', 'flye', 'leg', 'calf', 'kalf'],
    requireAllGroups: true,
  },

  // --- Arms (before press rules so "Triceps Press" & "JM Press" never read as a chest press)
  {
    primary: ['triceps'],
    secondary: ['mid-pec', 'front-delt'],
    nameKeywords: ['jm press'],
  },
  {
    primary: ['triceps'],
    secondary: ['forearms'],
    nameKeywords: ['pushdown', 'skullcrusher', 'skull crusher', 'tricep', 'french press', 'tate press', 'kickback'],
    excludeNameKeywords: ['glute', 'kalca'],
  },
  {
    primary: ['triceps', 'mid-pec'],
    nameKeywords: ['close-grip', 'close grip'],
  },
  { primary: ['forearms'], secondary: ['biceps'], nameKeywords: ['reverse grip', 'reverse curl', 'wrist', 'forearm', 'bilek'] },
  {
    primary: ['biceps'],
    secondary: ['forearms'],
    nameKeywords: ['curl', 'preacher', 'spider', 'bayesian'],
    excludeNameKeywords: ['leg curl', 'hamstring', 'nordic', 'wrist', 'ciao'],
  },

  // --- Chest press / flye
  {
    primary: ['upper-pec'],
    secondary: ['mid-pec', 'triceps', 'front-delt'],
    nameKeywords: ['incline'],
    excludeNameKeywords: ['curl', 'fly', 'leg'],
  },
  {
    primary: ['mid-pec'],
    secondary: ['triceps', 'front-delt'],
    nameKeywords: ['bench', 'chest press', /\bpress\b/, 'push-up', 'pushup', 'push up', 'dips', 'dip', 'sinav', 'gogus pres'],
    categoryKeywords: ['gogus'],
    requireAllGroups: true,
    excludeNameKeywords: ['pull-up', 'pullup', 'shoulder', 'overhead', 'crunch'],
  },
  {
    primary: ['mid-pec'],
    secondary: ['triceps'],
    nameKeywords: ['push-up', 'pushup', 'push up', 'chest dips', 'sinav'],
  },
  { primary: ['mid-pec', 'lats'], nameKeywords: ['pullover'], categoryKeywords: ['gogus'], requireAllGroups: true },

  // --- Lat pullover (Keenan Flap: single-arm cable pullover in sagittal or frontal plane)
  {
    primary: ['lats'],
    secondary: ['lower-traps', 'biceps'],
    nameKeywords: ['keenan flap'],
  },

  // --- Vertical pull
  {
    primary: ['lats'],
    secondary: ['biceps', 'mid-traps'],
    nameKeywords: ['pulldown', 'pull-up', 'pullup', 'pull up', 'chin-up', 'chinup', 'chin up', 'lat pull', 'straight-arm', 'straight arm', 'barfiks', 'pullover'],
  },

  // --- Horizontal pull
  {
    primary: ['lats', 'mid-traps'],
    secondary: ['biceps', 'rear-delt'],
    nameKeywords: [/\brows?\b/, 't-bar', 't bar', 'pendlay', 'kurek'],
    excludeNameKeywords: ['upright'],
  },

  // --- Hinge
  {
    primary: ['hamstrings', 'glutes'],
    secondary: ['upper-traps', 'forearms'],
    nameKeywords: ['deadlift', /\brdl\b/, 'romanian', 'stiff-leg', 'stiff leg', 'good morning', 'pull-through', 'pull through', 'kettlebell swing', 'kb swing'],
  },
  {
    primary: ['hamstrings'],
    secondary: ['glutes'],
    nameKeywords: ['back extension', 'hyperextension'],
  },
  {
    primary: ['glutes'],
    secondary: ['hamstrings'],
    nameKeywords: ['hip thrust', 'glute bridge', 'glute kickback', 'cable glute', 'abductor'],
  },

  // --- Knee flexion
  {
    primary: ['hamstrings'],
    secondary: ['glutes', 'calves'],
    nameKeywords: ['leg curl', 'hamstring curl', 'nordic', 'glute ham', /\bghd\b/, 'arka bacak bukme'],
  },

  // --- Knee extension / quads
  { primary: ['quads'], nameKeywords: ['leg extension', 'quad extension', 'sissy squat', 'bacak uzatma'] },
  {
    primary: ['quads'],
    secondary: ['glutes', 'adductors'],
    nameKeywords: ['squat', 'leg press', /\bhack\b/, 'pendulum', 'lunge', 'split squat', 'bulgarian', 'step-up', 'step up', 'pistol'],
    excludeNameKeywords: ['calf', 'kalf'],
  },

  // --- Adduction
  { primary: ['adductors'], secondary: ['glutes'], nameKeywords: ['adductor', 'copenhagen', 'ic bacak'] },
];

const TARGET_FALLBACK_RULES: ReadonlyArray<{ keywords: readonly (string | RegExp)[]; primary: readonly SubMuscle[] }> = [
  { keywords: ['ust gogus', 'upper chest', 'klavikuler'], primary: ['upper-pec'] },
  { keywords: ['gogus', 'chest', 'pec'], primary: ['mid-pec'] },
  { keywords: ['arka omuz', 'rear delt'], primary: ['rear-delt'] },
  { keywords: ['yan omuz', 'side delt'], primary: ['side-delt'] },
  { keywords: ['on omuz', 'front delt'], primary: ['front-delt'] },
  { keywords: ['trapez', /\btraps?\b/], primary: ['upper-traps'] },
  { keywords: ['kanat', 'latissimus', /\blats?\b/], primary: ['lats'] },
  { keywords: ['orta sirt', 'mid back', 'rhomboid'], primary: ['mid-traps'] },
  { keywords: ['ust sirt', 'upper back'], primary: ['mid-traps'] },
  { keywords: ['bel', 'erector', 'lower back'], primary: ['lower-traps'] },
  { keywords: ['biceps', 'brachialis'], primary: ['biceps'] },
  { keywords: ['on kol', 'forearm', 'brachioradialis', 'bilek'], primary: ['forearms'] },
  { keywords: ['triceps', 'arka kol'], primary: ['triceps'] },
  { keywords: ['on bacak', 'quad', 'rektus femoris'], primary: ['quads'] },
  { keywords: ['arka bacak', 'hamstring'], primary: ['hamstrings'] },
  { keywords: ['ic bacak', 'adductor'], primary: ['adductors'] },
  { keywords: ['dis bacak', 'abductor', 'gluteus medius'], primary: ['glutes'] },
  { keywords: ['kalca', 'glute'], primary: ['glutes'] },
  { keywords: ['kalf', 'calf', 'soleus', 'gastrocnemius'], primary: ['calves'] },
  { keywords: ['tibialis', 'kaval'], primary: ['tibialis'] },
  { keywords: ['karin', 'core', /\babs\b/, 'abdominis', 'oblik', 'oblique'], primary: ['abs'] },
  { keywords: ['sirt', 'back'], primary: ['lats'] },
];

function ruleMatches(rule: MuscleRule, hay: { name: string; target: string; category: string; equipment: string }): boolean {
  if (matchesAny(hay.name, rule.excludeNameKeywords)) return false;
  const checks: boolean[] = [];
  if (rule.nameKeywords) checks.push(matchesAny(hay.name, rule.nameKeywords));
  if (rule.targetKeywords) checks.push(matchesAny(hay.target, rule.targetKeywords));
  if (rule.categoryKeywords) checks.push(matchesAny(hay.category, rule.categoryKeywords));
  if (rule.equipmentKeywords) checks.push(matchesAny(hay.equipment, rule.equipmentKeywords));
  if (checks.length === 0) return false;
  return rule.requireAllGroups ? checks.every(Boolean) : checks.some(Boolean);
}

/**
 * Classifies an exercise into primary/secondary sub-muscles.
 * Returns `unknown` (never a guess) when nothing matches.
 */
export function classifySubMuscles(input: SubMuscleInput): SubMuscleClassification {
  const hay = {
    name: normalizeMovementText(input.name),
    target: normalizeMovementText(input.targetMuscle),
    category: normalizeMovementText(input.category),
    equipment: normalizeMovementText(input.equipment),
  };

  for (const rule of SUB_MUSCLE_RULES) {
    if (ruleMatches(rule, hay)) {
      return {
        primaryMuscles: [...rule.primary],
        secondaryMuscles: [...(rule.secondary ?? [])],
      };
    }
  }

  if (hay.target) {
    for (const rule of TARGET_FALLBACK_RULES) {
      if (matchesAny(hay.target, rule.keywords)) {
        return { primaryMuscles: [...rule.primary], secondaryMuscles: [] };
      }
    }
  }

  // No guess from the coarse group alone: an exercise that cannot be classified
  // gets UNKNOWN and is excluded from substitution.
  return { primaryMuscles: ['unknown'], secondaryMuscles: [] };
}

export interface MuscleBearingExercise {
  name: string;
  category: MuscleCategory | string;
  equipment?: string;
  targetMuscle?: string;
  primaryMuscles?: SubMuscle[];
  secondaryMuscles?: SubMuscle[];
}

/**
 * Resolves the muscles actually used for matching: explicit fields win, the
 * classifier only fills gaps (custom exercises, persisted pre-taxonomy data).
 */
export function resolveExerciseMuscles(exercise: MuscleBearingExercise): SubMuscleClassification {
  const explicitPrimary = (exercise.primaryMuscles ?? []).filter(m => SUB_MUSCLES.includes(m));
  const explicitSecondary = (exercise.secondaryMuscles ?? []).filter(m => SUB_MUSCLES.includes(m));

  if (explicitPrimary.length > 0) {
    const primary = dedupe(explicitPrimary);
    return {
      primaryMuscles: primary,
      secondaryMuscles: dedupe(explicitSecondary.filter(m => !primary.includes(m))),
    };
  }

  const classified = classifySubMuscles(exercise);
  return {
    primaryMuscles: dedupe(classified.primaryMuscles),
    secondaryMuscles: dedupe(classified.secondaryMuscles.filter(m => !classified.primaryMuscles.includes(m))),
  };
}

export function isUnknownMuscleSet(muscles: readonly SubMuscle[]): boolean {
  return muscles.length === 0 || muscles.every(m => m === 'unknown');
}

export function formatSubMusclesTR(muscles: readonly SubMuscle[]): string {
  return muscles.filter(m => m !== 'unknown').map(m => SUB_MUSCLE_LABELS_TR[m]).join(', ');
}

function dedupe<T>(items: readonly T[]): T[] {
  return Array.from(new Set(items));
}
