import { vi } from 'vitest';

/**
 * In-memory expo-secure-store replacement for Node/Vitest tests.
 * Mirrors expo-secure-store's strict key regex (`/^[\\w.-]+$/`) so invalid
 * keys are caught in unit tests rather than failing at runtime on Android/iOS.
 */
const secureStoreMap = vi.hoisted(() => new Map<string, string>());

function ensureValidKey(key: string): void {
  if (typeof key !== 'string' || !/^[\w.-]+$/.test(key)) {
    throw new Error(
      'Invalid key provided to SecureStore. Keys must not be empty and contain only alphanumeric characters, ".", "-", and "_".'
    );
  }
}

export function __clearSecureStoreMock(): void {
  secureStoreMap.clear();
}

export function __getSecureStoreMockSnapshot(): ReadonlyMap<string, string> {
  return new Map(secureStoreMap);
}

vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string): Promise<string | null> => {
    ensureValidKey(key);
    return secureStoreMap.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string): Promise<void> => {
    ensureValidKey(key);
    if (typeof value !== 'string') {
      throw new Error('Invalid value provided to SecureStore. Values must be strings.');
    }
    secureStoreMap.set(key, value);
  },
  deleteItemAsync: async (key: string): Promise<void> => {
    ensureValidKey(key);
    secureStoreMap.delete(key);
  },
  isAvailableAsync: async (): Promise<boolean> => true,
}));
