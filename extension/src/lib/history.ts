import { isLookupResult } from './api';
import { LOOKUP_CONTRACT_VERSION, LOOKUP_PROMPT_VERSION } from './lookup-contract';
import { hasIndexedDb, getLocalDatabase, type HistoryRow } from './local-database';
import { isTargetLang } from './settings';
import { buildLookupIdentityKey, resolveSenseId } from './word-identity';
import type { HistoryEntry, LookupResult, TargetLang } from './types';

export const HISTORY_STORAGE_KEY = 'vocabuild:history';
const MAX_HISTORY_ENTRIES = 1000;
const LOOKUP_CACHE_PREFIX = 'lookup:v3:';
const HISTORY_MIGRATION_KEY = 'vocabuild:history-idb-migrated';
const HISTORY_CLEARED_MARKER_KEY = 'vocabuild:history-cleared';
export const HISTORY_REVISION_KEY = 'vocabuild:history-revision';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeHistoryWordKey(word: string): string {
  return word.trim().toLocaleLowerCase('nl-NL');
}

/** Identity key for a history entry: source lang + word + target lang + sense. */
export function historyEntryIdentity(entry: {
  word: string;
  targetLang: TargetLang;
  result?: LookupResult;
  sourceLanguage?: string;
  senseId?: string;
  identityKey?: string;
}): string {
  if (entry.identityKey?.startsWith('["history-v4"')) return entry.identityKey;
  const source = entry.sourceLanguage || entry.result?.language || '';
  const sense = entry.senseId || (entry.result
    ? entry.result.lexical || entry.result.senseId
      ? resolveSenseId(entry.result)
      : buildLookupIdentityKey(entry.result, entry.targetLang)
    : entry.identityKey || '');
  return JSON.stringify([
    'history-v4', source.normalize('NFC').trim().toLocaleLowerCase(),
    normalizeHistoryWordKey(entry.word), entry.targetLang, sense,
  ]);
}

function toHistoryEntry(value: unknown): HistoryEntry | null {
  if (!isRecord(value)) return null;
  const word = typeof value.word === 'string' ? value.word.trim() : '';
  const lookedUpAt =
    typeof value.lookedUpAt === 'number' && Number.isFinite(value.lookedUpAt)
      ? value.lookedUpAt
      : null;

  if (!word || lookedUpAt === null || !isTargetLang(value.targetLang)) {
    return null;
  }

  const entry: HistoryEntry = {
    word,
    targetLang: value.targetLang,
    lookedUpAt,
  };

  if (typeof value.identityKey === 'string' && value.identityKey) entry.identityKey = value.identityKey;
  if (typeof value.sourceLanguage === 'string' && value.sourceLanguage) entry.sourceLanguage = value.sourceLanguage;
  if (typeof value.senseId === 'string' && value.senseId) entry.senseId = value.senseId;
  if (value.result !== undefined && isLookupResult(value.result)) {
    entry.result = value.result;
    entry.sourceLanguage = value.result.language;
    if (value.result.lexical || value.result.senseId) entry.senseId = resolveSenseId(value.result);
  }
  entry.identityKey = historyEntryIdentity(entry);

  return entry;
}

/**
 * Validates raw storage data and keeps at most one entry per identity
 * (source lang + word + target lang + sense), newest first.
 */
export function parseHistoryEntries(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];

  const sorted = raw
    .map(toHistoryEntry)
    .filter((entry): entry is HistoryEntry => entry !== null)
    .sort((a, b) => b.lookedUpAt - a.lookedUpAt);

  const deduped: HistoryEntry[] = [];
  const seen = new Set<string>();

  for (const entry of sorted) {
    const key = historyEntryIdentity(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
    if (deduped.length >= MAX_HISTORY_ENTRIES) break;
  }

  return deduped;
}

// ---------------------------------------------------------------------------
// IndexedDB-backed history (PHASE 4). Falls back to chrome.storage when
// IndexedDB is unavailable (e.g. test environment).
// ---------------------------------------------------------------------------

function toHistoryRow(entry: HistoryEntry): HistoryRow | null {
  const identityKey = historyEntryIdentity(entry);
  if (!identityKey) return null;
  return {
    ...entry,
    identityKey,
    updatedAt: entry.lookedUpAt,
  };
}

function fromHistoryRow(row: HistoryRow): HistoryEntry {
  const { updatedAt: _updatedAt, ...entry } = row;
  return entry;
}

async function idbReadHistory(limit = MAX_HISTORY_ENTRIES, offset = 0): Promise<HistoryEntry[]> {
  const db = getLocalDatabase();
  const rows = await db.history
    .orderBy('updatedAt')
    .reverse()
    .offset(offset)
    .limit(limit)
    .toArray();
  return rows.map(fromHistoryRow);
}

async function idbWriteEntry(entry: HistoryEntry): Promise<void> {
  const db = getLocalDatabase();
  const row = toHistoryRow(entry);
  if (!row) return;
  await db.transaction('rw', db.history, async () => {
    await db.history.put(row);
    const count = await db.history.count();
    if (count > MAX_HISTORY_ENTRIES) {
      const oldest = await db.history.orderBy('updatedAt')
        .limit(count - MAX_HISTORY_ENTRIES).primaryKeys();
      await db.history.bulkDelete(oldest);
    }
  });
}

async function idbRemoveEntry(identityKey: string): Promise<void> {
  await getLocalDatabase().history.delete(identityKey);
}

async function idbClearHistory(): Promise<void> {
  await getLocalDatabase().history.clear();
}

async function publishRevision(): Promise<void> {
  try {
    await chrome.storage.local.set({ [HISTORY_REVISION_KEY]: `${Date.now()}:${Math.random()}` });
  } catch (error) {
    console.warn('[Vocabuild] Could not notify history views.', error);
  }
}

// ---------------------------------------------------------------------------
// chrome.storage fallback (used when IndexedDB is unavailable).
// ---------------------------------------------------------------------------

async function storageReadHistory(strict = false): Promise<HistoryEntry[] | null> {
  try {
    const stored = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
    if (stored[HISTORY_STORAGE_KEY] === undefined) return null;
    return parseHistoryEntries(stored[HISTORY_STORAGE_KEY]);
  } catch (error) {
    if (strict) throw error;
    console.warn('[Vocabuild] Could not read lookup history.', error);
    return null;
  }
}

async function storageWriteHistory(entries: HistoryEntry[]): Promise<void> {
  try {
    await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: entries });
  } catch {
    // Fall back to metadata-only entries if snapshots exceed quota.
    try {
      const compact = entries.map(({ word, targetLang, lookedUpAt, identityKey, sourceLanguage, senseId }) => ({
        word,
        targetLang,
        lookedUpAt,
        ...(identityKey ? { identityKey } : {}),
        ...(sourceLanguage ? { sourceLanguage } : {}),
        ...(senseId ? { senseId } : {}),
      }));
      await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: compact });
    } catch (fallbackError) {
      console.warn('[Vocabuild] Could not write lookup history.', fallbackError);
    }
  }
}

// ---------------------------------------------------------------------------
// One-time migration: chrome.storage history → IndexedDB.
// ---------------------------------------------------------------------------

let migrationPromise: Promise<void> | null = null;

async function migrateStorageToIdb(): Promise<void> {
  if (!hasIndexedDb()) return;
  if (migrationPromise) return migrationPromise;

  migrationPromise = (async () => {
    try {
      const markers = await chrome.storage.local.get([
        HISTORY_MIGRATION_KEY, HISTORY_CLEARED_MARKER_KEY,
      ]);
      if (markers[HISTORY_MIGRATION_KEY] || markers[HISTORY_CLEARED_MARKER_KEY]) return;
      const stored = await storageReadHistory(true);
      const entries = stored === null ? await backfillHistoryFromCache() : stored;
      const db = getLocalDatabase();
      await db.transaction('rw', db.history, async () => {
        for (const entry of entries) {
          const row = toHistoryRow(entry);
          if (!row) continue;
          const previous = await db.history.get(row.identityKey);
          if (!previous || previous.updatedAt < row.updatedAt) await db.history.put(row);
        }
      });
      // Verify every migrated identity before removing the old copy.
      for (const entry of entries) {
        if (!(await db.history.get(historyEntryIdentity(entry)))) {
          throw new Error('History migration verification failed');
        }
      }
      await chrome.storage.local.set({ [HISTORY_MIGRATION_KEY]: true });
      if (stored !== null) await chrome.storage.local.remove(HISTORY_STORAGE_KEY);
    } catch (error) {
      console.warn('[Vocabuild] Could not migrate history to IndexedDB.', error);
    } finally {
      migrationPromise = null;
    }
  })();
  return migrationPromise;
}

// ---------------------------------------------------------------------------
// Cache backfill (when both stores are empty).
// ---------------------------------------------------------------------------

interface CacheEnvelopeLike {
  data: LookupResult;
  cachedAt: number;
  expiresAt: number;
  targetLang: TargetLang;
  contractVersion: string;
  promptVersion: string;
}

function isCacheEnvelopeLike(value: unknown): value is CacheEnvelopeLike {
  return (
    isRecord(value) &&
    typeof value.cachedAt === 'number' &&
    Number.isFinite(value.cachedAt) &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    isTargetLang(value.targetLang) &&
    value.contractVersion === LOOKUP_CONTRACT_VERSION &&
    value.promptVersion === LOOKUP_PROMPT_VERSION &&
    isLookupResult(value.data)
  );
}

async function backfillHistoryFromCache(): Promise<HistoryEntry[]> {
  try {
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const candidates: HistoryEntry[] = [];

    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(LOOKUP_CACHE_PREFIX)) continue;
      if (!isCacheEnvelopeLike(value)) continue;
      if (value.expiresAt <= now) continue;

      candidates.push({
        word: value.data.word,
        targetLang: value.targetLang,
        lookedUpAt: value.cachedAt,
        result: value.data,
        identityKey: historyEntryIdentity({ word: value.data.word, targetLang: value.targetLang, result: value.data }),
        sourceLanguage: value.data.language,
        ...(value.data.lexical || value.data.senseId ? { senseId: resolveSenseId(value.data) } : {}),
      });
    }

    return parseHistoryEntries(candidates);
  } catch (error) {
    console.warn('[Vocabuild] Could not backfill lookup history from cache.', error);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function loadHistoryPage(limit = 50, offset = 0): Promise<HistoryEntry[]> {
  const boundedLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const boundedOffset = Math.max(0, Math.floor(offset));
  if (hasIndexedDb()) {
    await migrateStorageToIdb();
    try {
      const rows = await idbReadHistory(boundedLimit, boundedOffset);
      if (rows.length || boundedOffset > 0) return rows;
      const marker = await chrome.storage.local.get([HISTORY_MIGRATION_KEY, HISTORY_CLEARED_MARKER_KEY]);
      if (marker[HISTORY_MIGRATION_KEY] || marker[HISTORY_CLEARED_MARKER_KEY]) return [];
      const legacy = await storageReadHistory();
      if (legacy !== null) return legacy.slice(0, boundedLimit);
      return [];
    } catch (error) {
      console.warn('[Vocabuild] Could not read IndexedDB history.', error);
    }
  }
  const stored = await storageReadHistory();
  if (stored !== null) return stored.slice(boundedOffset, boundedOffset + boundedLimit);
  let markers: Record<string, unknown>;
  try {
    markers = await chrome.storage.local.get([HISTORY_MIGRATION_KEY, HISTORY_CLEARED_MARKER_KEY]);
  } catch (error) {
    console.warn('[Vocabuild] Could not backfill lookup history from cache.', error);
    return [];
  }
  if (markers[HISTORY_MIGRATION_KEY] || markers[HISTORY_CLEARED_MARKER_KEY]) return [];
  const backfilled = await backfillHistoryFromCache();
  if (!hasIndexedDb() && backfilled.length > 0) await storageWriteHistory(backfilled);
  return backfilled.slice(boundedOffset, boundedOffset + boundedLimit);
}

/** Loads only the pages explicitly opened by a history view. */
export async function loadHistoryWindow(count: number): Promise<HistoryEntry[]> {
  const wanted = Math.min(MAX_HISTORY_ENTRIES, Math.max(0, Math.floor(count)));
  const rows: HistoryEntry[] = [];
  while (rows.length < wanted) {
    const page = await loadHistoryPage(Math.min(100, wanted - rows.length), rows.length);
    rows.push(...page);
    if (page.length === 0) break;
  }
  return rows;
}

export async function loadHistory(): Promise<HistoryEntry[]> {
  if (hasIndexedDb()) {
    await migrateStorageToIdb();
    try {
      const rows = await idbReadHistory();
      if (rows.length) return rows;
      const marker = await chrome.storage.local.get([HISTORY_MIGRATION_KEY, HISTORY_CLEARED_MARKER_KEY]);
      if (marker[HISTORY_MIGRATION_KEY] || marker[HISTORY_CLEARED_MARKER_KEY]) return [];
      const legacy = await storageReadHistory();
      if (legacy !== null) return legacy;
      return [];
    } catch (error) {
      console.warn('[Vocabuild] Could not read IndexedDB history.', error);
    }
  }
  const stored = await storageReadHistory();
  if (stored !== null) return stored;
  let markers: Record<string, unknown>;
  try {
    markers = await chrome.storage.local.get([HISTORY_MIGRATION_KEY, HISTORY_CLEARED_MARKER_KEY]);
  } catch (error) {
    console.warn('[Vocabuild] Could not backfill lookup history from cache.', error);
    return [];
  }
  if (markers[HISTORY_MIGRATION_KEY] || markers[HISTORY_CLEARED_MARKER_KEY]) return [];
  const backfilled = await backfillHistoryFromCache();
  if (backfilled.length > 0) await storageWriteHistory(backfilled);
  return backfilled;
}

let writeQueue: Promise<void> = Promise.resolve();
const recentHistoryTouches = new Map<string, number>();
const HISTORY_TOUCH_THROTTLE_MS = 60_000;

export interface RecordHistoryOptions {
  /** Cached popup opens may touch history at most once per minute. */
  touch?: boolean;
}

function enqueueHistoryWrite(task: () => Promise<void>): Promise<void> {
  const nextTask = writeQueue.then(task);
  writeQueue = nextTask.catch(() => {});
  return nextTask;
}

/**
 * Records a successful lookup in history (newest first, deduplicated by
 * source lang + word + target lang + sense identity, capped at 1000 entries).
 */
export function recordHistory(
  word: string,
  targetLang: TargetLang,
  result: LookupResult,
  options: RecordHistoryOptions = {},
): Promise<void> {
  const trimmedWord = word.trim();
  if (!trimmedWord) return Promise.resolve();

  return enqueueHistoryWrite(async () => {
    const entry: HistoryEntry = {
      word: trimmedWord,
      targetLang,
      lookedUpAt: Date.now(),
      result,
      identityKey: historyEntryIdentity({ word: trimmedWord, targetLang, result }),
      sourceLanguage: result.language,
      ...(result.lexical || result.senseId ? { senseId: resolveSenseId(result) } : {}),
    };
    const identity = entry.identityKey ?? historyEntryIdentity(entry);
    const previousTouch = recentHistoryTouches.get(identity) ?? 0;
    if (options.touch && entry.lookedUpAt - previousTouch < HISTORY_TOUCH_THROTTLE_MS) {
      return;
    }

    if (hasIndexedDb()) {
      await migrateStorageToIdb();
      try {
        await idbWriteEntry(entry);
        await publishRevision();
        recentHistoryTouches.set(identity, entry.lookedUpAt);
        return;
      } catch (error) {
        console.warn('[Vocabuild] Could not write history to IndexedDB.', error);
        // Fall through to storage.
      }
    }

    // Storage fallback: read-modify-write. Do not overwrite if the read fails.
    let current: HistoryEntry[];
    try {
      const stored = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
      if (stored[HISTORY_STORAGE_KEY] === undefined) {
        current = [];
      } else {
        current = parseHistoryEntries(stored[HISTORY_STORAGE_KEY]);
      }
    } catch (error) {
      console.warn('[Vocabuild] Could not read lookup history before recording.', error);
      return;
    }
    const nextKey = entry.identityKey!;
    const nextEntries = [
      entry,
      ...current.filter((e) => historyEntryIdentity(e) !== nextKey),
    ].slice(0, MAX_HISTORY_ENTRIES);
    await storageWriteHistory(nextEntries);
    recentHistoryTouches.set(identity, entry.lookedUpAt);
  });
}

/** Removes exactly one history entry by its stable identity. */
export function removeHistoryEntry(identityKey: string): Promise<void> {
  return enqueueHistoryWrite(async () => {
    recentHistoryTouches.delete(identityKey);
    if (hasIndexedDb()) {
      await migrateStorageToIdb();
      await idbRemoveEntry(identityKey);
      await publishRevision();
      return;
    }
    const stored = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
    const current = parseHistoryEntries(stored[HISTORY_STORAGE_KEY]);
    await storageWriteHistory(current.filter((entry) => historyEntryIdentity(entry) !== identityKey));
  });
}

export async function clearHistory(): Promise<void> {
  await enqueueHistoryWrite(async () => {
    recentHistoryTouches.clear();
    try {
      await chrome.storage.local.set({
        [HISTORY_STORAGE_KEY]: [],
        [HISTORY_CLEARED_MARKER_KEY]: true,
        [HISTORY_MIGRATION_KEY]: true,
      });
      if (hasIndexedDb()) await idbClearHistory();
      await publishRevision();
    } catch (error) {
      console.warn('[Vocabuild] Could not clear lookup history.', error);
    }
  });
}
