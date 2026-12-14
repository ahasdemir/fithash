import { AppLanguage } from './types';
import { getLanguage } from './core';
import type { SubMuscle } from '../types/fitness';

const CATEGORY_EN: Record<string, string> = {
  'Tümü': 'All',
  'Göğüs': 'Chest',
  'Sırt': 'Back',
  'Bacak': 'Legs',
  'Omuz': 'Shoulders',
  'Kol': 'Arms',
  'Ön Kol': 'Biceps',
  'Arka Kol': 'Triceps',
  'Karın': 'Core',
  'Kardiyo': 'Cardio',
  'Tüm Vücut': 'Full Body',
};

const EQUIPMENT_EN: Record<string, string> = {
  'Tümü': 'All',
  'Barbell': 'Barbell',
  'Dumbbell': 'Dumbbell',
  'Makine': 'Machine',
  'Kablo': 'Cable',
  'Vücut Ağırlığı': 'Bodyweight',
  'Kardiyo Cihazı': 'Cardio Machine',
  'Diğer': 'Other',
};

const SUB_MUSCLE_LABELS_TR: Record<SubMuscle, string> = {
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

const SUB_MUSCLE_LABELS_EN: Record<SubMuscle, string> = {
  'upper-pec': 'Upper Chest',
  'mid-pec': 'Mid Chest',
  'front-delt': 'Front Delt',
  'side-delt': 'Side Delt',
  'rear-delt': 'Rear Delt',
  'upper-traps': 'Upper Traps',
  'mid-traps': 'Mid Traps',
  'lower-traps': 'Lower Traps',
  lats: 'Lats',
  'rotator-cuff': 'Rotator Cuff',
  abs: 'Abs',
  quads: 'Quads',
  adductors: 'Adductors',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  calves: 'Calves',
  tibialis: 'Tibialis',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  unknown: 'Unknown',
};

const MEAL_TYPE_TR: Record<string, string> = {
  breakfast: 'Kahvaltı',
  lunch: 'Öğle',
  dinner: 'Akşam',
  other: 'Ara Öğün',
};

const MEAL_TYPE_EN: Record<string, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  other: 'Snack',
};

const CARDIO_EXERCISE_NAME_EN: Record<string, string> = {
  'Yürüyüş': 'Walking',
  'Bisiklet': 'Cycling',
  'Eliptik Bisiklet': 'Elliptical',
  'Koşu Bandı': 'Treadmill',
  'Kürek Ergometresi': 'Rowing Machine',
  'İp Atlama': 'Jump Rope',
  'Yüzme': 'Swimming',
};

const ROUTINE_CATEGORY_EN: Record<string, string> = {
  'Güç': 'Strength',
  'Hipertrofi': 'Hypertrophy',
  'Kardiyo': 'Cardio',
  'Karma': 'Hybrid',
  'Özel': 'Custom',
  'Tüm Vücut': 'Full Body',
  'Üst Vücut': 'Upper Body',
  'Alt Vücut': 'Lower Body',
};

const TARGET_MUSCLE_EN: Record<string, string> = {
  'Orta Göğüs': 'Mid Chest',
  'Üst Göğüs': 'Upper Chest',
  'Üst Göğüs İzolasyon': 'Upper Chest Isolation',
  'İç Göğüs': 'Inner Chest',
  'Alt & İç Göğüs': 'Lower & Inner Chest',
  'Göğüs İzolasyon': 'Chest Isolation',
  'Alt Göğüs & Triceps': 'Lower Chest & Triceps',
  'Alt Göğüs': 'Lower Chest',
  'Göğüs & Triceps': 'Chest & Triceps',
  'Üst Göğüs & Latissimus': 'Upper Chest & Lats',
  'Üst Göğüs & Ön Omuz': 'Upper Chest & Front Delt',
  'Orta & Alt Göğüs': 'Mid & Lower Chest',
  'Üst Göğüs (Klaviküler Baş)': 'Upper Chest (Clavicular Head)',
  'Üst Sırt & Kanat': 'Upper Back & Lats',
  'Kanat & Biceps': 'Lats & Biceps',
  'Kanat (Latissimus)': 'Lats (Latissimus)',
  'Orta Sırt & Kalınlık': 'Mid Back & Thickness',
  'Orta Sırt & Kanat': 'Mid Back & Lats',
  'Tüm Sırt': 'Full Back',
  'Orta Sırt': 'Mid Back',
  'Kanat & Sırt': 'Lats & Back',
  'Kanat (Latissimus) & Göğüs Kafesi': 'Lats & Ribcage',
  'Kanat (Latissimus · Unilateral)': 'Lats (Unilateral)',
  'Kanat (Latissimus · Adduksiyon / Unilateral)': 'Lats (Adduction / Unilateral)',
  'Orta Trapez (Skapular Retraksiyon)': 'Mid Traps (Scapular Retraction)',
  'Kanat, Göğüs & Triceps': 'Lats, Chest & Triceps',
  'Arka Zincir & Bel': 'Posterior Chain & Lower Back',
  'Bel & Arka Bacak': 'Lower Back & Hamstrings',
  'Üst Sırt & Arka Omuz': 'Upper Back & Rear Delt',
  'Kanat (Unilateral)': 'Lats (Unilateral)',
  'Bel (Erector Spinae) & Kalça': 'Lower Back & Glutes',
  'İç Bacak, Kalça & Bel': 'Adductors, Glutes & Lower Back',
  'Ön Bacak & Kalça': 'Quads & Glutes',
  'Ön Bacak (Quad Focus)': 'Quads Focus',
  'Tek Bacak & Kalça': 'Unilateral Quads & Glutes',
  'Glute (Kalça)': 'Glutes',
  'Ön Bacak İzolasyon': 'Quad Isolation',
  'Arka Bacak (Hamstrings)': 'Hamstrings',
  'Kalf': 'Calves',
  'Soleus / Alt Kalf': 'Soleus / Lower Calf',
  'Ön Bacak (Quadriceps)': 'Quadriceps',
  'Dış Bacak & Gluteus Medius': 'Outer Thigh & Gluteus Medius',
  'İç Bacak (Adductors)': 'Adductors',
  'Kalça (Gluteus Maximus)': 'Gluteus Maximus',
  'Gastrocnemius (Üst Kalf)': 'Gastrocnemius (Upper Calf)',
  'Gastrocnemius (Kalf)': 'Gastrocnemius (Calves)',
  'Ön Bacak (Quadriceps İzolasyon)': 'Quadriceps Isolation',
  'Ön Bacak & Kalça (Omurga Yüksüz)': 'Quads & Glutes (Zero Spinal Load)',
  'Ön Bacak & Glute': 'Quads & Glutes',
  'Rektus Femoris (Ön Bacak)': 'Rectus Femoris (Quads)',
  'Arka Bacak (Hamstrings) & Glute': 'Hamstrings & Glutes',
  'Arka Bacak (Unilateral Hamstrings)': 'Unilateral Hamstrings',
  'Ön & Yan Omuz': 'Front & Side Delt',
  'Tüm Omuz Başları': 'All Deltoid Heads',
  'Yan Omuz': 'Side Delt',
  'Yan Omuz İzolasyon': 'Side Delt Isolation',
  'Arka Omuz': 'Rear Delt',
  'Ön Omuz': 'Front Delt',
  'Trapezler': 'Traps',
  'Yan Omuz & Trapez': 'Side Delt & Traps',
  'Biceps Hacim': 'Biceps Mass',
  'Brachialis & Ön Kol': 'Brachialis & Forearms',
  'Biceps Uzun Baş': 'Biceps Long Head',
  'Biceps Uzun Baş (Unilateral)': 'Biceps Long Head (Unilateral)',
  'Biceps Kısa Baş': 'Biceps Short Head',
  'Biceps İzolasyon': 'Biceps Isolation',
  'Biceps Tepe Noktası': 'Biceps Peak',
  'Biceps & Bilek Dostu Tutuş': 'Biceps & Wrist-Friendly Grip',
  'Brachioradialis & Ön Kol': 'Brachioradialis & Forearms',
  'Triceps Güç': 'Triceps Strength',
  'Triceps Uzun Baş': 'Triceps Long Head',
  'Triceps (Hibrit Bench / Skullcrusher)': 'Triceps (Bench / Skullcrusher Hybrid)',
  'Triceps & İç Göğüs': 'Triceps & Inner Chest',
  'Triceps İzolasyon': 'Triceps Isolation',
  'Oblikler': 'Obliques',
  'Alt Karın': 'Lower Abs',
  'Tüm Core & Abs': 'Full Core & Abs',
  'Derin Core': 'Deep Core',
  'Üst & Orta Karın': 'Upper & Mid Abs',
  'Karın & Oblikler': 'Abs & Obliques',
  'Yan Karın (Oblikler)': 'Side Abs (Obliques)',
  'Üst Karın': 'Upper Abs',
  'Rektus Abdominis (Tüm Karın)': 'Rectus Abdominis (Full Abs)',
  'Alt Karın & Core': 'Lower Abs & Core',
  'Transverse Abdominis & Oblikler': 'Transverse Abdominis & Obliques',
  'Derin Core & Rektus Abdominis': 'Deep Core & Rectus Abdominis',
  'Tüm Karın & Kalça Fleksörleri': 'Full Abs & Hip Flexors',
  'Dinamik Core & Kardiyo': 'Dynamic Core & Cardio',
  'Transversus Abdominis & Bel Stabilizasyonu': 'Transverse Abdominis & Lumbar Stability',
  'Core & Bel (Erector Spinae)': 'Core & Lower Back',
  'Alt Karın & Kalça Fleksörleri': 'Lower Abs & Hip Flexors',
  'Derin Core & Karın Duvarı': 'Deep Core & Abdominal Wall',
  'Kardiyovasküler': 'Cardiovascular',
  'Kardiyovasküler & Bacak': 'Cardiovascular & Legs',
  'Tüm Vücut Kardiyo': 'Full Body Cardio',
  'Sırt & Bacak Kardiyo': 'Back & Legs Cardio',
  'Kalça & Kardiyo': 'Glutes & Cardio',
  'Tüm Vücut & Yüksek Yoğunluklu Kardiyo': 'Full Body HIIT Cardio',
  'Bacak & Kardiyovasküler': 'Legs & Cardiovascular',
  'Tüm Bacak, Kalça & Kardiyo': 'Full Legs, Glutes & Cardio',
  'Tüm Vücut & Kalf': 'Full Body & Calves',
  'Tüm Vücut & Kardiyo': 'Full Body & Cardio',
};

export const MONTHS_SHORT_TR = [
  'Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz',
  'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara',
] as const;

export const MONTHS_SHORT_EN = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export const MONTHS_FULL_TR = [
  'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
  'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık',
] as const;

export const MONTHS_FULL_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export const WEEKDAYS_SHORT_SUN_FIRST_TR = [
  'Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt',
] as const;

export const WEEKDAYS_SHORT_SUN_FIRST_EN = [
  'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat',
] as const;

export const WEEKDAYS_SHORT_MON_FIRST_TR = [
  'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz',
] as const;

export const WEEKDAYS_SHORT_MON_FIRST_EN = [
  'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun',
] as const;

export const getMonthsShort = (lang?: AppLanguage): readonly string[] =>
  (lang ?? getLanguage()) === 'tr' ? MONTHS_SHORT_TR : MONTHS_SHORT_EN;

export const getMonthsFull = (lang?: AppLanguage): readonly string[] =>
  (lang ?? getLanguage()) === 'tr' ? MONTHS_FULL_TR : MONTHS_FULL_EN;

export const getWeekdaysShortSunFirst = (lang?: AppLanguage): readonly string[] =>
  (lang ?? getLanguage()) === 'tr' ? WEEKDAYS_SHORT_SUN_FIRST_TR : WEEKDAYS_SHORT_SUN_FIRST_EN;

export const getWeekdaysShortMonFirst = (lang?: AppLanguage): readonly string[] =>
  (lang ?? getLanguage()) === 'tr' ? WEEKDAYS_SHORT_MON_FIRST_TR : WEEKDAYS_SHORT_MON_FIRST_EN;

export const translateCategory = (category: string, lang?: AppLanguage): string => {
  const active = lang ?? getLanguage();
  if (active === 'tr') return category;
  return CATEGORY_EN[category] ?? category;
};

export const translateEquipment = (equipment: string, lang?: AppLanguage): string => {
  const active = lang ?? getLanguage();
  if (active === 'tr') return equipment;
  return EQUIPMENT_EN[equipment] ?? equipment;
};

export const translateSubMuscle = (subMuscle: SubMuscle, lang?: AppLanguage): string => {
  const active = lang ?? getLanguage();
  return active === 'tr' ? SUB_MUSCLE_LABELS_TR[subMuscle] : SUB_MUSCLE_LABELS_EN[subMuscle];
};

export const translateMealType = (meal: string, lang?: AppLanguage): string => {
  const active = lang ?? getLanguage();
  const table = active === 'tr' ? MEAL_TYPE_TR : MEAL_TYPE_EN;
  return table[meal] ?? meal;
};

export const translateExerciseName = (name: string, lang?: AppLanguage): string => {
  const active = lang ?? getLanguage();
  if (active === 'tr') return name;
  return CARDIO_EXERCISE_NAME_EN[name] ?? name;
};

export const translateTargetMuscle = (target?: string, lang?: AppLanguage): string => {
  if (!target) return '';
  const active = lang ?? getLanguage();
  if (active === 'tr') return target;
  return TARGET_MUSCLE_EN[target] ?? target;
};

export const translateRoutineCategory = (category?: string, lang?: AppLanguage): string => {
  if (!category) return '';
  const active = lang ?? getLanguage();
  if (active === 'tr') return category;
  return ROUTINE_CATEGORY_EN[category] ?? category;
};
