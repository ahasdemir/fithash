import { AppSettings } from '../services/settings';

/** Neutral defaults used only when the user has not configured a real goal. */
export const DEFAULT_KCAL_TARGET = 2200;
export const FALLBACK_PROTEIN_TARGET_G = 120;
export const PROTEIN_G_PER_KG = 1.6;

const isPositive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

export function resolveKcalTarget(settings?: Pick<AppSettings, 'dailyKcalTarget'> | null): number {
  const v = settings?.dailyKcalTarget;
  return isPositive(v) ? Math.round(v) : DEFAULT_KCAL_TARGET;
}

/**
 * Protein goal: explicit grams win, otherwise bodyweight × 1.6 g/kg (a common
 * hypertrophy floor), otherwise a neutral fallback. Never invents bodyweight.
 */
export function resolveProteinTargetG(
  settings?: Pick<AppSettings, 'dailyProteinTargetG' | 'bodyWeightKg'> | null
): number {
  const explicit = settings?.dailyProteinTargetG;
  if (isPositive(explicit)) return Math.round(explicit);
  const bodyWeight = settings?.bodyWeightKg;
  if (isPositive(bodyWeight)) return Math.round(bodyWeight * PROTEIN_G_PER_KG);
  return FALLBACK_PROTEIN_TARGET_G;
}
