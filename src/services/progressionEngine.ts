import { WorkoutSession, PersonalRecord, UserStats, ExerciseSet, OverloadActionType, SetDynamicTarget, PlateauHistory, MuscleCategory, BiomechanicalProfile, MesocyclePhase, MesocycleState, IntraWorkoutBackOffRecommendation, ExerciseFeedback, HypertrophyFeedbackAdaptation } from '../types/fitness';
import { calculateUserStats } from './storage';
import { calculateAutoregulatedE1RM } from '../utils/e1rm';
import { getActiveLocaleTag, pick } from '../i18n/core';
import { translateCategory } from '../i18n/domain';
export { calculateAutoregulatedE1RM };

export interface SetTargetRecommendation {
  setNumber: number;
  weight: number;
  reps: number;
  targetRir: number;
  status?: 'INCREASE_WEIGHT' | 'INCREASE_REPS' | 'MAINTAIN' | 'DELOAD' | 'REDUCE_WEIGHT';
  reason?: string;
}

export interface SmartOverloadRecommendation {
  recWeight: number;
  lastWeight: number;
  recReps: number;
  lastReps: number;
  lastRir: number;
  increment: number;
  minBracketReps: number;
  maxBracketReps: number;
  actionType: OverloadActionType;
  actionTitle: string;
  badgeLabel: string;
  reason: string;
  isDoubleProgression: boolean;
  setTargets?: SetTargetRecommendation[];
  plateauHistory?: PlateauHistory;
}

export interface CoachAnalysisResult {
  summary: string;
  recommendations: string[];
  muscleBalanceComment: string;
  overloadTip: string;
  score: number; // 0 - 100 score
  timestamp: string;
  weeklyHardSetsByMuscle?: Record<string, { hardSets: number; status: 'BELOW_MEV' | 'MEV' | 'MAV' | 'MRV' | 'OVER_MRV'; label: string }>;
}

/**
 * Determines the scientifically validated hypertrophy rep bracket based on
 * movement biomechanics, fatigue coefficient, and muscle fiber recruitment.
 * (RP / Dr. Mike Israetel Hypertrophy Model)
 */
export const getHypertrophyRepBracket = (
  exerciseName: string,
  equipment: string = '',
  category: string = ''
): { minReps: number; maxReps: number; archetype: string } => {
  const name = exerciseName.toLowerCase();
  const eq = equipment.toLowerCase();
  const cat = category.toLowerCase();

  // 1. High-Metabolic / Micro-Load / Delts / Calves / Abs (12 - 20 Reps)
  if (
    name.includes('lateral raise') ||
    name.includes('front raise') ||
    name.includes('yan omuz') ||
    name.includes('rear delt') ||
    name.includes('face pull') ||
    name.includes('upright row') ||
    name.includes('calf') ||
    name.includes('kalf') ||
    name.includes('tibialis') ||
    name.includes('shrug') ||
    name.includes('crunch') ||
    name.includes('leg raise') ||
    name.includes('karın') ||
    name.includes('wrist') ||
    name.includes('forearm')
  ) {
    return {
      minReps: 12,
      maxReps: 20,
      archetype: pick('Metabolik & İzolasyon (12-20 Reps)', 'Metabolic & Isolation (12-20 Reps)'),
    };
  }

  // 2. Standard Hypertrophy Isolations (checked BEFORE equipment-wide compound catch-alls so
  //    machine/cable/barbell/dumbbell isolations like Leg Extension, Fly Machine, Rope Pushdown,
  //    Incline Dumbbell Curl, Dumbbell Flye, or Triceps Press MCH never fall into 8-12 compounds)
  if (
    name.includes('curl') ||
    name.includes('extension') ||
    name.includes('pushdown') ||
    name.includes('kickback') ||
    name.includes('skullcrusher') ||
    name.includes('fly') ||
    name.includes('pec deck') ||
    name.includes('crossover') ||
    name.includes('pullover') ||
    name.includes('straight-arm') ||
    name.includes('straight arm') ||
    name.includes('sissy squat') ||
    name.includes('triceps press') ||
    name.includes('abductor') ||
    name.includes('adductor')
  ) {
    return {
      minReps: 10,
      maxReps: 15,
      archetype: pick('Hipertrofi İzolasyonu (10-15 Reps)', 'Hypertrophy Isolation (10-15 Reps)'),
    };
  }

  const isFreeWeightBarbell =
    eq.includes('barbell') || eq.includes('serbest') || eq.includes('plate');

  // 3a. Moderate Multi-Joint Free-Weight Compounds (6 - 10 Reps)
  // Checked BEFORE heavy SBD so Romanian Deadlift (RDL), Incline Barbell Bench Press,
  // Front Squat, and Barbell Rows aren't shadowed by bare "deadlift" / "squat" / "bench press".
  if (
    isFreeWeightBarbell &&
    (name.includes('romanian') ||
     name.includes('rdl') ||
     name.includes('stiff-leg') ||
     name.includes('stiff leg') ||
     name.includes('barbell row') ||
     name.includes('bent-over') ||
     name.includes('bent over') ||
     name.includes('t-bar') ||
     name.includes('incline') ||
     name.includes('front squat') ||
     name.includes('close-grip') ||
     name.includes('close grip'))
  ) {
    return {
      minReps: 6,
      maxReps: 10,
      archetype: pick('Ağır Serbest Bileşik (6-10 Reps)', 'Heavy Free-Weight Compound (6-10 Reps)'),
    };
  }

  // 3b. Heavy Multi-Joint Free-Weight Compounds (5 - 8 Reps for primary SBD / OHP)
  if (
    isFreeWeightBarbell &&
    ((name.includes('deadlift') && !name.includes('romanian') && !name.includes('rdl')) ||
     (name.includes('squat') && !name.includes('split') && !name.includes('goblet') && !name.includes('front') && !name.includes('sissy')) ||
     name.includes('bench press') ||
     name.includes('overhead press') ||
     name.includes('overhead barbell press') ||
     name.includes('military'))
  ) {
    return {
      minReps: 5,
      maxReps: 8,
      archetype: pick('Ağır Serbest Bileşik (5-8 Reps)', 'Heavy Free-Weight Compound (5-8 Reps)'),
    };
  }

  // 4. Machine & Cable Multi-Joint Compounds (8 - 12 Reps)
  if (
    name.includes('press') ||
    name.includes('pulldown') ||
    name.includes('pull-up') ||
    name.includes('pullup') ||
    name.includes('chin-up') ||
    name.includes('chinup') ||
    name.includes('row') ||
    name.includes('hack') ||
    name.includes('leg press') ||
    name.includes('dip') ||
    eq.includes('machine') ||
    eq.includes('makine') ||
    eq.includes('cable') ||
    eq.includes('kablo')
  ) {
    return {
      minReps: 8,
      maxReps: 12,
      archetype: pick('Makine & Kablo Bileşik (8-12 Reps)', 'Machine & Cable Compound (8-12 Reps)'),
    };
  }

  // 5. Remaining arm-category isolations (10 - 15 Reps)
  if (cat.includes('ön kol') || cat.includes('arka kol')) {
    return {
      minReps: 10,
      maxReps: 15,
      archetype: pick('Hipertrofi İzolasyonu (10-15 Reps)', 'Hypertrophy Isolation (10-15 Reps)'),
    };
  }

  // Default Hypertrophy Sweet-Spot (8 - 12 Reps)
  return {
    minReps: 8,
    maxReps: 12,
    archetype: pick('Standart Hipertrofi (8-12 Reps)', 'Standard Hypertrophy (8-12 Reps)'),
  };
};

/**
 * Calculates smart micro-increment step size based on equipment, current weight,
 * and biomechanical load jump safety.
 * Scientific micro-loading:
 * - Dumbbells <= 14kg: never jump by +2kg (which would be 15-40% leap). Micro-step 0.5kg - 1kg max (or ~2-5%).
 * - Larger Dumbbells > 14kg: 1kg - 2kg (capped ~5%).
 * - Barbells / Plates: 2.5kg (or 5kg for heavy compounds >= 120kg).
 * - Cables / Pin machines: smallest pin increment or proportional 2.5-5kg.
 */
export const calculateLoadIncrement = (
  exerciseName: string,
  equipment: string = '',
  currentWeight: number = 0
): number => {
  const name = exerciseName.toLowerCase();
  const eq = equipment.toLowerCase();

  // Dumbbells: micro-loading and proportional bounding
  if (eq.includes('dumbbell') || eq.includes('dambıl') || name.includes('dumbbell') || name.includes('db')) {
    if (currentWeight <= 0) return 1.0;
    if (currentWeight <= 8) {
      return 0.5; // Strict micro-load for very light DBs (e.g., 6kg -> 6.5kg or 7kg max)
    }
    if (currentWeight <= 14) {
      return 1.0; // 1kg step instead of 2kg jump (avoiding >14% leap)
    }
    if (currentWeight <= 28) {
      return 2.0;
    }
    return 2.5;
  }

  // Barbells
  if (eq.includes('barbell') || eq.includes('plate') || eq.includes('plaka')) {
    if (currentWeight >= 120) return 5.0;
    return 2.5;
  }

  // Machines & Cables
  if (eq.includes('cable') || eq.includes('kablo') || eq.includes('machine') || eq.includes('makine')) {
    if (currentWeight >= 80) return 5.0;
    return 2.5;
  }

  // Default proportional step
  if (currentWeight <= 14) return 1.0;
  if (currentWeight >= 80) return 5.0;
  return 2.5;
};

/**
 * Detects stagnation across consecutive sessions using session-best e1RM.
 * Stagnation condition: delta e1RM <= 0 across 3 consecutive sessions while pushing hard (RIR <= 1).
 */
export const detectPlateauAndDeload = (
  pastSessions: ExerciseSet[][]
): PlateauHistory => {
  if (pastSessions.length < 2) {
    return {
      exerciseId: '',
      consecutiveStagnantSessions: 0,
      isStagnant: false,
      isDeloadRecommended: false,
      lastSessionE1RMs: pastSessions.map(sList => {
        const bestE1rm = Math.max(...sList.map(s => calculateAutoregulatedE1RM(s.weight, s.reps, s.rir ?? 1)));
        return Math.round(bestE1rm * 10) / 10;
      }),
    };
  }

  // Calculate top e1RM and min RIR for each session in chronological order: [oldest, ..., newest]
  // Note: pastSessions is passed as [mostRecent (0), previous (1), oldest (2), ...]
  // We examine up to 4 sessions, reversing to chronological order.
  const sessionsToCheck = pastSessions.slice(0, 4).reverse();
  const sessionMetrics = sessionsToCheck.map(sList => {
    let maxE1rm = 0;
    let minRir = 99;
    sList.forEach(s => {
      const e1rm = calculateAutoregulatedE1RM(s.weight, s.reps, s.rir ?? 1);
      if (e1rm > maxE1rm) maxE1rm = e1rm;
      const r = s.rir ?? 1;
      if (r < minRir) minRir = r;
    });
    return { maxE1rm: Math.round(maxE1rm * 10) / 10, minRir };
  });

  const lastSessionE1RMs = pastSessions.slice(0, 3).map(sList => {
    const best = Math.max(...sList.map(s => calculateAutoregulatedE1RM(s.weight, s.reps, s.rir ?? 1)));
    return Math.round(best * 10) / 10;
  });

  // Count consecutive stagnant intervals where delta e1RM <= 0 and effort was high (RIR <= 1)
  let consecutiveStagnantSessions = 0;
  for (let i = sessionMetrics.length - 1; i >= 1; i--) {
    const current = sessionMetrics[i];
    const prev = sessionMetrics[i - 1];
    const isHardEffort = current.minRir <= 1;
    const isStagnant = (current.maxE1rm - prev.maxE1rm) <= 0.05; // <= 0 with floating margin

    if (isHardEffort && isStagnant) {
      consecutiveStagnantSessions++;
    } else {
      break;
    }
  }

  const isDeloadRecommended = consecutiveStagnantSessions >= 3;
  const isStagnant = consecutiveStagnantSessions >= 2;

  let recommendationNote: string | undefined;
  if (isDeloadRecommended) {
    recommendationNote = pick(
      `3 seanstır e1RM artışı sağlanamadı ve yüksek tükeniş (RIR ≤ 1) yaşandı. Santral sinir sistemi ve bağ dokusu toparlanması için Deload (yarı hacim, %10 daha hafif yük) önerilir.`,
      `No e1RM progress for 3 sessions with high fatigue (RIR ≤ 1). A Deload (half volume, 10% lighter load) is recommended for CNS and connective tissue recovery.`
    );
  } else if (isStagnant) {
    recommendationNote = pick(
      `2 seanstır gelişim durağanlaştı. Form temposunu ve dinlenme aralıklarını kontrol edin.`,
      `Progress has stalled for 2 sessions. Check your form tempo and rest intervals.`
    );
  }

  return {
    exerciseId: '',
    consecutiveStagnantSessions,
    isStagnant,
    isDeloadRecommended,
    lastSessionE1RMs,
    recommendationNote,
  };
};

/**
 * GOLD-STANDARD DYNAMIC DOUBLE PROGRESSION & AUTOREGULATED HYPERTROPHY ENGINE
 * (Evidence-Based Sports Science / Dr. Mike Israetel / Eric Helms Model)
 *
 * Scientific Rules:
 * 1. Dynamic Double Progression (DDP): Set-by-set independent progression.
 *    - Each set is evaluated independently against the rep bracket ceiling.
 *    - If Set 1 hits the ceiling (e.g. 12 reps with RIR >= 1), increment Set 1's weight next session.
 *    - Set 2 and Set 3 remain at their respective loads until each individually reaches the rep ceiling.
 * 2. Micro-loading & Proportional increments: Dumbbells <= 14kg never jump by 2kg.
 * 3. Multi-Session Stagnation & Deload: 3 consecutive stagnant sessions at RIR <= 1 trigger DELOAD (-10% load, 50% sets).
 * 4. RIR-Autoregulated e1RM evaluation for fatigue and plateau metrics.
 */
/**
 * Drops warm-up-like sets from a session's history.
 * A working set that sits far below the session's top load is either an unmarked warm-up or a
 * mistake; letting it through makes the engine prescribe it again as "set 1 target".
 */
const dropWarmupLikeSets = (sets: ExerciseSet[]): ExerciseSet[] => {
  const valid = sets.filter(s => s.completed && !s.isWarmup && s.weight > 0);
  if (valid.length < 2) return valid;
  const topWeight = Math.max(...valid.map(s => s.weight));
  return valid.filter(s => s.weight >= topWeight * 0.65);
};

/** Warm-up rows take a fraction of the working weight — they are never the working weight itself. */
export const WARMUP_RAMP = [0.5, 0.7, 0.85] as const;

export interface PlannedSetTarget {
  weight: number;
  reps: number;
  rir?: number;
}

/**
 * Maps a recommendation onto the sets that actually exist in the session.
 * Warm-up rows get an explicit ramp off the working weight, and every working row gets the
 * working weight itself — no warm-up weight can land in a non-warm-up set.
 */
export const buildSetTargetPlan = (
  sets: ExerciseSet[],
  rec: SmartOverloadRecommendation | null,
  fallbackWeight = 0
): Record<string, PlannedSetTarget> => {
  const plan: Record<string, PlannedSetTarget> = {};
  if (!sets.length) return plan;

  const recWeights = (rec?.setTargets || []).map(t => t.weight).filter(w => w > 0);
  const workingWeight =
    recWeights.length > 0 ? Math.max(...recWeights) : rec && rec.recWeight > 0 ? rec.recWeight : fallbackWeight;

  let warmupIdx = 0;
  let workingIdx = 0;

  for (const set of sets) {
    if (set.isWarmup) {
      const pct = WARMUP_RAMP[Math.min(warmupIdx, WARMUP_RAMP.length - 1)];
      plan[set.id] = {
        weight: Math.round(workingWeight * pct * 2) / 2,
        reps: set.reps || 10,
      };
      warmupIdx += 1;
      continue;
    }

    const target = rec?.setTargets?.[workingIdx];
    plan[set.id] = {
      weight: workingWeight,
      reps: target?.reps ?? rec?.recReps ?? set.reps,
      rir: target?.targetRir,
    };
    workingIdx += 1;
  }

  return plan;
};

export const calculateSmartAutoregulatedOverload = (
  exerciseName: string,
  equipment: string = '',
  pastCompletedSetsOrSessions: ExerciseSet[] | ExerciseSet[][],
  customTargetReps?: number,
  category: string = ''
): SmartOverloadRecommendation => {
  const bracket = getHypertrophyRepBracket(exerciseName, equipment, category);
  
  // Anchor bracket around custom routine target reps if specified
  const minReps = customTargetReps ? Math.max(3, customTargetReps - 2) : bracket.minReps;
  const maxReps = customTargetReps ? customTargetReps + 2 : bracket.maxReps;

  // Normalize multi-session history: pastSessions[0] = most recent, pastSessions[1] = previous, etc.
  let pastSessions: ExerciseSet[][] = [];
  if (Array.isArray(pastCompletedSetsOrSessions) && pastCompletedSetsOrSessions.length > 0) {
    if (Array.isArray(pastCompletedSetsOrSessions[0])) {
      pastSessions = (pastCompletedSetsOrSessions as ExerciseSet[][])
        .map(sList => dropWarmupLikeSets(sList))
        .filter(sList => sList.length > 0);
    } else {
      const valid = dropWarmupLikeSets(pastCompletedSetsOrSessions as ExerciseSet[]);
      if (valid.length > 0) pastSessions = [valid];
    }
  }

  if (pastSessions.length === 0) {
    const baseReps = customTargetReps || Math.round((minReps + maxReps) / 2);
    return {
      recWeight: 0,
      lastWeight: 0,
      recReps: baseReps,
      lastReps: baseReps,
      lastRir: 1,
      increment: 2.5,
      minBracketReps: minReps,
      maxBracketReps: maxReps,
      actionType: 'MAINTAIN',
      actionTitle: pick('Yeni Egzersiz', 'New Exercise'),
      badgeLabel: pick(`Yeni Egzersiz (${minReps}-${maxReps} Rep)`, `New Exercise (${minReps}-${maxReps} Reps)`),
      reason: pick(
        `Geçmiş seans verisi bulunamadı. ${bracket.archetype} için ${minReps}-${maxReps} tekrar aralığında uygun bir ağırlıkla başlayın.`,
        `No past session data found. Start with a suitable weight in the ${minReps}-${maxReps} rep range for ${bracket.archetype}.`
      ),
      isDoubleProgression: false,
      setTargets: [1, 2, 3].map(n => ({
        setNumber: n,
        weight: 0,
        reps: baseReps,
        targetRir: 1,
        status: 'MAINTAIN',
        reason: pick('Başlangıç seti', 'Starting set'),
      })),
    };
  }

  // Primary metrics from most recent session (Session 0)
  const recentSets = pastSessions[0];
  const weights = recentSets.map(s => s.weight);
  const reps = recentSets.map(s => s.reps);
  const rirs = recentSets.map(s => s.rir ?? 1);

  const lastMaxWeight = Math.max(...weights);
  const avgReps = Math.round(reps.reduce((a, b) => a + b, 0) / reps.length);
  const avgRir = Math.round(rirs.reduce((a, b) => a + b, 0) / rirs.length);
  const firstSetReps = reps[0] || avgReps;

  const defaultIncrement = calculateLoadIncrement(exerciseName, equipment, lastMaxWeight);

  // Check for Multi-Session Stagnation & Deload (3 consecutive stagnant sessions at RIR <= 1)
  const plateauHistory = detectPlateauAndDeload(pastSessions);

  if (plateauHistory.isDeloadRecommended) {
    const deloadWeight = parseFloat(Math.max(0, (lastMaxWeight * 0.90)).toFixed(1));
    const deloadReps = Math.round((minReps + maxReps) / 2);

    // Recommend 50% volume (e.g. 2 sets instead of 4)
    const deloadSetsCount = Math.max(2, Math.ceil(recentSets.length * 0.5));
    const deloadSetTargets: SetTargetRecommendation[] = [];
    for (let i = 0; i < deloadSetsCount; i++) {
      deloadSetTargets.push({
        setNumber: i + 1,
        weight: deloadWeight,
        reps: deloadReps,
        targetRir: 3, // Deload target RIR: 3+ (non-grinding)
        status: 'DELOAD',
        reason: pick('Aktif toparlanma ve yorgunluk boşaltımı (Deload)', 'Active recovery and fatigue dissipation (Deload)'),
      });
    }

    return {
      recWeight: deloadWeight,
      lastWeight: lastMaxWeight,
      recReps: deloadReps,
      lastReps: avgReps,
      lastRir: avgRir,
      increment: -(lastMaxWeight - deloadWeight),
      minBracketReps: minReps,
      maxBracketReps: maxReps,
      actionType: 'DELOAD',
      actionTitle: pick('Deload (Toparlanma)', 'Deload (Recovery)'),
      badgeLabel: pick(`Deload Önerisi (%50 Hacim, -%10 Yük)`, `Deload Recommended (50% Volume, -10% Load)`),
      reason:
        plateauHistory.recommendationNote ||
        pick(
          `Son 3 seansta platoya girildi. Kas dokusu ve eklemleri toparlamak için ağırlığı %10 düşürüp hacmi yarıya indirin.`,
          `Plateaued over the last 3 sessions. Reduce weight by 10% and cut volume in half to let muscles and joints recover.`
        ),
      isDoubleProgression: false,
      setTargets: deloadSetTargets,
      plateauHistory,
    };
  }

  // DYNAMIC DOUBLE PROGRESSION: Set-by-Set independent evaluation
  // Instead of averaging across sets, evaluate each set's previous load, reps, and RIR individually.
  const targetCount = Math.max(recentSets.length, 3);
  const ddpSetTargets: SetTargetRecommendation[] = [];

  for (let idx = 0; idx < targetCount; idx++) {
    const prevSet = recentSets[idx] || recentSets[recentSets.length - 1];
    const prevSetWeight = prevSet.weight;
    const prevSetReps = prevSet.reps;
    const prevSetRir = prevSet.rir ?? 1;
    const setIncrement = calculateLoadIncrement(exerciseName, equipment, prevSetWeight);

    let targetWeight = prevSetWeight;
    let targetReps = prevSetReps;
    let targetRir = 1;
    let setStatus: SetTargetRecommendation['status'] = 'MAINTAIN';
    let setReason = pick('Ağırlığı koruyun', 'Maintain weight');

    // Condition A: Set hit ceiling rep range with adequate RIR (>= 1) -> Increase weight for THIS set
    if (prevSetReps >= maxReps && prevSetRir >= 1) {
      targetWeight = parseFloat((prevSetWeight + setIncrement).toFixed(1));
      targetReps = minReps;
      setStatus = 'INCREASE_WEIGHT';
      setReason = pick(
        `Tavana (${maxReps} tekrar) ulaşıldı: +${setIncrement}kg ekleyip ${minReps} tekrardan seriyi başlatın.`,
        `Rep ceiling (${maxReps} reps) reached: add +${setIncrement}kg and restart at ${minReps} reps.`
      );
    }
    // Condition B: Underloaded / very easy set (RIR >= 3) -> Step up weight
    else if (prevSetRir >= 3) {
      const aggStep = Math.max(setIncrement, 1.0);
      targetWeight = parseFloat((prevSetWeight + aggStep).toFixed(1));
      targetReps = Math.max(minReps, Math.min(maxReps, prevSetReps));
      setStatus = 'INCREASE_WEIGHT';
      setReason = pick(
        `Set çok rahat geçti (RIR ${prevSetRir}): +${aggStep}kg ağırlık artırın.`,
        `Set felt very easy (RIR ${prevSetRir}): increase weight by +${aggStep}kg.`
      );
    }
    // Condition C: Inside bracket (minReps <= reps < maxReps) with good RIR (>= 1) -> Increase reps for this set
    else if (prevSetRir >= 1 && prevSetReps >= minReps) {
      targetWeight = prevSetWeight;
      targetReps = Math.min(maxReps, prevSetReps + 1);
      setStatus = 'INCREASE_REPS';
      setReason = pick(
        `Ağırlığı koruyun (${prevSetWeight}kg), tavana doğru +1 tekrar hedefleyin (${targetReps} tekrar).`,
        `Maintain weight (${prevSetWeight}kg) and aim for +1 rep toward the ceiling (${targetReps} reps).`
      );
    }
    // Condition D: Severe underperformance (reps < minReps - 1 and RIR 0) -> Micro-deload / reduce weight for this set
    else if (prevSetReps < minReps - 1 && prevSetRir === 0) {
      targetWeight = Math.max(0, parseFloat((prevSetWeight - setIncrement).toFixed(1)));
      targetReps = minReps;
      setStatus = 'REDUCE_WEIGHT';
      setReason = pick(
        `Yüksek yorgunluk/erken tükeniş: Ağırlığı bir kademe hafifletin (${targetWeight}kg).`,
        `High fatigue / early failure: drop weight by one increment (${targetWeight}kg).`
      );
    }
    // Condition E: Maintain weight & reps
    else {
      targetWeight = prevSetWeight;
      targetReps = Math.max(minReps, Math.min(maxReps, prevSetReps));
      setStatus = 'MAINTAIN';
      setReason = pick(
        `Temiz form ile ${prevSetWeight}kg'da toparlanarak devam edin.`,
        `Continue recovering at ${prevSetWeight}kg with clean form.`
      );
    }

    ddpSetTargets.push({
      setNumber: idx + 1,
      weight: targetWeight,
      reps: targetReps,
      targetRir,
      status: setStatus,
      reason: setReason,
    });
  }

  // Top-level action summary (driven primarily by Set 1 / Top Set in DDP)
  const set1Recommendation = ddpSetTargets[0];
  const recWeight = set1Recommendation.weight;
  const recReps = set1Recommendation.reps;

  // MULTI-SESSION ISOLATED DIP OUTLIER DETECTION
  if (pastSessions.length >= 2) {
    const prevSets = pastSessions[1];
    const prevMaxWeight = Math.max(...prevSets.map(s => s.weight));
    const prevAvgReps = Math.round(prevSets.reduce((a, b) => a + b.reps, 0) / prevSets.length);

    const isIsolatedDip = (lastMaxWeight >= prevMaxWeight) && (prevAvgReps >= minReps) && (avgReps < minReps || avgRir === 0);
    if (isIsolatedDip) {
      return {
        recWeight: prevMaxWeight,
        lastWeight: lastMaxWeight,
        recReps: prevAvgReps,
        lastReps: avgReps,
        lastRir: avgRir,
        increment: 0,
        minBracketReps: minReps,
        maxBracketReps: maxReps,
        actionType: 'MAINTAIN',
        actionTitle: pick('Ağırlığı Koru', 'Maintain Weight'),
        badgeLabel: pick(`Ağırlığı Koru (${prevMaxWeight} kg)`, `Maintain Weight (${prevMaxWeight} kg)`),
        reason: pick(
          `Geçmiş seans trendinize göre son seansta geçici bir yorgunluk/düşüş yaşandı. Serinizi korumak için ${prevMaxWeight} kg ile ${prevAvgReps} tekrar toparlanma hedefleyin.`,
          `Compared to your recent trend, the last session showed a temporary dip/fatigue. Target a recovery session at ${prevMaxWeight} kg for ${prevAvgReps} reps to protect your progression.`
        ),
        isDoubleProgression: true,
        setTargets: ddpSetTargets,
        plateauHistory,
      };
    }
  }

  // Classify overall primary action type based on Set 1 DDP status
  if (set1Recommendation.status === 'INCREASE_WEIGHT') {
    const isAggressive = (recentSets[0]?.rir ?? 1) >= 3;
    const actionType: OverloadActionType = isAggressive ? 'AGGRESSIVE_MORE_WEIGHT' : 'MORE_WEIGHT';
    const actionTitle = pick('Ağırlık Artır (Set 1)', 'Increase Weight (Set 1)');
    const badgeLabel = pick(`Ağırlık Artır (${recWeight} kg)`, `Increase Weight (${recWeight} kg)`);
    const reason = pick(
      `Set 1 tekrar tavanını aştı (DDP). 1. sette ${recWeight} kg'a çıkın; sonraki setleri bağımsız olarak kendi tavanlarına ulaştıkça artırın.`,
      `Set 1 reached the rep ceiling (DDP). Move up to ${recWeight} kg on Set 1; progress subsequent sets independently as each hits its ceiling.`
    );

    return {
      recWeight,
      lastWeight: lastMaxWeight,
      recReps,
      lastReps: avgReps,
      lastRir: avgRir,
      increment: defaultIncrement,
      minBracketReps: minReps,
      maxBracketReps: maxReps,
      actionType,
      actionTitle,
      badgeLabel,
      reason,
      isDoubleProgression: true,
      setTargets: ddpSetTargets,
      plateauHistory,
    };
  }

  if (set1Recommendation.status === 'INCREASE_REPS') {
    return {
      recWeight: lastMaxWeight,
      lastWeight: lastMaxWeight,
      recReps: Math.min(maxReps, firstSetReps + 1),
      lastReps: avgReps,
      lastRir: avgRir,
      increment: 0,
      minBracketReps: minReps,
      maxBracketReps: maxReps,
      actionType: 'MORE_REPS',
      actionTitle: pick('Tekrar Artır', 'Increase Reps'),
      badgeLabel: pick(`Tekrar Artır (+1 Rep)`, `Increase Reps (+1 Rep)`),
      reason: pick(
        `Ağırlığı koruyun (${lastMaxWeight} kg). Dinamik Çift Aşamalı Yükleme (DDP): Her set bağımsız olarak ${maxReps} tekrar tavanına ulaşana kadar önce tekrar artırın.`,
        `Maintain weight (${lastMaxWeight} kg). Dynamic Double Progression (DDP): add reps first until each set independently reaches the ${maxReps}-rep ceiling.`
      ),
      isDoubleProgression: true,
      setTargets: ddpSetTargets,
      plateauHistory,
    };
  }

  if (set1Recommendation.status === 'REDUCE_WEIGHT') {
    return {
      recWeight,
      lastWeight: lastMaxWeight,
      recReps: minReps,
      lastReps: avgReps,
      lastRir: avgRir,
      increment: -defaultIncrement,
      minBracketReps: minReps,
      maxBracketReps: maxReps,
      actionType: 'LESS_WEIGHT',
      actionTitle: pick('Ağırlığı Azalt', 'Reduce Weight'),
      badgeLabel: pick(`Ağırlığı Azalt (${recWeight} kg)`, `Reduce Weight (${recWeight} kg)`),
      reason: pick(
        `Son seans tükenişte ve hedefin altında kaldı. Kas toparlanması için ağırlığı hafifletin (${recWeight} kg).`,
        `Last session reached failure below target. Lighten the load (${recWeight} kg) to support muscle recovery.`
      ),
      isDoubleProgression: false,
      setTargets: ddpSetTargets,
      plateauHistory,
    };
  }

  return {
    recWeight: lastMaxWeight,
    lastWeight: lastMaxWeight,
    recReps: Math.max(minReps, Math.min(maxReps, avgReps)),
    lastReps: avgReps,
    lastRir: avgRir,
    increment: 0,
    minBracketReps: minReps,
    maxBracketReps: maxReps,
    actionType: 'MAINTAIN',
    actionTitle: pick('Ağırlığı Koru', 'Maintain Weight'),
    badgeLabel: pick(`Ağırlığı Koru (Form Sabit)`, `Maintain Weight (Keep Form)`),
    reason: pick(
      `Temiz hareket formu ve RIR 1-2 aralığında kalarak aynı ağırlıkta (${lastMaxWeight} kg) devam edin.`,
      `Stay at ${lastMaxWeight} kg with clean technique and RIR 1-2.`
    ),
    isDoubleProgression: true,
    setTargets: ddpSetTargets,
    plateauHistory,
  };
};

/**
 * Evaluates weekly effective hard sets (RIR <= 3, non-warmup) per muscle group
 * against scientific volume landmarks:
 * - MEV (Minimum Effective Volume): 6-8 sets/week
 * - MAV (Maximum Adaptive Volume): 10-18 sets/week
 * - MRV (Maximum Recoverable Volume): 20+ sets/week
 */
export const evaluateWeeklyMuscleVolumeLandmarks = (
  workouts: WorkoutSession[]
): Record<string, { hardSets: number; status: 'BELOW_MEV' | 'MEV' | 'MAV' | 'MRV' | 'OVER_MRV'; label: string }> => {
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const hardSetsMap: Record<MuscleCategory, number> = {
    'Göğüs': 0,
    'Sırt': 0,
    'Bacak': 0,
    'Omuz': 0,
    'Ön Kol': 0,
    'Arka Kol': 0,
    'Karın': 0,
    'Kardiyo': 0,
  };

  workouts.forEach(w => {
    if (w.completed === false) return;
    const [year, month, day] = w.date.split('-').map(Number);
    const workoutDate = new Date(year, month - 1, day);
    if (workoutDate < sevenDaysAgo) return;

    w.exercises.forEach(ex => {
      if (ex.category === 'Kardiyo') return;
      ex.sets.forEach(s => {
        // Count hard sets: completed, non-warmup, and taken close to failure (RIR <= 3)
        if (s.completed && !s.isWarmup && (s.rir === undefined || s.rir <= 3)) {
          if (ex.category && hardSetsMap[ex.category] !== undefined) {
            hardSetsMap[ex.category]++;
          }
        }
      });
    });
  });

  const result: Record<string, { hardSets: number; status: 'BELOW_MEV' | 'MEV' | 'MAV' | 'MRV' | 'OVER_MRV'; label: string }> = {};

  (Object.keys(hardSetsMap) as MuscleCategory[]).forEach(muscle => {
    if (muscle === 'Kardiyo') return;
    const sets = hardSetsMap[muscle];
    let status: 'BELOW_MEV' | 'MEV' | 'MAV' | 'MRV' | 'OVER_MRV' = 'BELOW_MEV';
    let label = pick('Hacim Yetersiz (<6 Set)', 'Insufficient Volume (<6 Sets)');

    if (sets >= 22) {
      status = 'OVER_MRV';
      label = pick('Aşırı Yükleme (>22 Set / Overtraining Riski)', 'Overload (>22 Sets / Overtraining Risk)');
    } else if (sets >= 19) {
      status = 'MRV';
      label = pick('Tavan Hacim (MRV: 19-22 Set)', 'Ceiling Volume (MRV: 19-22 Sets)');
    } else if (sets >= 10) {
      status = 'MAV';
      label = pick('İdeal Hipertrofi Aralığı (MAV: 10-18 Set)', 'Ideal Hypertrophy Range (MAV: 10-18 Sets)');
    } else if (sets >= 6) {
      status = 'MEV';
      label = pick('Minimum Etkili Hacim (MEV: 6-9 Set)', 'Minimum Effective Volume (MEV: 6-9 Sets)');
    }

    result[muscle] = { hardSets: sets, status, label };
  });

  return result;
};

/**
 * 100% LOCAL & OFFLINE SPORTS SCIENCE COACH ANALYTICS
 * (No external APIs or network requests needed)
 */
export const generateLocalCoachAnalysis = (
  workouts: WorkoutSession[],
  prs: Record<string, PersonalRecord>
): CoachAnalysisResult => {
  const stats = calculateUserStats(workouts);
  const nowTime = new Date().toLocaleTimeString(getActiveLocaleTag(), { hour: '2-digit', minute: '2-digit' });

  if (workouts.length === 0) {
    return {
      summary: pick(
        'Henüz antrenman kaydı bulunmuyor. İlk antrenmanınızı tamamladıktan sonra performans analiziniz burada görüntülenecektir.',
        'No workouts logged yet. Your performance analysis will appear here after you complete your first workout.'
      ),
      recommendations: [
        pick('Haftalık 3-4 gün antrenman hedefi belirleyin.', 'Set a goal of 3-4 training days per week.'),
        pick('Her sert sette RIR 1-2 seviyesini hedefleyerek tükenişe yakın çalışın.', 'Train close to failure by targeting RIR 1-2 on every hard set.'),
        pick('Kardiyo seanslarınızı antrenman sonrasına planlayın.', 'Schedule your cardio sessions after lifting.'),
      ],
      muscleBalanceComment: pick('Henüz kas grubu verisi birikmedi.', 'Not enough muscle group data yet.'),
      overloadTip: pick('Temel bileşik (Barbell/Dumbbell) hareketlerle başlayın.', 'Start with foundational compound (Barbell/Dumbbell) movements.'),
      score: 75,
      timestamp: nowTime,
    };
  }

  const prCount = Object.keys(prs).length;
  const volumeLandmarks = evaluateWeeklyMuscleVolumeLandmarks(workouts);

  // Identify any muscle groups in MAV, MEV, or approaching MRV
  const activeLandmarks = Object.entries(volumeLandmarks).filter(([_, v]) => v.hardSets > 0);
  const mavGroups = activeLandmarks.filter(([_, v]) => v.status === 'MAV').map(([k]) => translateCategory(k));
  const overMrvGroups = activeLandmarks.filter(([_, v]) => v.status === 'OVER_MRV').map(([k]) => translateCategory(k));
  const belowMevGroups = activeLandmarks.filter(([_, v]) => v.status === 'BELOW_MEV').map(([k]) => translateCategory(k));

  let summary = pick(
    `Son 7 günde toplam ${stats.totalHardSets} sert set (RIR ≤ 3) tamamlandı. Aktif gerilim süresi (TUT): ${stats.activeWorkTimeMinutes} dk. Program uyum oranınız %${stats.avgWorkoutCompliance}.`,
    `Completed ${stats.totalHardSets} hard sets (RIR ≤ 3) in the last 7 days. Active time under tension (TUT): ${stats.activeWorkTimeMinutes} min. Program compliance: ${stats.avgWorkoutCompliance}%.`
  );
  
  let overloadTip = pick(
    'Dinamik Çift Aşamalı Yükleme (DDP): 1. set tavan tekrara ulaştığında sadece 1. setin yükünü artırın; diğer setler bağımsız ilerlesin.',
    'Dynamic Double Progression (DDP): when Set 1 hits the rep ceiling, increase only Set 1; let remaining sets progress independently.'
  );
  if (overMrvGroups.length > 0) {
    overloadTip = pick(
      `${overMrvGroups.join(', ')} bölgesi için haftalık hacim MRV (20+ set) sınırını aştı. Toparlanma için hacmi MAV seviyesine çekin.`,
      `Weekly volume for ${overMrvGroups.join(', ')} exceeded MRV (20+ sets). Reduce volume back to MAV to recover.`
    );
  }

  let muscleBalance = pick(
    'Kas grupları genelinde çalışma seti dağılımı dengeli ilerliyor.',
    'Working set distribution is balanced across muscle groups.'
  );
  if (mavGroups.length > 0) {
    muscleBalance = pick(
      `${mavGroups.join(', ')} grubu ideal hipertrofi hacminde (MAV: 10-18 set/hafta).`,
      `${mavGroups.join(', ')} in the ideal hypertrophy volume range (MAV: 10-18 sets/week).`
    );
  }
  if (belowMevGroups.length > 0 && belowMevGroups.length <= 3) {
    muscleBalance += pick(
      ` ${belowMevGroups.join(', ')} henüz MEV (<6 set) altında.`,
      ` ${belowMevGroups.join(', ')} still below MEV (<6 sets).`
    );
  }

  let score = 85;
  if (stats.streakDays >= 3) score += 5;
  if (stats.avgWorkoutCompliance >= 90) score += 5;
  if (prCount >= 3) score += 3;
  if (overMrvGroups.length > 0) score -= 6; // Penalize overtraining

  // Biomechanical & Fatigue Analysis across recent sessions
  let highAxialCount = 0;
  let lengthenedBiasedCount = 0;
  workouts.slice(0, 3).forEach(w => {
    w.exercises?.forEach(ex => {
      const p = getBiomechanicalProfile(ex.exerciseName, ex.equipment, ex.category);
      if (p.axialLoadingIndex >= 2) highAxialCount++;
      if (p.resistanceProfile === 'LENGTHENED' || p.stimulusMultiplier >= 1.25) lengthenedBiasedCount++;
    });
  });

  const recs = [
    pick(
      `Haftalık sert setleriniz (RIR ≤ 3) kas gelişimini tetikleyen efektif aralıkta.`,
      `Your weekly hard sets (RIR ≤ 3) are in the effective hypertrophy stimulus range.`
    ),
    pick(
      `Dinamik Çift Aşamalı Yükleme (DDP) ile her seti bağımsız takip edin; hafif dambıllarda mikro yükleme uygulayın.`,
      `Track each set independently with Dynamic Double Progression (DDP); use micro-loading on lighter dumbbells.`
    ),
    pick(
      `Aynı kiloda 3 seans üst üste takılma yaşanırsa sistem otomatik Deload (yarı hacim, -%10 yük) önerecektir.`,
      `If you stall at the same load for 3 consecutive sessions, the system will automatically recommend a Deload (half volume, -10% load).`
    ),
  ];

  if (highAxialCount >= 3) {
    recs.push(
      pick(
        `Yüksek aksiyel yükleme (omurga basısı) tespit edildi: Ağır serbest bileşiklerde dinlenme süresini dinamik olarak 3+ dakikaya çıkarın.`,
        `High axial loading (spinal compression) detected: dynamically extend rest intervals to 3+ minutes on heavy free-weight compounds.`
      )
    );
  }
  if (lengthenedBiasedCount >= 4) {
    recs.push(
      pick(
        `Gerilmiş pozisyonda yüksek mekanik gerilim (Lengthened-Biased) tespit edildi: Kas toparlanma süresini 48-72 saat olarak koruyun.`,
        `High stretch-mediated tension (Lengthened-Biased) detected: allow 48-72 hours for muscle recovery.`
      )
    );
  }

  return {
    summary,
    recommendations: recs,
    muscleBalanceComment: muscleBalance,
    overloadTip,
    score: Math.min(99, Math.max(50, score)),
    timestamp: nowTime,
    weeklyHardSetsByMuscle: volumeLandmarks,
  };
};

/**
 * ============================================================================
 * PHASE 2: ADVANCED BIOMECHANICS, DYNAMIC REST & MESOCYCLE AUTOREGULATION
 * ============================================================================
 */

/**
 * 1. Get Biomechanical Profile for any exercise based on movement characteristics,
 * spinal axial compression, resistance profile (stretch bias), and fatigue decay.
 */
export const getBiomechanicalProfile = (
  exerciseName: string,
  equipment: string = '',
  category: string = ''
): BiomechanicalProfile => {
  const name = exerciseName.toLowerCase();
  const eq = equipment.toLowerCase();
  const cat = category.toLowerCase();

  // A. High Axial Free-Weight Compounds (Ai = 3)
  // Conventional/Sumo Deadlift, Back Squat, Good Mornings, Standing OHP, Barbell Bent-over Row
  if (
    (name.includes('deadlift') && !name.includes('romanian') && !name.includes('rdl')) ||
    (name.includes('squat') &&
      !name.includes('front') &&
      !name.includes('split') &&
      !name.includes('hack') &&
      !name.includes('pendulum') &&
      !name.includes('belt') &&
      !name.includes('goblet') &&
      !name.includes('sissy') &&
      !name.includes('v-squat') &&
      !name.includes('calf')) ||
    name.includes('good morning') ||
    (name.includes('overhead') &&
      eq.includes('barbell') &&
      !name.includes('seated') &&
      !name.includes('triceps') &&
      !name.includes('extension')) ||
    ((name.includes('bent-over') || name.includes('bent over')) && eq.includes('barbell'))
  ) {
    return {
      axialLoadingIndex: 3,
      resistanceProfile: 'LENGTHENED',
      stimulusMultiplier: 1.25,
      decayConstantLambda: 0.085,
      standardRestSeconds: 180,
    };
  }

  // B. Moderate Axial / Extreme Lengthened Tension Lower (Ai = 2)
  // RDL, Romanian Deadlift, Front Squat, Bulgarian Split Squat, Walking Lunges
  if (
    name.includes('romanian deadlift') ||
    name.includes('rdl') ||
    name.includes('front squat') ||
    name.includes('bulgarian') ||
    name.includes('lunge') ||
    name.includes('goblet')
  ) {
    return {
      axialLoadingIndex: 2,
      resistanceProfile: 'LENGTHENED',
      stimulusMultiplier: 1.40, // High stretch tension on glutes/hamstrings
      decayConstantLambda: 0.075,
      standardRestSeconds: 150,
    };
  }

  // C1. Lengthened-Biased Pure Isolations (Ai = 0)
  // Checked BEFORE low-axial compounds so Barbell/Dumbbell isolations (Incline Dumbbell Curl,
  // Dumbbell Flye, Dumbbell Pullover, Overhead Dumbbell Triceps Extension) aren't shadowed.
  if (
    name.includes('seated leg curl') ||
    (name.includes('incline') && name.includes('curl')) ||
    (name.includes('overhead') && (name.includes('triceps') || name.includes('extension'))) ||
    name.includes('bayesian') ||
    name.includes('fly') ||
    name.includes('pullover')
  ) {
    return {
      axialLoadingIndex: 0,
      resistanceProfile: 'LENGTHENED',
      stimulusMultiplier: 1.35,
      decayConstantLambda: 0.045,
      standardRestSeconds: 90,
    };
  }

  // C2. Shortened-Biased Isolations / Lockout-Dominant Moves (Ai = 0)
  // Pec Deck peak, Cable Kickback, Barbell Hip Thrust lockout, Shrugs, Abductor/Adductor
  if (
    name.includes('pec deck') ||
    name.includes('kickback') ||
    name.includes('hip thrust') ||
    name.includes('abductor') ||
    name.includes('adductor') ||
    name.includes('shrug')
  ) {
    return {
      axialLoadingIndex: 0,
      resistanceProfile: 'SHORTENED',
      stimulusMultiplier: 1.05,
      decayConstantLambda: 0.040,
      standardRestSeconds: 60,
    };
  }

  const isPeripheralIsolationName =
    name.includes('curl') ||
    name.includes('extension') ||
    name.includes('pushdown') ||
    name.includes('skullcrusher') ||
    name.includes('lateral raise') ||
    name.includes('front raise') ||
    name.includes('rear delt') ||
    name.includes('face pull') ||
    name.includes('upright row') ||
    name.includes('straight-arm') ||
    name.includes('straight arm') ||
    name.includes('calf') ||
    name.includes('kalf') ||
    name.includes('crunch') ||
    name.includes('sissy') ||
    name.includes('triceps press') ||
    name.includes('wrist') ||
    name.includes('forearm');

  // D. Low Axial / Non-Spinal Compounds (Ai = 1)
  // Leg Press, Hack Squat, Chest-Supported T-Bar Row, Seated DB OHP, Bench Press, Dips, Pulldowns
  if (
    !isPeripheralIsolationName &&
    (name.includes('leg press') ||
      name.includes('hack squat') ||
      name.includes('pendulum') ||
      name.includes('belt squat') ||
      name.includes('v-squat') ||
      name.includes('t-bar') ||
      name.includes('bench press') ||
      name.includes('chest press') ||
      name.includes('press') ||
      name.includes('pulldown') ||
      name.includes('pull-up') ||
      name.includes('pullup') ||
      name.includes('chin-up') ||
      name.includes('chinup') ||
      name.includes('dip') ||
      name.includes('seated row') ||
      name.includes('row') ||
      eq.includes('barbell') ||
      eq.includes('dumbbell'))
  ) {
    const isLengthened = name.includes('incline') || name.includes('camber') || name.includes('deficit');
    return {
      axialLoadingIndex: 1,
      resistanceProfile: isLengthened ? 'LENGTHENED' : 'UNIFORM',
      stimulusMultiplier: isLengthened ? 1.25 : 1.15,
      decayConstantLambda: 0.060,
      standardRestSeconds: 120,
    };
  }

  // F. Default Uniform Pure Peripheral Isolation
  const isIsolation = cat.includes('omuz') || cat.includes('ön kol') || cat.includes('arka kol') || cat.includes('karın');
  return {
    axialLoadingIndex: 0,
    resistanceProfile: 'UNIFORM',
    stimulusMultiplier: 1.10,
    decayConstantLambda: isIsolation ? 0.040 : 0.055,
    standardRestSeconds: isIsolation ? 75 : 90,
  };
};

/**
 * 2. Dynamic Rest Interval Scaling Model:
 * Implements: T_rest_recommended = T_rest_base * (1 + 0.15 * (3 - RIR)) * (1 + 0.10 * axialIndex)
 *
 * Base rest rules (from Spec 2.2):
 * - Ai >= 2 & I_rel >= 0.80 -> 180s
 * - Ai >= 2 & I_rel < 0.80  -> 120s
 * - Ai = 1                  -> 120s
 * - Ai = 0 & compound       -> 90s
 * - Ai = 0 & isolation      -> 60 - 75s
 */
export const calculateDynamicRestSeconds = (
  baseRestSeconds: number,
  rir: number = 2,
  axialLoadingIndex: 0 | 1 | 2 | 3 = 0,
  weight?: number,
  e1rm?: number
): number => {
  let standardBase = baseRestSeconds;

  // If intensity can be inferred, calibrate baseRestSeconds according to formula with safe bounds
  if (weight && weight > 0 && e1rm && e1rm > 0) {
    const intensity = Math.min(1.0, Math.max(0, weight / e1rm));
    if (axialLoadingIndex >= 2) {
      standardBase = intensity >= 0.80 ? 180 : 120;
    } else if (axialLoadingIndex === 1) {
      standardBase = 120;
    }
  }

  const safeRir = Math.max(0, Math.min(5, rir));
  const rirFactor = 1 + 0.15 * (3 - safeRir);
  const axialFactor = 1 + 0.10 * axialLoadingIndex;

  const calculated = Math.round(standardBase * rirFactor * axialFactor);
  // Sensible lower/upper bounds (45s to 360s)
  return Math.max(45, Math.min(360, calculated));
};

/**
 * 3. Exponential Fatigue Decay Rep Prediction:
 * R_k = round( R_1 * exp(-lambda * (k - 1)) * (T_rest / T_standard)^gamma )
 *
 * gamma = 0.25 (Rest Sensitivity Exponent)
 */
export const predictFatigueDecayReps = (
  topSetReps: number,
  setIndex: number, // 1-based set number: 1, 2, 3...
  lambda: number = 0.06,
  actualRestSeconds?: number,
  standardRestSeconds: number = 90
): number => {
  if (!topSetReps || topSetReps <= 0) return 0;
  if (setIndex <= 1) return topSetReps;

  const safeStandardRest = standardRestSeconds > 0 ? standardRestSeconds : 90;
  const restSeconds = actualRestSeconds !== undefined && actualRestSeconds > 0 ? actualRestSeconds : safeStandardRest;
  const restFactor = Math.pow(Math.max(0.4, Math.min(2.0, restSeconds / safeStandardRest)), 0.25);
  const decayExponent = -lambda * (setIndex - 1);
  const predicted = topSetReps * Math.exp(decayExponent) * restFactor;

  return Math.max(1, Math.round(predicted));
};

/**
 * 4. Suggest Back-Off Weight Drop:
 * If fatigue decay predicts next set reps will fall below minReps bracket bound,
 * automatically recommend 5% to 8% weight reduction to preserve hypertrophy volume.
 */
export const suggestBackOffWeightDrop = (
  predictedReps: number,
  minReps: number,
  currentWeight: number,
  equipment: string = '',
  axialIndex: 0 | 1 | 2 | 3 = 0
): IntraWorkoutBackOffRecommendation => {
  const targetRepRange: [number, number] = [minReps, minReps + 4];

  if (predictedReps >= minReps || currentWeight <= 0) {
    return {
      shouldDropWeight: false,
      currentWeight,
      recommendedWeight: currentWeight,
      predictedReps,
      targetRepRange,
      dropPercentage: 0,
      reason: pick(
        `Nöromüsküler düşüş normal: Tahmini tekrar (${predictedReps} tekrar) hedef aralığın içinde (≥ ${minReps} tekrar). ${currentWeight} kg ile devam edin.`,
        `Neuromuscular decay normal: Rep fall-off (${predictedReps} reps) is within target bracket (≥ ${minReps} reps). Maintain ${currentWeight} kg.`
      ),
    };
  }

  // Axial movements experience greater systemic fatigue -> 8% drop, isolated movements -> 5% - 7.5%
  const dropPct = axialIndex >= 2 ? 0.08 : 0.065;
  const rawDroppedWeight = currentWeight * (1 - dropPct);

  // Round according to equipment step size
  const step = calculateLoadIncrement('drop_calc', equipment, currentWeight);
  const recommendedWeight = Math.max(step, Math.round(rawDroppedWeight / step) * step);

  return {
    shouldDropWeight: true,
    currentWeight,
    recommendedWeight: parseFloat(recommendedWeight.toFixed(1)),
    predictedReps,
    targetRepRange,
    dropPercentage: Math.round(dropPct * 100),
    reason: pick(
      `Antrenman içi yorgunluk tespit edildi: Tahmini tekrar (${predictedReps}) alt sınırın (${minReps}) altına düşüyor. Etkili hipertrofi aralığında kalmak için ~%${Math.round(dropPct * 100)} ağırlık düşürme önerilir.`,
      `Intra-workout fatigue detected: Predicted reps (${predictedReps}) drop below min bracket (${minReps}). Back-off drop of ~${Math.round(dropPct * 100)}% recommended to stay in effective hypertrophy bracket.`
    ),
  };
};

/**
 * 5. Mesocycle Phase & Target RIR Helper:
 * Guides the user through a 4 to 6 week hypertrophy mesocycle:
 * - Week 1: Accumulation 1 -> 3 RIR (Establish clean motor pattern at MEV)
 * - Week 2: Accumulation 2 -> 2 RIR (DDP progressive overload)
 * - Week 3: Accumulation 3 -> 2 RIR (MAV volume ramp)
 * - Week 4: Peak Overload  -> 1 RIR (MAV Upper)
 * - Week 5: Overreaching   -> 0 - 1 RIR (MRV limit test)
 * - Deload: Planned/Reactive -> 4 RIR (50% volume, -10% load)
 */
export const getMesocyclePhaseTarget = (
  phase: MesocyclePhase | string,
  weekNumber: number = 1
): {
  phase: MesocyclePhase;
  targetRir: number;
  volumeFocus: string;
  intensityDescription: string;
} => {
  switch (phase) {
    case 'ACCUMULATION_W1':
      return {
        phase: 'ACCUMULATION_W1',
        targetRir: 3,
        volumeFocus: pick('Minimum Etkili Hacim (MEV)', 'Minimum Effective Volume (MEV)'),
        intensityDescription: pick(
          'RIR 3 - Temiz hareket formu ve başlangıç yükleme temeli.',
          'RIR 3 - Clean movement technique and baseline loading.'
        ),
      };
    case 'ACCUMULATION_W2':
      return {
        phase: 'ACCUMULATION_W2',
        targetRir: 2,
        volumeFocus: pick('Erken Birikim (MEV + 2 set)', 'Early Accumulation (MEV + 2 sets)'),
        intensityDescription: pick(
          'RIR 2 - Dinamik çift aşamalı yükleme ile tekrar/ağırlık artışı.',
          'RIR 2 - Rep and load progression via dynamic double progression.'
        ),
      };
    case 'ACCUMULATION_W3':
      return {
        phase: 'ACCUMULATION_W3',
        targetRir: 2,
        volumeFocus: pick('Orta Birikim (MAV Alt Sınır)', 'Mid Accumulation (Lower MAV)'),
        intensityDescription: pick(
          'RIR 2 - Temel bileşik hareketlerde set hacmini artırma.',
          'RIR 2 - Ramping set volume on primary compound movements.'
        ),
      };
    case 'ACCUMULATION_W4':
      return {
        phase: 'ACCUMULATION_W4',
        targetRir: 1,
        volumeFocus: pick('Zirve Yükleme (MAV Üst Sınır)', 'Peak Overload (Upper MAV)'),
        intensityDescription: pick(
          'RIR 1 - Yüksek efor ve hipertrofi zirve uyarımı.',
          'RIR 1 - High effort and peak hypertrophy stimulus.'
        ),
      };
    case 'OVERREACHING':
      return {
        phase: 'OVERREACHING',
        targetRir: 0,
        volumeFocus: pick('Maksimum Toparlanabilir Hacim (MRV)', 'Maximum Recoverable Volume (MRV)'),
        intensityDescription: pick(
          'RIR 0-1 - Tam tükeniş testi ve overreaching mikro döngüsü.',
          'RIR 0-1 - Near-failure testing and overreaching microcycle.'
        ),
      };
    case 'REACTIVE_DELOAD':
      return {
        phase: 'REACTIVE_DELOAD',
        targetRir: 4,
        volumeFocus: pick('Reaktif Deload (%50 Hacim, -%10 Yük)', 'Reactive Deload (50% Volume, -10% Load)'),
        intensityDescription: pick(
          'RIR 4 - Akut platodan ve yüksek yorgunluktan toparlanma.',
          'RIR 4 - Recovering from acute plateau and high fatigue.'
        ),
      };
    case 'PLANNED_DELOAD':
    default:
      if (weekNumber === 1) {
        return {
          phase: 'ACCUMULATION_W1',
          targetRir: 3,
          volumeFocus: pick('Minimum Etkili Hacim (MEV)', 'Minimum Effective Volume (MEV)'),
          intensityDescription: pick(
            'RIR 3 - Temiz form ve başlangıç yükleme temeli.',
            'RIR 3 - Clean form and baseline loading.'
          ),
        };
      }
      return {
        phase: 'PLANNED_DELOAD',
        targetRir: 4,
        volumeFocus: pick('Planlı Deload (%50 Hacim, -%10 Yük)', 'Planned Deload (50% Volume, -10% Load)'),
        intensityDescription: pick(
          'RIR 4-5 - Santral sinir sistemi ve bağ dokusu tam toparlanması.',
          'RIR 4-5 - Full CNS and connective tissue recovery.'
        ),
      };
  }
};

/**
 * 6. RP Hypertrophy Volume Adaptation Rule:
 * - If pump=3 & soreness<=2 & jointAche=0 -> +1 set next week (MAV volume accumulation)
 * - If soreness=3 OR jointAche>=2 -> -1 to -2 sets next week or trigger exercise swap / deload
 * - Otherwise maintain volume or minor adaptation
 */
export const calculateHypertrophyVolumeAdaptation = (
  feedback?: ExerciseFeedback
): HypertrophyFeedbackAdaptation => {
  if (!feedback) {
    return {
      setDelta: 0,
      action: 'MAINTAIN',
      reason: pick(
        'Geri bildirim belirtilmedi. Mevcut set hacmi korunuyor.',
        'No feedback provided. Keeping current set volume.'
      ),
    };
  }

  const { pumpRating = 2, sorenessRating = 2, jointAcheRating = 0 } = feedback;

  // Limiting joint pain or severe fatigue/soreness -> Deload or swap
  if (jointAcheRating >= 2) {
    return {
      setDelta: -2,
      action: 'DELOAD_OR_SWAP',
      reason: pick(
        'Eklemlerde ağrı/rahatsızlık yüksek. Aşırı yıpranmayı önlemek için -2 set azaltın veya biyomekanik alternatif egzersize geçin.',
        'Joint pain/discomfort is high. Drop 2 sets or switch to a biomechanically friendly alternative to prevent overuse.'
      ),
    };
  }

  if (sorenessRating === 3) {
    return {
      setDelta: -1,
      action: 'REDUCE_SET',
      reason: pick(
        'Aşırı yorgunluk/kas ağrısı (DOMS) ve toparlanma yetersizliği. Gelecek hafta -1 set azaltarak toparlanmayı destekleyin.',
        'Excessive fatigue/muscle soreness (DOMS) and poor recovery. Reduce by 1 set next week to support recovery.'
      ),
    };
  }

  // Peak pump / optimal fatigue with zero discomfort -> Volume accumulation
  if (pumpRating === 3 && sorenessRating <= 2 && jointAcheRating === 0) {
    return {
      setDelta: 1,
      action: 'ADD_SET',
      reason: pick(
        'Yüksek efor/uyarım, sıfır eklem rahatsızlığı ve toparlanma uygun. Hacim artırımı için gelecek hafta +1 çalışma seti ekleyin.',
        'Strong stimulus, zero joint discomfort, and good recovery. Add +1 working set next week to accumulate volume.'
      ),
    };
  }

  // Low effort/soreness -> May need slight volume bump
  if (sorenessRating === 1 && jointAcheRating === 0) {
    return {
      setDelta: 1,
      action: 'ADD_SET',
      reason: pick(
        'Düşük efor ve hızlı toparlanma tespit edildi (MEV altı). Uyarımı artırmak için +1 set ekleyin.',
        'Low fatigue and fast recovery detected (below MEV). Add +1 set to increase stimulus.'
      ),
    };
  }

  // Standard maintain
  return {
    setDelta: 0,
    action: 'MAINTAIN',
    reason: pick(
      'İdeal efor ve toparlanma dengesi. Mevcut set sayısını koruyarak progresif aşırı yüklemeye odaklanın.',
      'Ideal balance of effort and recovery. Maintain your current set count and focus on progressive overload.'
    ),
  };
};
