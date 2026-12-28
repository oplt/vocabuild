import { isLookupResult } from './api';
import { aiMetrics } from './ai-metrics';
import type { LookupResult, TargetLang } from './types';
import { historyEntryIdentity } from './word-identity';

import { LOOKUP_CONTRACT_VERSION, LOOKUP_PROMPT_VERSION } from './lookup-contract';
export { LOOKUP_CONTRACT_VERSION, LOOKUP_PROMPT_VERSION } from './lookup-contract';

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const CACHE_INDEX_KEY = 'vocabuild:lookup-cache-index';
const CACHE_MAX_ENTRIES = 200;
const CACHE_MAX_BYTES = 2 * 1024 * 1024;
const MEMORY_CACHE_MAX_ENTRIES = 50;
const LRU_TOUCH_THROTTLE_MS = 60_000; // persist LRU touches at most once/minute

// ---------------------------------------------------------------------------
// Cache mutation queue — serializes all index/payload mutations in the worker.
// Never call an enqueued operation from inside another enqueued operation;
// use the unlocked internal helpers below for that.
// ---------------------------------------------------------------------------

let cacheWriteTail: Promise<void> = Promise.resolve();

export function enqueueCacheMutation<T>(task: () => Promise<T>): Promise<T> {
  const operation = cacheWriteTail.then(task);
  cacheWriteTail = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

// ---------------------------------------------------------------------------
// Versioned cache keys — SHA-256 digest of the full lookup identity.
// The digest is content addressing, not encryption. No API keys in keys/logs.
// ---------------------------------------------------------------------------

export interface LookupCacheIdentity {
  word: string;
  sentence: string;
  context: string;
  targetLang: string;
  sourceHint: string;
  provider: string;
  model: string;
  endpointIdentity?: string;
  generationSettings?: string;
  contextShared: boolean;
  task: 'full' | 'core' | 'examples';
  exampleCount?: 2 | 5;
  /** Base card identity for progressive examples; prevents cross-sense reuse. */
  baseSenseId?: string;
  baseExampleSentences?: string[];
}

function normalizeKeyPart(s: string): string {
  return s.normalize('NFC').trim();
}

export async function lookupCacheKey(identity: LookupCacheIdentity): Promise<string> {
  const serialized = JSON.stringify([
    LOOKUP_CONTRACT_VERSION,
    LOOKUP_PROMPT_VERSION,
    identity.provider,
    identity.model,
    identity.endpointIdentity ?? '',
    identity.generationSettings ?? '',
    identity.task,
    identity.exampleCount ?? (identity.task === 'core' ? 2 : 5),
    identity.contextShared,
    ...(identity.baseSenseId !== undefined || identity.baseExampleSentences !== undefined
      ? [{
          baseSenseId: identity.baseSenseId ?? '',
          baseExampleSentences: identity.baseExampleSentences ?? [],
        }]
      : []),
    identity.sourceHint,
    normalizeKeyPart(identity.word),
    normalizeKeyPart(identity.sentence),
    normalizeKeyPart(identity.context),
    identity.targetLang,
  ]);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(serialized),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return `lookup:v3:${hex}`;
}

// ---------------------------------------------------------------------------
// Cache envelope — stores targetLang/versions so history can recover them
// from hashed keys.
// ---------------------------------------------------------------------------

export interface CacheEnvelope {
  data: LookupResult;
  cachedAt: number;
  expiresAt: number;
  targetLang: TargetLang;
  contractVersion: string;
  promptVersion: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isCacheEnvelope(value: unknown): value is CacheEnvelope {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.cachedAt) &&
    isFiniteNumber(value.expiresAt) &&
    typeof value.targetLang === 'string' &&
    typeof value.contractVersion === 'string' &&
    typeof value.promptVersion === 'string' &&
    isLookupResult(value.data)
  );
}

interface CacheIndexEntry {
  expiresAt: number;
  lastAccessedAt: number;
  bytes: number;
}

type CacheIndex = Record<string, CacheIndexEntry>;

function isCacheIndexEntry(value: unknown): value is CacheIndexEntry {
  return (
    isRecord(value) &&
    isFiniteNumber(value.expiresAt) &&
    isFiniteNumber(value.lastAccessedAt) &&
    isFiniteNumber(value.bytes) &&
    value.bytes >= 0
  );
}

function sanitizeCacheIndex(raw: unknown): CacheIndex {
  if (!isRecord(raw)) return {};
  const index: CacheIndex = {};
  for (const [key, meta] of Object.entries(raw)) {
    if (isCacheIndexEntry(meta)) index[key] = meta;
  }
  return index;
}

const ownStorageWrites = new Set<string>();
let cacheInvalidationBound = false;

async function setStorage(items: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(items);
  keys.forEach((key) => ownStorageWrites.add(key));
  try {
    await chrome.storage.local.set(items);
  } catch (error) {
    keys.forEach((key) => ownStorageWrites.delete(key));
    throw error;
  }
}

async function removeStorage(keys: string | string[]): Promise<void> {
  const normalized = Array.isArray(keys) ? keys : [keys];
  normalized.forEach((key) => ownStorageWrites.add(key));
  try {
    await chrome.storage.local.remove(keys);
  } catch (error) {
    normalized.forEach((key) => ownStorageWrites.delete(key));
    throw error;
  }
}

function bindLookupCacheInvalidation(): void {
  if (
    cacheInvalidationBound ||
    typeof chrome === 'undefined' ||
    !chrome.storage?.onChanged?.addListener
  ) {
    return;
  }
  cacheInvalidationBound = true;
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    for (const key of Object.keys(changes)) {
      // Chrome also emits changes for this worker's own writes. Keep the warm
      // entry for those; invalidate only external deletion/update events.
      if (ownStorageWrites.delete(key)) continue;
      if (key === CACHE_INDEX_KEY) memoryCache.clear();
      else if (key.startsWith('lookup:')) memoryDelete(key);
    }
  });
}

async function readCacheIndexUnlocked(): Promise<CacheIndex> {
  const stored = await chrome.storage.local.get(CACHE_INDEX_KEY);
  return sanitizeCacheIndex(stored[CACHE_INDEX_KEY]);
}

async function writeCacheIndexUnlocked(index: CacheIndex): Promise<void> {
  await setStorage({ [CACHE_INDEX_KEY]: index });
}

// ---------------------------------------------------------------------------
// Bounded worker memory cache — avoids storage reads for immediate repeats.
// ---------------------------------------------------------------------------

interface MemoryCacheEntry {
  envelope: CacheEnvelope;
  storedAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry>();

function memoryGet(key: string): CacheEnvelope | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.envelope.expiresAt <= Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh LRU position.
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.envelope;
}

function memorySet(key: string, envelope: CacheEnvelope): void {
  memoryCache.delete(key);
  memoryCache.set(key, { envelope, storedAt: Date.now() });
  while (memoryCache.size > MEMORY_CACHE_MAX_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    memoryCache.delete(oldest);
  }
}

function memoryDelete(key: string): void {
  memoryCache.delete(key);
}

export function clearMemoryCache(): void {
  memoryCache.clear();
}

// ---------------------------------------------------------------------------
// Read path — memory first, then persistent storage. LRU touch is throttled.
// ---------------------------------------------------------------------------

export async function readLookupCache(key: string): Promise<CacheEnvelope | null> {
  bindLookupCacheInvalidation();
  const memory = memoryGet(key);
  if (memory) {
    aiMetrics.recordCacheAccess('memory', true);
    return memory;
  }

  try {
    const stored = await chrome.storage.local.get(key);
    const raw: unknown = stored[key];
    if (raw === undefined) {
      aiMetrics.recordCacheAccess('persistent', false);
      return null;
    }

    if (!isCacheEnvelope(raw)) {
      aiMetrics.recordCacheAccess('persistent', false);
      // Malformed entry — remove it inside the mutation queue.
      await enqueueCacheMutation(async () => {
        await removeStorage(key);
        const index = await readCacheIndexUnlocked();
        if (key in index) {
          delete index[key];
          await writeCacheIndexUnlocked(index);
        }
        memoryDelete(key);
      });
      return null;
    }

    if (raw.expiresAt <= Date.now()) {
      aiMetrics.recordCacheAccess('persistent', false);
      await enqueueCacheMutation(async () => {
        await removeStorage(key);
        const index = await readCacheIndexUnlocked();
        if (key in index) {
          delete index[key];
          await writeCacheIndexUnlocked(index);
        }
        memoryDelete(key);
      });
      return null;
    }

    memorySet(key, raw);

    // Throttled LRU touch: only persist if the last touch was > 1 min ago.
    const index = await readCacheIndexUnlocked();
    const meta = index[key];
    if (meta && Date.now() - meta.lastAccessedAt > LRU_TOUCH_THROTTLE_MS) {
      await enqueueCacheMutation(async () => {
        const latest = await readCacheIndexUnlocked();
        const current = latest[key];
        if (current && Date.now() - current.lastAccessedAt > LRU_TOUCH_THROTTLE_MS) {
          latest[key] = { ...current, lastAccessedAt: Date.now() };
          await writeCacheIndexUnlocked(latest);
        }
      });
    }

    aiMetrics.recordCacheAccess('persistent', true);
    return raw;
  } catch (error) {
    aiMetrics.recordCacheAccess('persistent', false);
    console.warn('[Vocabuild] Could not read the lookup cache.', error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Write path — runs inside the mutation queue. Enforces entry/byte budgets.
// ---------------------------------------------------------------------------

export async function writeLookupCache(
  key: string,
  data: LookupResult,
  targetLang: TargetLang,
): Promise<void> {
  bindLookupCacheInvalidation();
  return enqueueCacheMutation(async () => {
    const cachedAt = Date.now();
    const envelope: CacheEnvelope = {
      data,
      cachedAt,
      expiresAt: cachedAt + CACHE_TTL_MS,
      targetLang,
      contractVersion: LOOKUP_CONTRACT_VERSION,
      promptVersion: LOOKUP_PROMPT_VERSION,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(envelope)).length;

    // Skip caching a single oversized entry rather than retaining it forever.
    if (bytes > CACHE_MAX_BYTES) {
      console.warn('[Vocabuild] Lookup result too large to cache; skipping.');
      return;
    }

    try {
      const index = await readCacheIndexUnlocked();
      const expiredKeys: string[] = [];
      for (const [k, meta] of Object.entries(index)) {
        if (meta.expiresAt <= cachedAt) {
          expiredKeys.push(k);
          delete index[k];
        }
      }

      index[key] = { expiresAt: envelope.expiresAt, lastAccessedAt: cachedAt, bytes };

      const active = Object.entries(index).sort(
        (a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt,
      );
      let totalBytes = active.reduce((sum, [, meta]) => sum + meta.bytes, 0);
      const evictedKeys: string[] = [...expiredKeys];

      while (
        active.length > 1 &&
        (active.length > CACHE_MAX_ENTRIES || totalBytes > CACHE_MAX_BYTES)
      ) {
        const [evictKey, evictMeta] = active.shift()!;
        if (evictKey === key) {
          active.push([evictKey, evictMeta]);
          break;
        }
        delete index[evictKey];
        totalBytes -= evictMeta.bytes;
        evictedKeys.push(evictKey);
      }

      if (evictedKeys.length > 0) {
        await removeStorage(evictedKeys);
        for (const evictKey of evictedKeys) memoryDelete(evictKey);
      }
      await setStorage({ [key]: envelope, [CACHE_INDEX_KEY]: index });
      memorySet(key, envelope);
    } catch (error) {
      // A full/disabled storage area must never break a successful lookup.
      console.warn('[Vocabuild] Could not write the lookup cache.', error);
    }
  });
}

// ---------------------------------------------------------------------------
// Prune — removes expired entries. Runs inside the mutation queue.
// ---------------------------------------------------------------------------

export async function pruneExpiredLookupCache(): Promise<void> {
  return enqueueCacheMutation(async () => {
    try {
      const index = await readCacheIndexUnlocked();
      const now = Date.now();
      const expiredKeys = Object.entries(index)
        .filter(([, meta]) => meta.expiresAt <= now)
        .map(([key]) => key);

      if (expiredKeys.length > 0) {
        for (const key of expiredKeys) {
          delete index[key];
          memoryDelete(key);
        }
        await removeStorage(expiredKeys);
        await writeCacheIndexUnlocked(index);
      }
    } catch (error) {
      console.warn('[Vocabuild] Could not prune the lookup cache.', error);
    }
  });
}

// ---------------------------------------------------------------------------
// History deletion — removes every cache envelope belonging to an entry.
// ---------------------------------------------------------------------------

function envelopeHistoryIdentity(
  key: string,
  raw: unknown,
): string | null {
  if (!key.startsWith('lookup:v3:') || !isCacheEnvelope(raw)) return null;
  return historyEntryIdentity({
    word: raw.data.word,
    targetLang: raw.targetLang,
    result: raw.data,
  });
}

export function removeLookupCacheForHistoryIdentity(
  historyIdentity: string,
): Promise<void> {
  return enqueueCacheMutation(async () => {
    try {
      const all = await chrome.storage.local.get(null);
      const matchedKeys = new Set<string>();
      for (const [key, value] of Object.entries(all)) {
        if (envelopeHistoryIdentity(key, value) === historyIdentity) {
          matchedKeys.add(key);
        }
      }
      for (const key of memoryCache.keys()) {
        const entry = memoryCache.get(key);
        if (entry && envelopeHistoryIdentity(key, entry.envelope) === historyIdentity) {
          matchedKeys.add(key);
        }
      }
      if (matchedKeys.size === 0) return;

      const keys = [...matchedKeys];
      const index = await readCacheIndexUnlocked();
      let indexChanged = false;
      for (const key of keys) {
        memoryDelete(key);
        if (key in index) {
          delete index[key];
          indexChanged = true;
        }
      }
      await removeStorage(keys);
      if (indexChanged) await writeCacheIndexUnlocked(index);
    } catch (error) {
      console.warn('[Vocabuild] Could not remove lookup cache entry for history delete.', error);
    }
  });
}

// ---------------------------------------------------------------------------
// Single-flight — coalesces the WHOLE miss pipeline (cache recheck,
// generation, normalization, one persistent cache write, one history event).
// The entry is deleted only after the operation (including persistence)
// completes.
// ---------------------------------------------------------------------------

export function createSingleFlight<T>() {
  const active = new Map<string, Promise<T>>();
  return (key: string, operation: () => Promise<T>): Promise<T> => {
    const existing = active.get(key);
    if (existing) return existing;
    const pending = Promise.resolve()
      .then(operation)
      .finally(() => {
        if (active.get(key) === pending) active.delete(key);
      });
    active.set(key, pending);
    return pending;
  };
}

// ---------------------------------------------------------------------------
// Migration — invalidate old lookup:v2 namespace entries once.
// ---------------------------------------------------------------------------

const LEGACY_CACHE_PREFIX = 'lookup:v2:';
const LEGACY_CACHE_MIGRATION_KEY = 'vocabuild:lookup-cache-v2-migrated';
let migrationPromise: Promise<void> | null = null;

export function migrateLegacyLookupCache(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      try {
        const marker = await chrome.storage.local.get(LEGACY_CACHE_MIGRATION_KEY);
        if (marker[LEGACY_CACHE_MIGRATION_KEY]) return;
        // This one-time inventory is needed because legacy entries may predate
        // the cache index. The persisted marker prevents a dump on every worker
        // start; later migrations use only this small marker read.
        const all = await chrome.storage.local.get(null);
        const legacyKeys = Object.keys(all).filter((key) =>
          key.startsWith(LEGACY_CACHE_PREFIX),
        );
        if (legacyKeys.length > 0) {
          await removeStorage(legacyKeys);
          // Also drop legacy index entries.
          const index = await readCacheIndexUnlocked();
          let changed = false;
          for (const key of Object.keys(index)) {
            if (key.startsWith(LEGACY_CACHE_PREFIX)) {
              delete index[key];
              changed = true;
            }
          }
          if (changed) await writeCacheIndexUnlocked(index);
          console.info(
            `[Vocabuild] Invalidated ${legacyKeys.length} legacy lookup cache entries.`,
          );
        }
        await setStorage({ [LEGACY_CACHE_MIGRATION_KEY]: true });
      } catch (error) {
        console.warn('[Vocabuild] Could not migrate legacy lookup cache.', error);
      }
    })().finally(() => {
      migrationPromise = null;
    });
  }
  return migrationPromise;
}

bindLookupCacheInvalidation();
