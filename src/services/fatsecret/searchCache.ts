/**
 * Search-layer negative cache for zero-result FatSecret queries and brands.
 *
 * Scoped strictly to the search layer (independent of diary/analytics caching):
 * - Records normalized queries that returned 0 hits so repeated keystrokes or
 *   re-submissions do not hit FatSecret unnecessarily.
 * - Records standalone known brands (e.g. "pınar", "sütaş") that returned 0 hits
 *   so branded queries containing them skip hopeless remote branded searches.
 * - Never caches network errors, timeouts, or HTTP 4xx/5xx failures.
 * - Persists lightweight entries to AsyncStorage with a bounded LRU cap and TTL.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { foldTurkishSearchText } from './searchNormalization';

export const NEGATIVE_SEARCH_CACHE_STORAGE_KEY = '@fithash/fatsecret_search_neg_cache_v1';
export const DEFAULT_NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_NEGATIVE_CACHE_MAX_ENTRIES = 500;

interface NegativeCacheEntry {
  key: string;
  kind: 'query' | 'brand';
  recordedAt: number;
  hitsPrevented: number;
}

interface PersistedNegativeCachePayload {
  schemaVersion: 1;
  entries: NegativeCacheEntry[];
}

export interface NegativeSearchCacheStats {
  queryCount: number;
  brandCount: number;
  totalHitsPrevented: number;
}

export interface NegativeSearchCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  persist?: boolean;
  storageKey?: string;
  now?: () => number;
}

export interface NegativeSearchCache {
  /** Hydrates persisted entries from AsyncStorage (idempotent, safe to call repeatedly). */
  hydrate(): Promise<void>;
  /** Returns true if `query` (case/diacritic-folded) recently returned 0 results. */
  hasZeroResultQuery(query: string, nowOverride?: number): boolean;
  /** Returns true if `brand` (case/diacritic-folded) recently returned 0 results as a brand. */
  hasZeroResultBrand(brand: string, nowOverride?: number): boolean;
  /** Records a genuine 0-result query response. */
  recordZeroResultQuery(query: string, nowOverride?: number): Promise<void>;
  /** Records a genuine 0-result standalone brand response. */
  recordZeroResultBrand(brand: string, nowOverride?: number): Promise<void>;
  /** Removes a specific query or brand from the negative cache. */
  invalidate(queryOrBrand: string): Promise<void>;
  /** Clears both in-memory and persisted negative cache state. */
  clear(): Promise<void>;
  /** Returns current cache counts and prevented-request metrics. */
  getStats(nowOverride?: number): NegativeSearchCacheStats;
}

function makeQueryKey(query: string): string {
  return `q:${foldTurkishSearchText(query)}`;
}

function makeBrandKey(brand: string): string {
  return `b:${foldTurkishSearchText(brand)}`;
}

export function createNegativeSearchCache(
  options: NegativeSearchCacheOptions = {}
): NegativeSearchCache {
  const ttlMs = options.ttlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS;
  const maxEntries = Math.max(10, options.maxEntries ?? DEFAULT_NEGATIVE_CACHE_MAX_ENTRIES);
  const persist = options.persist ?? true;
  const storageKey = options.storageKey ?? NEGATIVE_SEARCH_CACHE_STORAGE_KEY;
  const clock = options.now ?? (() => Date.now());

  const entries = new Map<string, NegativeCacheEntry>();
  let hydrated = !persist;

  function resolveNow(override?: number): number {
    return override !== undefined && Number.isFinite(override) ? override : clock();
  }

  function isFresh(entry: NegativeCacheEntry, nowMs: number): boolean {
    const age = nowMs - entry.recordedAt;
    return age >= 0 && age < ttlMs;
  }

  function pruneExpiredAndCap(nowMs: number): void {
    for (const [key, entry] of entries.entries()) {
      if (!isFresh(entry, nowMs)) {
        entries.delete(key);
      }
    }
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  async function saveToStorage(): Promise<void> {
    if (!persist) return;
    const payload: PersistedNegativeCachePayload = {
      schemaVersion: 1,
      entries: Array.from(entries.values()),
    };
    try {
      await AsyncStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // Non-fatal persistence error; in-memory negative cache remains active.
    }
  }

  async function hydrate(): Promise<void> {
    if (hydrated || !persist) {
      hydrated = true;
      return;
    }
    hydrated = true;
    try {
      const raw = await AsyncStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedNegativeCachePayload>;
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
        return;
      }
      const nowMs = resolveNow();
      for (const item of parsed.entries) {
        if (
          item &&
          typeof item.key === 'string' &&
          (item.kind === 'query' || item.kind === 'brand') &&
          typeof item.recordedAt === 'number' &&
          Number.isFinite(item.recordedAt) &&
          isFresh(item, nowMs) &&
          !entries.has(item.key)
        ) {
          entries.set(item.key, {
            key: item.key,
            kind: item.kind,
            recordedAt: item.recordedAt,
            hitsPrevented:
              typeof item.hitsPrevented === 'number' && Number.isFinite(item.hitsPrevented)
                ? item.hitsPrevented
                : 0,
          });
        }
      }
      pruneExpiredAndCap(nowMs);
    } catch {
      // Ignore corrupt storage payload
    }
  }

  function checkEntry(key: string, nowOverride?: number): boolean {
    const entry = entries.get(key);
    if (!entry) return false;
    const nowMs = resolveNow(nowOverride);
    if (!isFresh(entry, nowMs)) {
      entries.delete(key);
      return false;
    }
    entry.hitsPrevented += 1;
    // Refresh LRU position
    entries.delete(key);
    entries.set(key, entry);
    return true;
  }

  function hasZeroResultQuery(query: string, nowOverride?: number): boolean {
    const folded = foldTurkishSearchText(query);
    if (!folded) return false;
    return checkEntry(makeQueryKey(folded), nowOverride);
  }

  function hasZeroResultBrand(brand: string, nowOverride?: number): boolean {
    const folded = foldTurkishSearchText(brand);
    if (!folded) return false;
    return checkEntry(makeBrandKey(folded), nowOverride);
  }

  async function recordEntry(
    key: string,
    kind: 'query' | 'brand',
    nowOverride?: number
  ): Promise<void> {
    const nowMs = resolveNow(nowOverride);
    const existing = entries.get(key);
    entries.delete(key);
    entries.set(key, {
      key,
      kind,
      recordedAt: nowMs,
      hitsPrevented: existing?.hitsPrevented ?? 0,
    });
    pruneExpiredAndCap(nowMs);
    await saveToStorage();
  }

  async function recordZeroResultQuery(query: string, nowOverride?: number): Promise<void> {
    const folded = foldTurkishSearchText(query);
    if (!folded) return;
    await recordEntry(makeQueryKey(folded), 'query', nowOverride);
  }

  async function recordZeroResultBrand(brand: string, nowOverride?: number): Promise<void> {
    const folded = foldTurkishSearchText(brand);
    if (!folded) return;
    await recordEntry(makeBrandKey(folded), 'brand', nowOverride);
  }

  async function invalidate(queryOrBrand: string): Promise<void> {
    const folded = foldTurkishSearchText(queryOrBrand);
    if (!folded) return;
    const removedQuery = entries.delete(makeQueryKey(folded));
    const removedBrand = entries.delete(makeBrandKey(folded));
    if (removedQuery || removedBrand) {
      await saveToStorage();
    }
  }

  async function clear(): Promise<void> {
    entries.clear();
    hydrated = !persist;
    if (persist) {
      try {
        await AsyncStorage.removeItem(storageKey);
      } catch {
        // Ignore storage removal errors
      }
      hydrated = true;
    }
  }

  function getStats(nowOverride?: number): NegativeSearchCacheStats {
    const nowMs = resolveNow(nowOverride);
    pruneExpiredAndCap(nowMs);
    let queryCount = 0;
    let brandCount = 0;
    let totalHitsPrevented = 0;
    for (const entry of entries.values()) {
      if (entry.kind === 'query') queryCount += 1;
      else brandCount += 1;
      totalHitsPrevented += entry.hitsPrevented;
    }
    return { queryCount, brandCount, totalHitsPrevented };
  }

  return {
    hydrate,
    hasZeroResultQuery,
    hasZeroResultBrand,
    recordZeroResultQuery,
    recordZeroResultBrand,
    invalidate,
    clear,
    getStats,
  };
}

export const defaultNegativeSearchCache = createNegativeSearchCache();

export async function clearNegativeSearchCache(): Promise<void> {
  await defaultNegativeSearchCache.clear();
}
