/**
 * Expo SecureStore-backed credential store for on-device FatSecret OAuth 1.0a.
 *
 * SECURITY:
 * - Stores `consumerKey`, `consumerSecret`, `oauthToken`, and `oauthTokenSecret`
 *   strictly in hardware/keychain-backed `expo-secure-store`.
 * - NEVER writes any credential to AsyncStorage.
 * - NEVER logs credential values or includes them in thrown error messages.
 */

import * as SecureStore from 'expo-secure-store';

export const FATSECRET_CREDENTIAL_KEYS = {
  consumerKey: 'fithash.fatsecret.consumer_key',
  consumerSecret: 'fithash.fatsecret.consumer_secret',
  oauthToken: 'fithash.fatsecret.oauth_token',
  oauthTokenSecret: 'fithash.fatsecret.oauth_token_secret',
} as const;

export interface FatSecretCredentials {
  consumerKey: string;
  consumerSecret: string;
  oauthToken: string;
  oauthTokenSecret: string;
}

export interface SecureStoreBackend {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const defaultBackend: SecureStoreBackend = {
  getItemAsync: key => SecureStore.getItemAsync(key),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItemAsync: key => SecureStore.deleteItemAsync(key),
};

type CredentialsListener = () => void;
const credentialsListeners = new Set<CredentialsListener>();

function notifyCredentialsListeners(): void {
  credentialsListeners.forEach(listener => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  });
}

export function subscribeFatSecretCredentials(
  listener: CredentialsListener
): () => void {
  credentialsListeners.add(listener);
  return () => {
    credentialsListeners.delete(listener);
  };
}

/**
 * Loads the complete 4-field FatSecret OAuth 1.0a credential bundle from SecureStore.
 * Returns `null` if any field is missing, empty, or unreadable.
 */
export async function loadFatSecretCredentials(
  backend: SecureStoreBackend = defaultBackend
): Promise<FatSecretCredentials | null> {
  try {
    const [consumerKey, consumerSecret, oauthToken, oauthTokenSecret] =
      await Promise.all([
        backend.getItemAsync(FATSECRET_CREDENTIAL_KEYS.consumerKey),
        backend.getItemAsync(FATSECRET_CREDENTIAL_KEYS.consumerSecret),
        backend.getItemAsync(FATSECRET_CREDENTIAL_KEYS.oauthToken),
        backend.getItemAsync(FATSECRET_CREDENTIAL_KEYS.oauthTokenSecret),
      ]);

    const ck = (consumerKey ?? '').trim();
    const cs = (consumerSecret ?? '').trim();
    const ot = (oauthToken ?? '').trim();
    const ots = (oauthTokenSecret ?? '').trim();

    if (!ck || !cs || !ot || !ots) {
      return null;
    }

    return {
      consumerKey: ck,
      consumerSecret: cs,
      oauthToken: ot,
      oauthTokenSecret: ots,
    };
  } catch {
    return null;
  }
}

/**
 * Validates and persists all four FatSecret OAuth 1.0a fields in SecureStore.
 * Never logs or echoes credential values in errors.
 */
export async function saveFatSecretCredentials(
  credentials: FatSecretCredentials,
  backend: SecureStoreBackend = defaultBackend
): Promise<void> {
  const consumerKey = (credentials.consumerKey ?? '').trim();
  const consumerSecret = (credentials.consumerSecret ?? '').trim();
  const oauthToken = (credentials.oauthToken ?? '').trim();
  const oauthTokenSecret = (credentials.oauthTokenSecret ?? '').trim();

  if (!consumerKey || !consumerSecret || !oauthToken || !oauthTokenSecret) {
    throw new Error('FatSecret kimlik bilgileri eksik; kayıt yapılamadı.');
  }

  await Promise.all([
    backend.setItemAsync(FATSECRET_CREDENTIAL_KEYS.consumerKey, consumerKey),
    backend.setItemAsync(FATSECRET_CREDENTIAL_KEYS.consumerSecret, consumerSecret),
    backend.setItemAsync(FATSECRET_CREDENTIAL_KEYS.oauthToken, oauthToken),
    backend.setItemAsync(
      FATSECRET_CREDENTIAL_KEYS.oauthTokenSecret,
      oauthTokenSecret
    ),
  ]);

  notifyCredentialsListeners();
}

/**
 * Wipes all four FatSecret OAuth 1.0a keys from SecureStore.
 */
export async function clearFatSecretCredentials(
  backend: SecureStoreBackend = defaultBackend
): Promise<void> {
  await Promise.all([
    backend.deleteItemAsync(FATSECRET_CREDENTIAL_KEYS.consumerKey),
    backend.deleteItemAsync(FATSECRET_CREDENTIAL_KEYS.consumerSecret),
    backend.deleteItemAsync(FATSECRET_CREDENTIAL_KEYS.oauthToken),
    backend.deleteItemAsync(FATSECRET_CREDENTIAL_KEYS.oauthTokenSecret),
  ]);

  notifyCredentialsListeners();
}

/**
 * Returns true if a complete set of FatSecret credentials is stored in SecureStore.
 */
export async function hasFatSecretCredentials(
  backend: SecureStoreBackend = defaultBackend
): Promise<boolean> {
  const creds = await loadFatSecretCredentials(backend);
  return creds !== null;
}

export const fatSecretCredentials = {
  load: loadFatSecretCredentials,
  save: saveFatSecretCredentials,
  clear: clearFatSecretCredentials,
  has: hasFatSecretCredentials,
  subscribe: subscribeFatSecretCredentials,
};
