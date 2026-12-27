// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB_NAME, getLocalDatabase } from '../src/lib/local-database';
import { clearHistory, HISTORY_STORAGE_KEY, historyEntryIdentity, loadHistoryPage, recordHistory, removeHistoryEntry } from '../src/lib/history';
import type { LookupResult } from '../src/lib/types';

const snapshot = (word: string, senseId: string): LookupResult => ({
  word, language: 'nl', senseId, meanings: [], examples: [{ sentence: 'De bank staat hier.', translation: 'The bank is here.' }],
  lexical: { lemma: word, unit: word, unitKind: 'word', partOfSpeech: 'noun',
    definition: senseId, equivalents: [senseId], candidateId: null, provenance: 'ai-generated' },
});

let storage: Record<string, unknown>;
beforeEach(async () => {
  await getLocalDatabase().open();
  storage = {};
  vi.stubGlobal('chrome', { storage: { local: {
    get: vi.fn(async (keys: string | string[] | null) => {
      if (keys === null) return { ...storage };
      const names = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(names.filter((key) => key in storage).map((key) => [key, storage[key]]));
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(storage, items); }),
    remove: vi.fn(async (key: string) => { delete storage[key]; }),
  } } });
});
afterEach(async () => {
  getLocalDatabase().close();
  await Dexie.delete(DB_NAME);
  vi.unstubAllGlobals();
});

describe('durable history', () => {
  it('migrates once, pages by updatedAt and removes only the chosen sense', async () => {
    const sofa = snapshot('bank', 'sense:sofa');
    const financial = snapshot('bank', 'sense:finance');
    storage[HISTORY_STORAGE_KEY] = [
      { word: 'bank', targetLang: 'en', lookedUpAt: 10, result: sofa },
      { word: 'bank', targetLang: 'en', lookedUpAt: 20, result: financial },
    ];
    const firstPage = await loadHistoryPage(1);
    expect(firstPage).toHaveLength(1);
    expect(firstPage[0]?.senseId).toBe('sense:finance');
    expect((await loadHistoryPage(1, 1))[0]?.senseId).toBe('sense:sofa');
    expect(storage[HISTORY_STORAGE_KEY]).toBeUndefined();
    expect(storage['vocabuild:history-idb-migrated']).toBe(true);
    await removeHistoryEntry(historyEntryIdentity(firstPage[0]!));
    expect((await loadHistoryPage(50)).map((entry) => entry.senseId)).toEqual(['sense:sofa']);
    expect(await getLocalDatabase().history.count()).toBe(1);
  });

  it('preserves different target languages and does not reimport after clear', async () => {
    const bank = snapshot('bank', 'sense:sofa');
    await recordHistory('bank', 'en', bank);
    await recordHistory('bank', 'fr', bank);
    expect(await getLocalDatabase().history.count()).toBe(2);
    await clearHistory();
    storage['lookup:v3:stale'] = { data: bank, targetLang: 'en', cachedAt: 1, expiresAt: Date.now() + 1000, contractVersion: 'lexical-v4', promptVersion: 'lexical-p1' };
    expect(await loadHistoryPage()).toEqual([]);
    expect(storage['vocabuild:history-cleared']).toBe(true);
  });
});
