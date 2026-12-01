/**
 * Expo SecureStore-backed storage for the user's on-device AI API key and model name.
 *
 * SECURITY:
 * - Stores the API key strictly in hardware/keychain-backed `expo-secure-store`.
 * - NEVER writes the key to AsyncStorage.
 * - NEVER logs the key or includes it in error messages.
 * - UI code should only call `hasAiKey()` — never `getAiKey()`.
 */

import * as SecureStore from 'expo-secure-store';

export const DEFAULT_AI_MODEL = 'gemini-3-flash-preview';

export const AI_SECURE_STORE_KEYS = {
  apiKey: 'fithash.ai.gemini_api_key',
  model: 'fithash.ai.gemini_model',
} as const;

export interface AiSecureStoreBackend {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const defaultBackend: AiSecureStoreBackend = {
  getItemAsync: key => SecureStore.getItemAsync(key),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItemAsync: key => SecureStore.deleteItemAsync(key),
};

/**
 * Reads the stored AI API key from SecureStore.
 * Intended strictly for the AI request layer (`geminiText.ts`), never UI code.
 */
export async function getAiKey(
  backend: AiSecureStoreBackend = defaultBackend
): Promise<string | null> {
  try {
    const raw = await backend.getItemAsync(AI_SECURE_STORE_KEYS.apiKey);
    const trimmed = (raw ?? '').trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Stores a non-empty AI API key in SecureStore.
 * Throws without echoing the input if empty or whitespace-only.
 */
export async function setAiKey(
  value: string,
  backend: AiSecureStoreBackend = defaultBackend
): Promise<void> {
  const trimmed = (value ?? '').trim();
  if (!trimmed) {
    throw new Error('AI API anahtarı boş olamaz.');
  }
  await backend.setItemAsync(AI_SECURE_STORE_KEYS.apiKey, trimmed);
}

/**
 * Removes the stored AI API key from SecureStore.
 */
export async function clearAiKey(
  backend: AiSecureStoreBackend = defaultBackend
): Promise<void> {
  await backend.deleteItemAsync(AI_SECURE_STORE_KEYS.apiKey);
}

/**
 * Safe boolean check for UI and submit-path branching without exposing the secret.
 */
export async function hasAiKey(
  backend: AiSecureStoreBackend = defaultBackend
): Promise<boolean> {
  const key = await getAiKey(backend);
  return key !== null;
}

/**
 * Eski sürümlerde varsayılan olarak yazılmış modeller. 2.5-flash yeni
 * kullanıcılara kapandı, 3.5-flash ise 20-200 s arasında değişen yanıtlarla
 * uygulamanın zaman aşımına takılıyor; ikisi de sessizce yeni varsayılana
 * taşınır. Kullanıcının elle girdiği diğer modeller korunur.
 */
const LEGACY_DEFAULT_MODELS = new Set(['gemini-2.5-flash', 'gemini-3.5-flash']);

/**
 * Returns the stored Gemini model name, defaulting to `"gemini-3-flash-preview"`.
 */
export async function getAiModel(
  backend: AiSecureStoreBackend = defaultBackend
): Promise<string> {
  try {
    const raw = await backend.getItemAsync(AI_SECURE_STORE_KEYS.model);
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return DEFAULT_AI_MODEL;
    return LEGACY_DEFAULT_MODELS.has(trimmed) ? DEFAULT_AI_MODEL : trimmed;
  } catch {
    return DEFAULT_AI_MODEL;
  }
}

/**
 * Persists a custom Gemini model name, or clears to default when empty.
 */
export async function setAiModel(
  value: string,
  backend: AiSecureStoreBackend = defaultBackend
): Promise<void> {
  const trimmed = (value ?? '').trim();
  if (!trimmed) {
    await backend.deleteItemAsync(AI_SECURE_STORE_KEYS.model);
    return;
  }
  await backend.setItemAsync(AI_SECURE_STORE_KEYS.model, trimmed);
}
