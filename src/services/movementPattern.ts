import { EquipmentType, MuscleCategory } from '../types/fitness';

export type MovementPattern =
  | 'HORIZONTAL_PUSH'
  | 'VERTICAL_PUSH'
  | 'HORIZONTAL_PULL'
  | 'VERTICAL_PULL'
  | 'REAR_DELT'
  | 'FLYE'
  | 'LATERAL_RAISE'
  | 'BICEP_CURL'
  | 'TRICEP_EXTENSION'
  | 'SQUAT'
  | 'HINGE'
  | 'LUNGE'
  | 'LEG_EXTENSION'
  | 'LEG_CURL'
  | 'CALF'
  | 'CORE'
  | 'CARRY'
  | 'UNKNOWN';

export type PatternRelation = 'EXACT' | 'RELATED' | 'MISMATCH';

export type PrimeMover =
  | 'CHEST'
  | 'LATS'
  | 'MID_BACK'
  | 'UPPER_BACK'
  | 'LOWER_BACK'
  | 'REAR_DELT'
  | 'FRONT_DELT'
  | 'SIDE_DELT'
  | 'TRAPS'
  | 'BICEPS'
  | 'FOREARMS'
  | 'TRICEPS'
  | 'QUADS'
  | 'HAMSTRINGS'
  | 'GLUTES'
  | 'ADDUCTORS'
  | 'ABDUCTORS'
  | 'CALVES'
  | 'TIBIALIS'
  | 'ABS'
  | 'OBLIQUES';

export type MuscleSubRegion = 'UPPER' | 'MID' | 'LOWER' | 'INNER';

export interface ExerciseClassificationInput {
  name: string;
  equipment?: EquipmentType | string;
  targetMuscle?: string;
  category?: MuscleCategory | string;
}

export const MOVEMENT_PATTERN_LABELS_TR: Record<MovementPattern, string> = {
  HORIZONTAL_PUSH: 'Yatay İtiş',
  VERTICAL_PUSH: 'Dikey İtiş',
  HORIZONTAL_PULL: 'Yatay Çekiş',
  VERTICAL_PULL: 'Dikey Çekiş',
  REAR_DELT: 'Arka Omuz',
  FLYE: 'Göğüs Açış (Fly)',
  LATERAL_RAISE: 'Yana Açış',
  BICEP_CURL: 'Biceps Büküş',
  TRICEP_EXTENSION: 'Triceps Uzatma',
  SQUAT: 'Çömelme (Squat)',
  HINGE: 'Kalça Menteşesi (Hinge)',
  LUNGE: 'Tek Bacak (Lunge)',
  LEG_EXTENSION: 'Ön Bacak Uzatma',
  LEG_CURL: 'Arka Bacak Bükme',
  CALF: 'Kalf',
  CORE: 'Core / Karın',
  CARRY: 'Taşıma / İtme (Carry)',
  UNKNOWN: 'Diğer',
};

/**
 * Normalizes Turkish & English text into ASCII-folded lowercase for deterministic keyword lookup.
 */
export function normalizeMovementText(text: string | undefined): string {
  if (!text) return '';
  return text
    .replace(/İ/g, 'i')
    .replace(/I/g, 'ı')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

type KeywordMatcher = string | RegExp;

function matchesAny(haystack: string, keywords: readonly KeywordMatcher[]): boolean {
  if (!haystack) return false;
  return keywords.some(kw => (typeof kw === 'string' ? haystack.includes(kw) : kw.test(haystack)));
}

interface PatternRule {
  pattern: MovementPattern;
  nameKeywords?: readonly KeywordMatcher[];
  excludeNameKeywords?: readonly KeywordMatcher[];
  targetKeywords?: readonly KeywordMatcher[];
  excludeTargetKeywords?: readonly KeywordMatcher[];
  equipmentKeywords?: readonly KeywordMatcher[];
  categoryKeywords?: readonly KeywordMatcher[];
  /**
   * When true, ALL specified non-empty predicate groups (name/target/equipment/category)
   * must match. When false/omitted, any matching non-empty group matches.
   */
  requireAllGroups?: boolean;
}

/**
 * Priority-ordered, data-driven classification rules.
 * More specific patterns (CARRY, CALF, CORE, REAR_DELT, LATERAL_RAISE, LEG_CURL, LEG_EXTENSION)
 * precede broader compound patterns (SQUAT, HORIZONTAL_PULL, HORIZONTAL_PUSH) so compound names
 * like "Calf Raise (Hacksquat)", "Reverse Fly", "Barbell Upright Row", "Pallof Press", or
 * "Triceps Press" are never misclassified.
 */
const PATTERN_RULES: readonly PatternRule[] = [
  // 1. Loaded carries & sled locomotion (checked before cardio catch-all)
  {
    pattern: 'CARRY',
    nameKeywords: [
      'farmer',
      'suitcase carry',
      'waiter carry',
      'overhead carry',
      'yoke',
      /\bcarry\b/,
      'sled push',
      'sled pull',
      'sled drag',
      'prowler',
      'tasima',
    ],
  },
  // 2. Cardio non-resistance movements -> UNKNOWN (prevents "Kürek Ergometresi" matching row)
  {
    pattern: 'UNKNOWN',
    equipmentKeywords: ['kardiyo'],
  },
  {
    pattern: 'UNKNOWN',
    categoryKeywords: ['kardiyo'],
  },
  // 3. Calf (before SQUAT so "Calf Raise (Hacksquat)" & "Leg Press Calf Raise" classify as CALF)
  {
    pattern: 'CALF',
    nameKeywords: ['calf', 'kalf', 'soleus', 'gastrocnemius'],
  },
  // 4. Core (before PUSH so "Pallof Press" & "Decline Bench Crunch" classify as CORE)
  {
    pattern: 'CORE',
    nameKeywords: [
      'crunch',
      'plank',
      'ab wheel',
      'rollout',
      'woodchop',
      'russian twist',
      'leg raise',
      'knee raise',
      'pallof',
      'dragon flag',
      'toes-to-bar',
      'toes to bar',
      'mountain climber',
      'dead bug',
      'bird dog',
      'flutter kick',
      'hollow body',
      'sit-up',
      'sit up',
      'v-up',
      'ab roller',
      'cable chop',
      'mekik',
    ],
  },
  // 5. Rear delt (before FLYE and PULL so "Face Pull" & "Reverse Fly" classify as REAR_DELT)
  {
    pattern: 'REAR_DELT',
    nameKeywords: [
      'face pull',
      'rear delt',
      'reverse fly',
      'reverse pec',
      'rear pec',
      'pull-apart',
      'pull apart',
      'arka omuz',
      'bent-over lateral',
      'bent over lateral',
    ],
  },
  {
    pattern: 'REAR_DELT',
    targetKeywords: ['arka omuz', 'rear delt', 'posterior delt'],
    excludeNameKeywords: [/\brows?\b/, 'deadlift', 'pulldown', 'pull-up', 'pullup', 'press'],
  },
  // 6. Lateral raise (before HORIZONTAL_PULL so "Barbell Upright Row" classifies as LATERAL_RAISE)
  {
    pattern: 'LATERAL_RAISE',
    nameKeywords: ['lateral raise', 'side raise', 'upright row', 'yan omuz', 'y-raise', 'y raise'],
  },
  // 7. Leg curl (before BICEP_CURL so "Leg Curl" & "Seated Leg Curl" classify as LEG_CURL)
  {
    pattern: 'LEG_CURL',
    nameKeywords: ['leg curl', 'hamstring curl', 'nordic', 'glute ham', /\bghd\b/, 'arka bacak bukme'],
  },
  // 8. Leg extension (before TRICEP_EXTENSION & SQUAT)
  {
    pattern: 'LEG_EXTENSION',
    nameKeywords: ['leg extension', 'quad extension', 'sissy squat', 'bacak uzatma'],
  },
  // 9. Hinge (before TRICEP_EXTENSION so "Back Extension" classifies as HINGE)
  {
    pattern: 'HINGE',
    nameKeywords: [
      'deadlift',
      /\brdl\b/,
      'romanian',
      'stiff-leg',
      'stiff leg',
      'good morning',
      'hip thrust',
      'glute bridge',
      'back extension',
      'hyperextension',
      'glute kickback',
      'cable glute',
      'pull-through',
      'pull through',
      'kettlebell swing',
      'kb swing',
    ],
  },
  // 10. Lunge (before SQUAT so "Bulgarian Split Squat" classifies as LUNGE)
  {
    pattern: 'LUNGE',
    nameKeywords: ['lunge', 'split squat', 'bulgarian', 'step-up', 'step up', 'pistol squat'],
  },
  // 11. Squat
  {
    pattern: 'SQUAT',
    nameKeywords: ['squat', 'leg press', /\bhack\b/, 'pendulum'],
    excludeNameKeywords: ['calf', 'kalf'],
  },
  // 12. Tricep extension (before HORIZONTAL_PUSH so "Triceps Press" classifies as TRICEP_EXTENSION)
  {
    pattern: 'TRICEP_EXTENSION',
    nameKeywords: [
      'pushdown',
      'skullcrusher',
      'skull crusher',
      'tricep',
      'french press',
      'jm press',
      'tate press',
      'overhead extension',
    ],
    excludeNameKeywords: ['bench press'],
  },
  {
    pattern: 'TRICEP_EXTENSION',
    nameKeywords: ['kickback', 'extension', /\bdips?\b/],
    targetKeywords: ['triceps', 'arka kol'],
    excludeNameKeywords: [
      'chest',
      'gogus',
      'bench',
      'glute',
      'leg',
      'back',
      'pull-up',
      'pullup',
      'pull up',
      'chin-up',
      'chinup',
      'chin up',
    ],
    requireAllGroups: true,
  },
  // 13. Bicep curl
  {
    pattern: 'BICEP_CURL',
    nameKeywords: ['curl', 'preacher', 'spider', 'bayesian'],
    excludeNameKeywords: ['leg curl', 'hamstring', 'nordic', 'wrist'],
  },
  // 14. Chest flye (before VERTICAL_PULL for chest pullover)
  {
    pattern: 'FLYE',
    nameKeywords: [/\bflye?s?\b/, 'pec deck', 'crossover', 'butterfly'],
    excludeNameKeywords: ['reverse'],
  },
  {
    pattern: 'FLYE',
    nameKeywords: ['pullover'],
    categoryKeywords: ['gogus'],
    requireAllGroups: true,
  },
  // 15. Vertical pull (includes back pullover & straight-arm pulldown)
  {
    pattern: 'VERTICAL_PULL',
    nameKeywords: [
      'pulldown',
      'pull-up',
      'pullup',
      'pull up',
      'chin-up',
      'chinup',
      'chin up',
      'lat pull',
      'straight-arm',
      'straight arm',
      'pullover',
      'barfiks',
    ],
  },
  // 16. Horizontal pull (word-boundary on "row" so "narrow grip bench" never matches)
  {
    pattern: 'HORIZONTAL_PULL',
    nameKeywords: [/\brows?\b/, 't-bar', 't bar', 'pendlay', 'kurek'],
    excludeNameKeywords: ['upright'],
  },
  // 17. Vertical push
  {
    pattern: 'VERTICAL_PUSH',
    nameKeywords: [
      'overhead',
      /\bohp\b/,
      'shoulder press',
      'military press',
      'arnold press',
      'viking press',
      'push press',
      'z press',
      'handstand',
      'omuz pres',
    ],
    excludeNameKeywords: ['tricep', 'extension', 'squat', 'carry'],
  },
  // 18. Horizontal push (includes "Incline Dumbbell Press", "Decline Press", "Chest Press", etc.)
  {
    pattern: 'HORIZONTAL_PUSH',
    nameKeywords: [
      'bench',
      'chest press',
      /\b(?:incline|decline|flat|super incline)\b.*\bpress\b/,
      'push-up',
      'pushup',
      'push up',
      'landmine press',
      'floor press',
      /\bdips?\b/,
      'sinav',
      'gogus pres',
    ],
    excludeNameKeywords: ['crunch', 'tricep', 'pull-up', 'pullup', 'shoulder', 'overhead'],
  },
  {
    pattern: 'HORIZONTAL_PUSH',
    nameKeywords: [/\bpress\b/],
    categoryKeywords: ['gogus'],
    excludeNameKeywords: ['crunch', 'shoulder', 'overhead'],
    requireAllGroups: true,
  },
  // 19. Data-driven fallbacks from targetMuscle / category when exercise name is non-standard
  {
    pattern: 'CALF',
    targetKeywords: ['kalf', 'calf', 'soleus', 'gastrocnemius'],
  },
  {
    pattern: 'LATERAL_RAISE',
    targetKeywords: ['yan omuz'],
    excludeTargetKeywords: [/\bon\b/, 'arka', 'tum'],
  },
  {
    pattern: 'BICEP_CURL',
    targetKeywords: ['biceps', 'brachialis'],
    excludeTargetKeywords: ['kanat', 'sirt'],
  },
  {
    pattern: 'CORE',
    categoryKeywords: ['karin', 'core', 'abs'],
  },
];

/**
 * Classifies an exercise into one of the 18 canonical MovementPatterns
 * using name keywords, equipment, targetMuscle, and optional category.
 */
export function classifyMovementPattern(input: ExerciseClassificationInput): MovementPattern {
  const name = normalizeMovementText(input.name);
  const equipment = normalizeMovementText(input.equipment);
  const target = normalizeMovementText(input.targetMuscle);
  const category = normalizeMovementText(input.category);

  for (const rule of PATTERN_RULES) {
    if (rule.excludeNameKeywords && matchesAny(name, rule.excludeNameKeywords)) {
      continue;
    }
    if (rule.excludeTargetKeywords && matchesAny(target, rule.excludeTargetKeywords)) {
      continue;
    }

    const checks: boolean[] = [];
    if (rule.nameKeywords) {
      checks.push(matchesAny(name, rule.nameKeywords));
    }
    if (rule.targetKeywords) {
      checks.push(matchesAny(target, rule.targetKeywords));
    }
    if (rule.equipmentKeywords) {
      checks.push(matchesAny(equipment, rule.equipmentKeywords));
    }
    if (rule.categoryKeywords) {
      checks.push(matchesAny(category, rule.categoryKeywords));
    }

    if (checks.length === 0) continue;

    const matched = rule.requireAllGroups ? checks.every(Boolean) : checks.some(Boolean);
    if (matched) {
      return rule.pattern;
    }
  }

  return 'UNKNOWN';
}

/**
 * Biomechanically adjacent movement patterns that can substitute at a capped mid-tier score (<= 60)
 * without e1RM carry-over. Unrelated patterns (e.g. HORIZONTAL_PULL <-> REAR_DELT,
 * LEG_EXTENSION <-> SQUAT) are strictly MISMATCH and hard-capped at 35.
 */
const RELATED_PATTERN_PAIRS: ReadonlyArray<readonly [MovementPattern, MovementPattern]> = [
  ['HORIZONTAL_PULL', 'VERTICAL_PULL'],
  ['HORIZONTAL_PUSH', 'FLYE'],
  ['HINGE', 'LEG_CURL'],
  ['SQUAT', 'LUNGE'],
];

export function getPatternRelation(
  source: MovementPattern,
  candidate: MovementPattern
): PatternRelation {
  if (source === 'UNKNOWN' || candidate === 'UNKNOWN') {
    return 'MISMATCH';
  }
  if (source === candidate) {
    return 'EXACT';
  }
  const isRelated = RELATED_PATTERN_PAIRS.some(
    ([a, b]) => (a === source && b === candidate) || (a === candidate && b === source)
  );
  return isRelated ? 'RELATED' : 'MISMATCH';
}

interface PrimeMoverKeywordRule {
  keywords: readonly KeywordMatcher[];
  excludeKeywords?: readonly KeywordMatcher[];
  movers: readonly PrimeMover[];
}

const PRIME_MOVER_KEYWORD_RULES: readonly PrimeMoverKeywordRule[] = [
  {
    keywords: ['gogus', 'chest', 'pec', 'klavikuler'],
    excludeKeywords: ['gogus kafesi'],
    movers: ['CHEST'],
  },
  { keywords: ['kanat', 'latissimus', /\blats?\b/], movers: ['LATS'] },
  { keywords: ['tum sirt', 'all back'], movers: ['LATS', 'MID_BACK', 'UPPER_BACK'] },
  // Mid-back rows recruit both rhomboids/mid-traps and lats
  { keywords: ['orta sirt', 'mid back', 'rhomboid', 'kalinlik'], movers: ['MID_BACK', 'LATS'] },
  { keywords: ['ust sirt', 'upper back'], movers: ['UPPER_BACK'] },
  { keywords: ['arka zincir', 'posterior chain'], movers: ['HAMSTRINGS', 'GLUTES', 'LOWER_BACK'] },
  { keywords: [/\bbel\b/, 'erector', 'lower back'], movers: ['LOWER_BACK'] },
  { keywords: ['arka omuz', 'rear delt', 'posterior delt'], movers: ['REAR_DELT'] },
  { keywords: ['on omuz', 'front delt', 'anterior delt'], movers: ['FRONT_DELT'] },
  { keywords: ['yan omuz', 'side delt', 'lateral delt', 'medial delt'], movers: ['SIDE_DELT'] },
  { keywords: ['tum omuz', 'all delt'], movers: ['FRONT_DELT', 'SIDE_DELT', 'REAR_DELT'] },
  { keywords: ['trapez', /\btraps?\b/], movers: ['TRAPS'] },
  { keywords: ['biceps', 'brachialis'], movers: ['BICEPS'] },
  { keywords: ['on kol', 'brachioradialis', 'forearm', 'bilek'], movers: ['FOREARMS'] },
  { keywords: ['triceps', 'arka kol'], movers: ['TRICEPS'] },
  {
    keywords: ['on bacak', 'quad', 'rektus femoris', 'rectus femoris', 'tek bacak'],
    movers: ['QUADS'],
  },
  { keywords: ['arka bacak', 'hamstring'], movers: ['HAMSTRINGS'] },
  { keywords: ['dis bacak', 'gluteus medius', 'abductor'], movers: ['ABDUCTORS'] },
  { keywords: ['ic bacak', 'adductor'], movers: ['ADDUCTORS'] },
  {
    keywords: ['kalca', 'glute'],
    excludeKeywords: ['kalca fleksor', 'gluteus medius'],
    movers: ['GLUTES'],
  },
  { keywords: ['kalf', 'calf', 'soleus', 'gastrocnemius'], movers: ['CALVES'] },
  { keywords: ['tibialis', 'kaval'], movers: ['TIBIALIS'] },
  { keywords: ['oblik', 'oblique', 'yan karin'], movers: ['OBLIQUES'] },
  { keywords: ['karin', 'core', /\babs\b/, 'abdominis'], movers: ['ABS'] },
];

const PATTERN_DEFAULT_PRIME_MOVERS: Record<MovementPattern, readonly PrimeMover[]> = {
  HORIZONTAL_PUSH: ['CHEST'],
  VERTICAL_PUSH: ['FRONT_DELT', 'SIDE_DELT'],
  HORIZONTAL_PULL: ['MID_BACK', 'LATS'],
  VERTICAL_PULL: ['LATS'],
  REAR_DELT: ['REAR_DELT'],
  FLYE: ['CHEST'],
  LATERAL_RAISE: ['SIDE_DELT'],
  BICEP_CURL: ['BICEPS'],
  TRICEP_EXTENSION: ['TRICEPS'],
  SQUAT: ['QUADS', 'GLUTES'],
  HINGE: ['HAMSTRINGS', 'GLUTES'],
  LUNGE: ['QUADS', 'GLUTES'],
  LEG_EXTENSION: ['QUADS'],
  LEG_CURL: ['HAMSTRINGS'],
  CALF: ['CALVES'],
  CORE: ['ABS'],
  CARRY: ['TRAPS', 'FOREARMS', 'ABS'],
  UNKNOWN: [],
};

/**
 * Extracts a canonical set of prime-mover muscle tokens from targetMuscle.
 * Falls back to the exercise's classified MovementPattern only when targetMuscle is absent.
 */
export function extractPrimeMovers(
  input: ExerciseClassificationInput,
  classifiedPattern?: MovementPattern
): Set<PrimeMover> {
  const target = normalizeMovementText(input.targetMuscle);
  const movers = new Set<PrimeMover>();

  if (target) {
    for (const rule of PRIME_MOVER_KEYWORD_RULES) {
      if (rule.excludeKeywords && matchesAny(target, rule.excludeKeywords)) {
        continue;
      }
      if (matchesAny(target, rule.keywords)) {
        for (const m of rule.movers) {
          movers.add(m);
        }
      }
    }

    // Compound phrasing like "Ön & Yan Omuz" where "ön" precedes "& yan omuz"
    if (target.includes('omuz') && /\bon\b/.test(target)) {
      movers.add('FRONT_DELT');
    }

    // Bare "sırt" without a more specific region (e.g. "Kanat & Sırt")
    if (
      target.includes('sirt') &&
      !movers.has('MID_BACK') &&
      !movers.has('UPPER_BACK') &&
      !movers.has('LOWER_BACK')
    ) {
      movers.add('MID_BACK');
    }

    // If an explicit targetMuscle string was provided and parsed at least one token, return it
    // without injecting pattern defaults so prime-mover mismatches stay detectable.
    if (movers.size > 0) {
      return movers;
    }
  }

  // Fallback to pattern defaults when targetMuscle is missing or unlabelled
  const pattern = classifiedPattern ?? classifyMovementPattern(input);
  for (const m of PATTERN_DEFAULT_PRIME_MOVERS[pattern]) {
    movers.add(m);
  }
  return movers;
}

/**
 * Extracts regional sub-focus (e.g. Üst/Orta/Alt/İç Göğüs) for fine-grained prime-mover tie-breaking.
 */
export function extractMuscleSubRegions(targetMuscle?: string): Set<MuscleSubRegion> {
  const target = normalizeMovementText(targetMuscle);
  const regions = new Set<MuscleSubRegion>();
  if (!target) return regions;

  if (/\bust\b/.test(target) || target.includes('upper') || target.includes('klavikuler')) {
    regions.add('UPPER');
  }
  if (/\borta\b/.test(target) || /\bmid\b/.test(target)) {
    regions.add('MID');
  }
  if (/\balt\b/.test(target) || target.includes('lower')) {
    regions.add('LOWER');
  }
  if (/\bic\b/.test(target) || target.includes('inner')) {
    regions.add('INNER');
  }

  return regions;
}
