// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB_NAME, getLocalDatabase } from '../src/lib/local-database';
import { clearHistory, HISTORY_STORAGE_KEY, historyEntryIdentity, loadHistoryPage, recordHistory, removeHistoryEntry } from '../src/lib/history';
import { LOOKUP_CONTRACT_VERSION, LOOKUP_PROMPT_VERSION } from '../src/lib/lookup-contract';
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
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete storage[key];
    }),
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

  it('removes matching lookup cache entries so deleted history cannot be backfilled', async () => {
    const bank = snapshot('bank', 'sense:finance');
    const house = snapshot('huis', 'sense:house');
    await recordHistory('bank', 'en', bank);
    await recordHistory('huis', 'en', house);
    const envelope = (data: LookupResult) => ({
      data,
      targetLang: 'en',
      cachedAt: Date.now() - 1000,
      expiresAt: Date.now() + 60_000,
      contractVersion: LOOKUP_CONTRACT_VERSION,
      promptVersion: LOOKUP_PROMPT_VERSION,
    });
    storage['lookup:v3:bank-a'] = envelope(bank);
    storage['lookup:v3:bank-b'] = envelope(bank);
    storage['lookup:v3:huis'] = envelope(house);
    storage['vocabuild:lookup-cache-index'] = {
      'lookup:v3:bank-a': { expiresAt: Date.now() + 60_000, lastAccessedAt: 1, bytes: 10 },
      'lookup:v3:bank-b': { expiresAt: Date.now() + 60_000, lastAccessedAt: 2, bytes: 10 },
      'lookup:v3:huis': { expiresAt: Date.now() + 60_000, lastAccessedAt: 3, bytes: 10 },
    };

    const entries = await loadHistoryPage(50);
    const bankEntry = entries.find((entry) => entry.word === 'bank');
    expect(bankEntry).toBeDefined();
    await removeHistoryEntry(historyEntryIdentity(bankEntry!));

    expect(storage['lookup:v3:bank-a']).toBeUndefined();
    expect(storage['lookup:v3:bank-b']).toBeUndefined();
    expect(storage['lookup:v3:huis']).toBeDefined();
    const index = storage['vocabuild:lookup-cache-index'] as Record<string, unknown>;
    expect(index['lookup:v3:bank-a']).toBeUndefined();
    expect(index['lookup:v3:bank-b']).toBeUndefined();
    expect(index['lookup:v3:huis']).toBeDefined();

    // Even if the IDB and migration markers disappear, the deleted word must
    // not be resurrected by cache backfill while unrelated entries remain.
    await getLocalDatabase().history.clear();
    delete storage['vocabuild:history-idb-migrated'];
    delete storage['vocabuild:history-cleared'];
    expect((await loadHistoryPage(50)).map((entry) => entry.word)).toEqual(['huis']);
  });
});
