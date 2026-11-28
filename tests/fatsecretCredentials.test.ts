import { describe, it, expect, beforeEach, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  FATSECRET_CREDENTIAL_KEYS,
  clearFatSecretCredentials,
  hasFatSecretCredentials,
  loadFatSecretCredentials,
  saveFatSecretCredentials,
  subscribeFatSecretCredentials,
} from '../src/services/fatsecret/credentials';
import {
  __clearSecureStoreMock,
  __getSecureStoreMockSnapshot,
} from './setup/secureStoreMock';

describe('FatSecret expo-secure-store credentials store', () => {
  beforeEach(async () => {
    __clearSecureStoreMock();
    await AsyncStorage.clear();
  });

  it('uses only expo-secure-store valid keys ([\\w.-]+)', () => {
    for (const key of Object.values(FATSECRET_CREDENTIAL_KEYS)) {
      expect(key).toMatch(/^[\w.-]+$/);
    }
  });

  it('returns null and has=false when store is empty', async () => {
    expect(await loadFatSecretCredentials()).toBeNull();
    expect(await hasFatSecretCredentials()).toBe(false);
  });

  it('persists, reloads, and wipes all 4 fields in SecureStore without ever touching AsyncStorage', async () => {
    const asyncSetSpy = vi.spyOn(AsyncStorage, 'setItem');

    await saveFatSecretCredentials({
      consumerKey: '  ck_123  ',
      consumerSecret: '  cs_456  ',
      oauthToken: '  ot_789  ',
      oauthTokenSecret: '  ots_012  ',
    });

    // Must never write credentials to AsyncStorage
    expect(asyncSetSpy).not.toHaveBeenCalled();

    const snapshot = __getSecureStoreMockSnapshot();
    expect(snapshot.get(FATSECRET_CREDENTIAL_KEYS.consumerKey)).toBe('ck_123');
    expect(snapshot.get(FATSECRET_CREDENTIAL_KEYS.consumerSecret)).toBe('cs_456');
    expect(snapshot.get(FATSECRET_CREDENTIAL_KEYS.oauthToken)).toBe('ot_789');
    expect(snapshot.get(FATSECRET_CREDENTIAL_KEYS.oauthTokenSecret)).toBe('ots_012');

    expect(await hasFatSecretCredentials()).toBe(true);
    expect(await loadFatSecretCredentials()).toEqual({
      consumerKey: 'ck_123',
      consumerSecret: 'cs_456',
      oauthToken: 'ot_789',
      oauthTokenSecret: 'ots_012',
    });

    await clearFatSecretCredentials();
    expect(await hasFatSecretCredentials()).toBe(false);
    expect(await loadFatSecretCredentials()).toBeNull();
    expect(__getSecureStoreMockSnapshot().size).toBe(0);

    asyncSetSpy.mockRestore();
  });

  it('returns null when only partial credentials exist in SecureStore', async () => {
    const partialBackend = {
      getItemAsync: async (key: string) =>
        key === FATSECRET_CREDENTIAL_KEYS.oauthTokenSecret ? null : 'present',
      setItemAsync: async () => {},
      deleteItemAsync: async () => {},
    };

    expect(await loadFatSecretCredentials(partialBackend)).toBeNull();
    expect(await hasFatSecretCredentials(partialBackend)).toBe(false);
  });

  it('rejects incomplete credential saves without echoing secret values in error messages', async () => {
    let caught: unknown;
    try {
      await saveFatSecretCredentials({
        consumerKey: 'super_secret_ck',
        consumerSecret: 'super_secret_cs',
        oauthToken: '',
        oauthTokenSecret: 'super_secret_ots',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain('super_secret_ck');
    expect((caught as Error).message).not.toContain('super_secret_cs');
    expect((caught as Error).message).not.toContain('super_secret_ots');
    expect(await loadFatSecretCredentials()).toBeNull();
  });

  it('notifies subscribers on save and clear until unsubscribed', async () => {
    const listener = vi.fn();
    const unsub = subscribeFatSecretCredentials(listener);

    await saveFatSecretCredentials({
      consumerKey: 'ck',
      consumerSecret: 'cs',
      oauthToken: 'ot',
      oauthTokenSecret: 'ots',
    });
    expect(listener).toHaveBeenCalledTimes(1);

    await clearFatSecretCredentials();
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
    await clearFatSecretCredentials();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
