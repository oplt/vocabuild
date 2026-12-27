import { isLookupResult } from './api';
import { isTargetLang } from './settings';
import type { HistoryEntry, LookupResult, TargetLang } from './types';

export const HISTORY_STORAGE_KEY = 'vocabuild:history';
const MAX_HISTORY_ENTRIES = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeHistoryWordKey(word: string): string {
  return word.trim().toLocaleLowerCase('nl-NL');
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

  if (value.result !== undefined && isLookupResult(value.result)) {
    entry.result = value.result;
  }

  return entry;
}

/** Validates raw storage data and keeps at most one entry per word (newest first). */
export function parseHistoryEntries(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];

  const sorted = raw
    .map(toHistoryEntry)
    .filter((entry): entry is HistoryEntry => entry !== null)
    .sort((a, b) => b.lookedUpAt - a.lookedUpAt);

  const deduped: HistoryEntry[] = [];
  const seen = new Set<string>();

  for (const entry of sorted) {
    const key = normalizeHistoryWordKey(entry.word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
    if (deduped.length >= MAX_HISTORY_ENTRIES) break;
  }

  return deduped;
}

function extractTargetLangFromCacheKey(key: string): TargetLang {
  if (key.startsWith('lookup:v2:')) {
    try {
      const tuple: unknown = JSON.parse(key.slice('lookup:v2:'.length));
      if (Array.isArray(tuple) && tuple.length === 4) {
        const targetLang: unknown = tuple[2];
        if (isTargetLang(targetLang)) return targetLang;
      }
    } catch {
      // Invalid serialized keys fall back to the legacy format below.
    }
  }

  const suffix = key.slice(key.lastIndexOf('|') + 1);
  return isTargetLang(suffix) ? suffix : 'en';
}

async function saveHistoryEntries(entries: HistoryEntry[]): Promise<void> {
  try {
    await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: entries });
  } catch {
    // Fall back to metadata-only entries if snapshots exceed local storage quota.
    try {
      const compact = entries.map(({ word, targetLang, lookedUpAt }) => ({
        word,
        targetLang,
        lookedUpAt,
      }));
      await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: compact });
    } catch (fallbackError) {
      console.warn('[Vocabuild] Could not write lookup history.', fallbackError);
    }
  }
}

async function backfillHistoryFromCache(strict = false): Promise<HistoryEntry[]> {
  try {
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const candidates: HistoryEntry[] = [];

    for (const [key, value] of Object.entries(all)) {
      if (
        !isRecord(value) ||
        typeof value.cachedAt !== 'number' ||
        !Number.isFinite(value.cachedAt) ||
        typeof value.expiresAt !== 'number' ||
        value.expiresAt <= now ||
        !isLookupResult(value.data)
      ) {
        continue;
      }

      candidates.push({
        word: value.data.word,
        targetLang: extractTargetLangFromCacheKey(key),
        lookedUpAt: value.cachedAt,
        result: value.data,
      });
    }

    const entries = parseHistoryEntries(candidates);
    await saveHistoryEntries(entries);
    return entries;
  } catch (error) {
    if (strict) throw error;
    console.warn('[Vocabuild] Could not backfill lookup history from cache.', error);
    return [];
  }
}

async function readHistory(strict: boolean): Promise<HistoryEntry[]> {
  try {
    const stored = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
    if (stored[HISTORY_STORAGE_KEY] === undefined) {
      return await backfillHistoryFromCache(strict);
    }
    return parseHistoryEntries(stored[HISTORY_STORAGE_KEY]);
  } catch (error) {
    if (strict) throw error;
    console.warn('[Vocabuild] Could not read lookup history.', error);
    return [];
  }
}

export async function loadHistory(): Promise<HistoryEntry[]> {
  return readHistory(false);
}

let writeQueue: Promise<void> = Promise.resolve();

function enqueueHistoryWrite(task: () => Promise<void>): Promise<void> {
  const nextTask = writeQueue.then(task);
  writeQueue = nextTask.catch(() => {});
  return nextTask;
}

/**
 * Records a successful lookup in history (newest first, case-insensitive
 * case-insensitive deduplication, capped at 1000 words).
 */
export function recordHistory(
  word: string,
  targetLang: TargetLang,
  result: LookupResult,
): Promise<void> {
  const trimmedWord = word.trim();
  if (!trimmedWord) return Promise.resolve();

  return enqueueHistoryWrite(async () => {
    let current: HistoryEntry[];
    try {
      current = await readHistory(true);
    } catch (error) {
      console.warn('[Vocabuild] Could not read lookup history before recording.', error);
      return;
    }
    const key = normalizeHistoryWordKey(trimmedWord);
    const nextEntry: HistoryEntry = {
      word: trimmedWord,
      targetLang,
      lookedUpAt: Date.now(),
      result,
    };

    const nextEntries = [
      nextEntry,
      ...current.filter((entry) => normalizeHistoryWordKey(entry.word) !== key),
    ].slice(0, MAX_HISTORY_ENTRIES);

    await saveHistoryEntries(nextEntries);
  });
}

export function removeHistoryEntry(word: string): Promise<void> {
  const key = normalizeHistoryWordKey(word);
  return enqueueHistoryWrite(async () => {
    const current = await readHistory(true);
    const next = current.filter(
      (entry) => normalizeHistoryWordKey(entry.word) !== key,
    );
    await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: next });
  });
}

export async function clearHistory(): Promise<void> {
  await enqueueHistoryWrite(async () => {
    try {
      // Store an empty array so previously cached entries are not re-imported.
      await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: [] });
    } catch (error) {
      console.warn('[Vocabuild] Could not clear lookup history.', error);
    }
  });
}
