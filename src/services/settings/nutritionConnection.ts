/**
 * Runtime-configurable FatSecret nutrition proxy connection settings (advanced opt-in).
 *
 * By default FitHash connects directly to FatSecret on-device using OAuth 1.0a
 * credentials stored in `expo-secure-store` (`src/services/fatsecret/credentials.ts`).
 * The proxy path is retained behind the "Gelişmiş - proxy kullan" toggle (default off).
 *
 * SECURITY:
 * - Proxy URL / optional proxy bearer key are stored locally in AsyncStorage under
 *   a versioned key separate from AppSettings so JSON workout backups do not export them.
 * - FatSecret consumer keys / secrets / OAuth tokens NEVER go into AsyncStorage.
 * - Never logged to console.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getEnvFatSecretProxyApiKey,
  getEnvFatSecretProxyUrl,
} from '../../constants/fatsecret';
import { pick } from '../../i18n/core';

export const NUTRITION_CONNECTION_STORAGE_KEY = '@fithash/nutrition_connection_v1';
export const NUTRITION_USE_PROXY_STORAGE_KEY = '@fithash/nutrition_use_proxy_v1';
export const NUTRITION_HEALTH_TIMEOUT_MS = 6_000;

export interface NutritionConnection {
  proxyUrl: string;
  apiKey: string;
  updatedAt: number;
}

export type NutritionConnectionSource = 'runtime' | 'env';

export interface ResolvedNutritionConnection extends NutritionConnection {
  source: NutritionConnectionSource;
}

export interface NutritionConnectionInput {
  proxyUrl: string;
  apiKey?: string;
}

export interface NutritionConnectionEnvFallback {
  proxyUrl?: string;
  apiKey?: string;
}

export type NutritionConnectionValidationResult =
  | { ok: true; value: { proxyUrl: string; apiKey: string } }
  | { ok: false; error: string };

export interface BuildProxyHeadersOptions {
  apiKey?: string;
  hasBody?: boolean;
  extraHeaders?: Record<string, string>;
}

export type NutritionHealthCheckResult =
  | { ok: true; latencyMs: number }
  | { ok: false; reason: string };

export interface TestNutritionConnectionOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

type ConnectionListener = () => void;
const connectionListeners = new Set<ConnectionListener>();

function notifyConnectionListeners(): void {
  connectionListeners.forEach(listener => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  });
}

export function subscribeNutritionConnection(listener: ConnectionListener): () => void {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

/**
 * Loads the persisted "Gelişmiş - proxy kullan" opt-in flag.
 * Defaults to `false` so normal users always use the direct on-device OAuth1 path.
 */
export async function loadUseProxyMode(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(NUTRITION_USE_PROXY_STORAGE_KEY);
    return raw === 'true';
  } catch {
    return false;
  }
}

/**
 * Persists the "Gelişmiş - proxy kullan" opt-in flag and notifies subscribers.
 */
export async function saveUseProxyMode(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(
    NUTRITION_USE_PROXY_STORAGE_KEY,
    enabled ? 'true' : 'false'
  );
  notifyConnectionListeners();
}

/**
 * Validates and normalizes a nutrition proxy connection input.
 */
export function validateNutritionConnectionInput(
  input: NutritionConnectionInput
): NutritionConnectionValidationResult {
  if (!input || typeof input.proxyUrl !== 'string') {
    return {
      ok: false,
      error: pick('Geçerli bir proxy adresi girin.', 'Enter a valid proxy URL.'),
    };
  }

  const trimmedUrl = input.proxyUrl.trim();
  if (!trimmedUrl) {
    return {
      ok: false,
      error: pick('Proxy adresi boş olamaz.', 'Proxy URL cannot be empty.'),
    };
  }

  if (/\s/.test(trimmedUrl)) {
    return {
      ok: false,
      error: pick('Proxy adresi boşluk içeremez.', 'Proxy URL cannot contain spaces.'),
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    return {
      ok: false,
      error: pick(
        'Geçerli bir URL girin (ör. http://192.168.0.3:8790).',
        'Enter a valid URL (e.g. http://192.168.0.3:8790).'
      ),
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: pick(
        'Yalnızca http:// veya https:// adresleri desteklenir.',
        'Only http:// or https:// URLs are supported.'
      ),
    };
  }

  if (!parsed.hostname) {
    return {
      ok: false,
      error: pick('Geçerli bir sunucu adresi girin.', 'Enter a valid server hostname.'),
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      error: pick(
        'Proxy adresi sorgu (?) veya parça (#) içeremez.',
        'Proxy URL cannot contain a query (?) or fragment (#).'
      ),
    };
  }

  if (input.apiKey !== undefined && typeof input.apiKey !== 'string') {
    return {
      ok: false,
      error: pick('API anahtarı metin olmalıdır.', 'API key must be a string.'),
    };
  }

  const trimmedApiKey = (input.apiKey ?? '').trim();
  if (/[\r\n]/.test(trimmedApiKey)) {
    return {
      ok: false,
      error: pick(
        'API anahtarı satır sonu karakteri içeremez.',
        'API key cannot contain newline characters.'
      ),
    };
  }

  const normalizedUrl = parsed.toString().replace(/\/+$/, '');

  return {
    ok: true,
    value: {
      proxyUrl: normalizedUrl,
      apiKey: trimmedApiKey,
    },
  };
}

/**
 * Single place that builds HTTP headers for requests to the FitHash nutrition proxy.
 * Attaches `Authorization: Bearer <apiKey>` only when a non-empty key is set.
 */
export function buildProxyHeaders(
  options: BuildProxyHeadersOptions = {}
): Record<string, string> {
  const trimmedKey = (options.apiKey ?? '').trim();
  return {
    Accept: 'application/json',
    ...(trimmedKey ? { Authorization: `Bearer ${trimmedKey}` } : {}),
    ...(options.hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(options.extraHeaders ?? {}),
  };
}

/**
 * Loads the persisted runtime nutrition connection override from AsyncStorage.
 * Returns `null` when unset, corrupted, or invalid.
 */
export async function loadNutritionConnection(): Promise<NutritionConnection | null> {
  try {
    const raw = await AsyncStorage.getItem(NUTRITION_CONNECTION_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<NutritionConnection> | null;
    if (!parsed || typeof parsed !== 'object') return null;

    const validated = validateNutritionConnectionInput({
      proxyUrl: typeof parsed.proxyUrl === 'string' ? parsed.proxyUrl : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    });
    if (!validated.ok) return null;

    const updatedAt =
      typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : 0;

    return {
      proxyUrl: validated.value.proxyUrl,
      apiKey: validated.value.apiKey,
      updatedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Validates, normalizes, and persists the runtime nutrition connection override.
 */
export async function saveNutritionConnection(
  input: NutritionConnectionInput
): Promise<NutritionConnection> {
  const validated = validateNutritionConnectionInput(input);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const record: NutritionConnection = {
    proxyUrl: validated.value.proxyUrl,
    apiKey: validated.value.apiKey,
    updatedAt: Date.now(),
  };

  await AsyncStorage.setItem(NUTRITION_CONNECTION_STORAGE_KEY, JSON.stringify(record));
  notifyConnectionListeners();
  return record;
}

/**
 * Removes the runtime override so resolution falls back to `EXPO_PUBLIC_*` or `null`.
 */
export async function clearNutritionConnection(): Promise<void> {
  await AsyncStorage.removeItem(NUTRITION_CONNECTION_STORAGE_KEY);
  notifyConnectionListeners();
}

/**
 * Returns the build/env fallback connection from `EXPO_PUBLIC_FATSECRET_PROXY_*`,
 * or `null` when unset or invalid.
 */
export function getEnvNutritionConnection(
  envOverride?: NutritionConnectionEnvFallback
): ResolvedNutritionConnection | null {
  const rawUrl =
    envOverride !== undefined ? envOverride.proxyUrl : getEnvFatSecretProxyUrl();
  if (!rawUrl || !rawUrl.trim()) {
    return null;
  }

  const rawKey =
    envOverride !== undefined ? envOverride.apiKey : getEnvFatSecretProxyApiKey();

  const validated = validateNutritionConnectionInput({
    proxyUrl: rawUrl,
    apiKey: rawKey ?? '',
  });
  if (!validated.ok) {
    return null;
  }

  return {
    proxyUrl: validated.value.proxyUrl,
    apiKey: validated.value.apiKey,
    updatedAt: 0,
    source: 'env',
  };
}

/**
 * Resolves the effective nutrition proxy connection with strict precedence:
 *   1. Persisted runtime settings (`source: 'runtime'`)
 *   2. Build/env `EXPO_PUBLIC_FATSECRET_PROXY_*` fallback (`source: 'env'`)
 *   3. `null` when neither is configured
 */
export async function resolveNutritionConnection(
  envOverride?: NutritionConnectionEnvFallback
): Promise<ResolvedNutritionConnection | null> {
  const runtime = await loadNutritionConnection();
  if (runtime) {
    return {
      ...runtime,
      source: 'runtime',
    };
  }
  return getEnvNutritionConnection(envOverride);
}

/**
 * Probes `GET <proxyUrl>/health` with a 6-second timeout.
 * Never throws, even on malformed URLs or network failures.
 */
export async function testNutritionConnection(
  input: NutritionConnectionInput,
  options: TestNutritionConnectionOptions = {}
): Promise<NutritionHealthCheckResult> {
  const validated = validateNutritionConnectionInput(input);
  if (!validated.ok) {
    return { ok: false, reason: validated.error };
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      reason: pick('Ağ istemcisi kullanılamıyor', 'Network client is unavailable'),
    };
  }

  const timeoutMs = options.timeoutMs ?? NUTRITION_HEALTH_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  let timedOut = false;

  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  const startedAt = now();
  try {
    const response = await fetchFn(`${validated.value.proxyUrl}/health`, {
      method: 'GET',
      headers: buildProxyHeaders({ apiKey: validated.value.apiKey }),
      signal: controller?.signal,
    });

    const latencyMs = Math.max(0, Math.round(now() - startedAt));

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          reason: pick(
            `Yetkilendirme hatası (HTTP ${response.status})`,
            `Authorization error (HTTP ${response.status})`
          ),
        };
      }
      return { ok: false, reason: `HTTP ${response.status}` };
    }

    try {
      const text = await response.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as { ok?: unknown };
        if (parsed && typeof parsed === 'object' && parsed.ok === false) {
          return {
            ok: false,
            reason: pick('Sunucu hazır değil', 'Server is not ready'),
          };
        }
      }
    } catch {
      // Non-JSON 2xx health response is still considered reachable.
    }

    return { ok: true, latencyMs };
  } catch (err: unknown) {
    const isAbort =
      timedOut ||
      (err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message)));
    if (isAbort) {
      const seconds = Math.round(timeoutMs / 1000);
      return {
        ok: false,
        reason: pick(`Zaman aşımı (${seconds} sn)`, `Timed out (${seconds}s)`),
      };
    }

    if (err instanceof Error) {
      const msg = err.message.trim();
      if (!msg || /^(network request failed|failed to fetch|fetch failed)$/i.test(msg)) {
        return {
          ok: false,
          reason: pick('Sunucuya ulaşılamadı', 'Could not reach server'),
        };
      }
      return { ok: false, reason: msg.slice(0, 120) };
    }

    return {
      ok: false,
      reason: pick('Sunucuya ulaşılamadı', 'Could not reach server'),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const nutritionConnection = {
  load: loadNutritionConnection,
  save: saveNutritionConnection,
  clear: clearNutritionConnection,
  resolve: resolveNutritionConnection,
  validate: validateNutritionConnectionInput,
  test: testNutritionConnection,
  subscribe: subscribeNutritionConnection,
  loadUseProxy: loadUseProxyMode,
  saveUseProxy: saveUseProxyMode,
};
