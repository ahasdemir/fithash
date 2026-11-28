import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  NUTRITION_CONNECTION_STORAGE_KEY,
  NUTRITION_HEALTH_TIMEOUT_MS,
  buildProxyHeaders,
  clearNutritionConnection,
  loadNutritionConnection,
  resolveNutritionConnection,
  saveNutritionConnection,
  subscribeNutritionConnection,
  testNutritionConnection,
  validateNutritionConnectionInput,
} from '../src/services/settings/nutritionConnection';

const ENV_URL_KEY = 'EXPO_PUBLIC_FATSECRET_PROXY_URL';
const ENV_API_KEY = 'EXPO_PUBLIC_FATSECRET_PROXY_API_KEY';

describe('nutritionConnection settings service', () => {
  const originalEnvUrl = process.env[ENV_URL_KEY];
  const originalEnvKey = process.env[ENV_API_KEY];

  beforeEach(async () => {
    await AsyncStorage.clear();
    delete process.env[ENV_URL_KEY];
    delete process.env[ENV_API_KEY];
  });

  afterEach(async () => {
    await AsyncStorage.clear();
    if (originalEnvUrl === undefined) {
      delete process.env[ENV_URL_KEY];
    } else {
      process.env[ENV_URL_KEY] = originalEnvUrl;
    }
    if (originalEnvKey === undefined) {
      delete process.env[ENV_API_KEY];
    } else {
      process.env[ENV_API_KEY] = originalEnvKey;
    }
  });

  describe('persistence round-trip', () => {
    it('returns null when nothing is persisted', async () => {
      expect(await loadNutritionConnection()).toBeNull();
    });

    it('persists, reloads, and clears connection under the versioned AsyncStorage key', async () => {
      const saved = await saveNutritionConnection({
        proxyUrl: 'http://192.168.0.3:8790/',
        apiKey: '  top-secret-key  ',
      });

      expect(saved.proxyUrl).toBe('http://192.168.0.3:8790');
      expect(saved.apiKey).toBe('top-secret-key');
      expect(typeof saved.updatedAt).toBe('number');
      expect(saved.updatedAt).toBeGreaterThan(0);

      const raw = await AsyncStorage.getItem(NUTRITION_CONNECTION_STORAGE_KEY);
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw!)).toEqual(saved);

      const loaded = await loadNutritionConnection();
      expect(loaded).toEqual(saved);

      await clearNutritionConnection();
      expect(await loadNutritionConnection()).toBeNull();
      expect(await AsyncStorage.getItem(NUTRITION_CONNECTION_STORAGE_KEY)).toBeNull();
    });

    it('round-trips an unauthenticated connection with empty apiKey', async () => {
      const saved = await saveNutritionConnection({
        proxyUrl: 'http://127.0.0.1:8790',
        apiKey: '',
      });
      expect(saved.apiKey).toBe('');
      expect(await loadNutritionConnection()).toEqual(saved);
    });

    it('returns null gracefully when persisted data is corrupted or invalid', async () => {
      await AsyncStorage.setItem(NUTRITION_CONNECTION_STORAGE_KEY, '{not-valid-json');
      expect(await loadNutritionConnection()).toBeNull();

      await AsyncStorage.setItem(
        NUTRITION_CONNECTION_STORAGE_KEY,
        JSON.stringify({ proxyUrl: 'ftp://invalid.local', apiKey: '', updatedAt: 1 })
      );
      expect(await loadNutritionConnection()).toBeNull();
    });

    it('notifies subscribers on save and clear until unsubscribed', async () => {
      const listener = vi.fn();
      const unsubscribe = subscribeNutritionConnection(listener);

      await saveNutritionConnection({ proxyUrl: 'http://192.168.0.3:8790', apiKey: '' });
      expect(listener).toHaveBeenCalledTimes(1);

      await clearNutritionConnection();
      expect(listener).toHaveBeenCalledTimes(2);

      unsubscribe();
      await saveNutritionConnection({ proxyUrl: 'http://192.168.0.3:8790', apiKey: '' });
      expect(listener).toHaveBeenCalledTimes(2);
    });
  });

  describe('resolver precedence (runtime > env > null)', () => {
    it('returns null when neither runtime settings nor EXPO_PUBLIC_* env vars are set', async () => {
      expect(await resolveNutritionConnection()).toBeNull();
    });

    it('falls back to EXPO_PUBLIC_* env vars when no runtime override is stored', async () => {
      process.env[ENV_URL_KEY] = 'https://dev-proxy.example.com///';
      process.env[ENV_API_KEY] = ' dev-env-key ';

      const resolved = await resolveNutritionConnection();
      expect(resolved).toEqual({
        proxyUrl: 'https://dev-proxy.example.com',
        apiKey: 'dev-env-key',
        updatedAt: 0,
        source: 'env',
      });
    });

    it('prefers runtime settings over EXPO_PUBLIC_* env vars, including empty runtime apiKey', async () => {
      process.env[ENV_URL_KEY] = 'https://dev-proxy.example.com';
      process.env[ENV_API_KEY] = 'dev-env-key';

      const saved = await saveNutritionConnection({
        proxyUrl: 'http://192.168.0.3:8790/',
        apiKey: '',
      });

      const resolved = await resolveNutritionConnection();
      expect(resolved).toEqual({
        proxyUrl: 'http://192.168.0.3:8790',
        apiKey: '',
        updatedAt: saved.updatedAt,
        source: 'runtime',
      });
    });

    it('falls back to EXPO_PUBLIC_* env vars again after clearing runtime override', async () => {
      process.env[ENV_URL_KEY] = 'https://dev-proxy.example.com/';
      process.env[ENV_API_KEY] = 'env-key';

      await saveNutritionConnection({
        proxyUrl: 'http://192.168.0.3:8790',
        apiKey: 'runtime-key',
      });
      expect((await resolveNutritionConnection())?.source).toBe('runtime');

      await clearNutritionConnection();
      expect(await resolveNutritionConnection()).toEqual({
        proxyUrl: 'https://dev-proxy.example.com',
        apiKey: 'env-key',
        updatedAt: 0,
        source: 'env',
      });
    });

    it('returns null when EXPO_PUBLIC_FATSECRET_PROXY_URL is invalid and no runtime override exists', async () => {
      process.env[ENV_URL_KEY] = 'ftp://not-http.example.com';
      expect(await resolveNutritionConnection()).toBeNull();
    });
  });

  describe('URL normalisation', () => {
    it('normalizes scheme/host casing, whitespace, and trailing slashes across http/https/paths/IPv6', () => {
      expect(
        validateNutritionConnectionInput({
          proxyUrl: '  http://192.168.0.3:8790///  ',
          apiKey: '  abc123  ',
        })
      ).toEqual({
        ok: true,
        value: {
          proxyUrl: 'http://192.168.0.3:8790',
          apiKey: 'abc123',
        },
      });

      expect(
        validateNutritionConnectionInput({
          proxyUrl: 'HTTPS://Proxy.Example.COM/nutrition/v1///',
        })
      ).toEqual({
        ok: true,
        value: {
          proxyUrl: 'https://proxy.example.com/nutrition/v1',
          apiKey: '',
        },
      });

      expect(
        validateNutritionConnectionInput({
          proxyUrl: 'http://[::1]:8790/',
          apiKey: '   ',
        })
      ).toEqual({
        ok: true,
        value: {
          proxyUrl: 'http://[::1]:8790',
          apiKey: '',
        },
      });
    });
  });

  describe('invalid input rejection', () => {
    const invalidUrls = [
      '',
      '   ',
      'not-a-url',
      '192.168.0.3:8790',
      'ftp://192.168.0.3:8790',
      'ws://192.168.0.3:8790',
      'file:///etc/hosts',
      'javascript:alert(1)',
      'http://',
      'https://',
      'http://192.168.0.3:8790/with space',
      'http://192.168.0.3:8790?query=1',
      'https://proxy.example.com/#section',
    ];

    it.each(invalidUrls)('rejects invalid URL %j', badUrl => {
      const result = validateNutritionConnectionInput({ proxyUrl: badUrl, apiKey: '' });
      expect(result.ok).toBe(false);
    });

    it('rejects CR/LF header injection characters in apiKey', () => {
      const result = validateNutritionConnectionInput({
        proxyUrl: 'https://proxy.example.com',
        apiKey: 'good\r\nX-Injected: 1',
      });
      expect(result.ok).toBe(false);
    });

    it('refuses to persist invalid input via saveNutritionConnection', async () => {
      await expect(
        saveNutritionConnection({ proxyUrl: 'ftp://192.168.0.3:8790', apiKey: '' })
      ).rejects.toThrow();
      expect(await AsyncStorage.getItem(NUTRITION_CONNECTION_STORAGE_KEY)).toBeNull();
    });
  });

  describe('buildProxyHeaders', () => {
    it('omits Authorization when apiKey is empty or whitespace and attaches Bearer only when set', () => {
      const withoutKey = buildProxyHeaders();
      expect(withoutKey).toEqual({ Accept: 'application/json' });
      expect('Authorization' in withoutKey).toBe(false);

      const blankKey = buildProxyHeaders({ apiKey: '   ' });
      expect('Authorization' in blankKey).toBe(false);

      const withKeyAndBody = buildProxyHeaders({
        apiKey: '  secret-xyz  ',
        hasBody: true,
        extraHeaders: { 'Idempotency-Key': 'idem-1' },
      });
      expect(withKeyAndBody).toEqual({
        Accept: 'application/json',
        Authorization: 'Bearer secret-xyz',
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-1',
      });
    });
  });

  describe('testNutritionConnection (/health probe)', () => {
    it('never throws on malformed input and does not invoke fetch', async () => {
      const mockFetch = vi.fn<typeof fetch>();
      const res = await testNutritionConnection(
        { proxyUrl: 'not a valid url', apiKey: '' },
        { fetchFn: mockFetch }
      );
      expect(res.ok).toBe(false);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('calls GET /health with normalized URL and reports latency in ms on success', async () => {
      let tick = 1000;
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
        tick += 128;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const res = await testNutritionConnection(
        { proxyUrl: 'http://192.168.0.3:8790///', apiKey: 'my-key' },
        { fetchFn: mockFetch, now: () => tick }
      );

      expect(res).toEqual({ ok: true, latencyMs: 128 });
      expect(mockFetch).toHaveBeenCalledWith(
        'http://192.168.0.3:8790/health',
        expect.objectContaining({
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: 'Bearer my-key',
          },
        })
      );
    });

    it('reports HTTP and network failures cleanly', async () => {
      const httpFail = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
      const r1 = await testNutritionConnection(
        { proxyUrl: 'http://192.168.0.3:8790', apiKey: '' },
        { fetchFn: httpFail }
      );
      expect(r1).toEqual({ ok: false, reason: 'Yetkilendirme hatası (HTTP 401)' });

      const netFail = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new TypeError('Network request failed'));
      const r2 = await testNutritionConnection(
        { proxyUrl: 'http://192.168.0.3:8790', apiKey: '' },
        { fetchFn: netFail }
      );
      expect(r2).toEqual({ ok: false, reason: 'Sunucuya ulaşılamadı' });
    });

    it('aborts and reports timeout when health check exceeds timeout', async () => {
      expect(NUTRITION_HEALTH_TIMEOUT_MS).toBe(6_000);
      const hangingFetch = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });

      const res = await testNutritionConnection(
        { proxyUrl: 'http://192.168.0.3:8790', apiKey: '' },
        { fetchFn: hangingFetch, timeoutMs: 30 }
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toContain('Zaman aşımı');
      }
    });
  });
});
