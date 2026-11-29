import { EquipmentType, MuscleCategory } from '../types/fitness';

export type MovementPattern =
  | 'HORIZONTAL_PUSH'
  | 'VERTICAL_PUSH'
  | 'HORIZONTAL_PULL'
  | 'VERTICAL_PULL'
  | 'PULLOVER'
  | 'REAR_DELT'
  | 'FLYE'
  | 'LATERAL_RAISE'
  | 'SHRUG'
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
  PULLOVER: 'Pullover',
  REAR_DELT: 'Arka Omuz',
  FLYE: 'Göğüs Açış (Fly)',
  LATERAL_RAISE: 'Yana Açış',
  SHRUG: 'Silkme (Shrug)',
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
  // 6b. Shrug (before HORIZONTAL_PULL so a shrug is never read as a row)
  {
    pattern: 'SHRUG',
    nameKeywords: ['shrug', 'silme'],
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
  // 12. Tricep extension (before HORIZONTAL_PUSH so "Triceps Press" & "JM Press" classify as TRICEP_EXTENSION)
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
  // 14. Chest flye (before PULLOVER for chest pullover)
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
  // 14b. Pullover (lat isolation via shoulder extension/adduction: Keenan Flap, back pullover, straight-arm pulldown)
  {
    pattern: 'PULLOVER',
    nameKeywords: ['keenan flap', 'pullover', 'straight-arm', 'straight arm'],
  },
  // 15. Vertical pull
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
 * Classifies an exercise into one of the canonical MovementPatterns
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
  ['PULLOVER', 'VERTICAL_PULL'],
  ['HORIZONTAL_PUSH', 'FLYE'],
  ['HINGE', 'LEG_CURL'],
  ['SQUAT', 'LUNGE'],
  // Quad-dominant knee extension vs. quad-dominant squat: same prime mover, different pattern.
  ['LEG_EXTENSION', 'SQUAT'],
  ['LEG_EXTENSION', 'LUNGE'],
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
