import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type StorageData = Record<string, unknown>;

function makeStorageArea(data: StorageData) {
  const get = vi.fn(async (keys: string | string[] | null) => {
    if (keys === null) return { ...data };
    const requested = Array.isArray(keys) ? keys : [keys];
    const result: StorageData = {};
    for (const key of requested) {
      if (Object.prototype.hasOwnProperty.call(data, key)) result[key] = data[key];
    }
    return result;
  });
  const set = vi.fn(async (items: StorageData) => {
    Object.assign(data, items);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
  });
  return { get, set, remove };
}

function makeLookupResult(word = 'bank'): Record<string, unknown> {
  return {
    word,
    language: 'en',
    meanings: [{ part_of_speech: 'noun', definition: 'financial institution', source: 'test' }],
    examples: [{ sentence: 'I went to the bank.', translation: 'Ik ging naar de bank.' }],
    sense_summary: 'financial institution',
  };
}

type StorageListener = (
  changes: Record<string, { newValue?: unknown }>,
  areaName: string,
) => void;

let localData: StorageData;
let localArea: ReturnType<typeof makeStorageArea>;
let cache: typeof import('../src/lib/lookup-cache');
let storageListeners: StorageListener[];

beforeEach(async () => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.useRealTimers();

  localData = {};
  storageListeners = [];
  localArea = makeStorageArea(localData);
  vi.stubGlobal('chrome', {
    storage: {
      local: localArea,
      sync: makeStorageArea({}),
      onChanged: {
        addListener: vi.fn((listener: StorageListener) => storageListeners.push(listener)),
        removeListener: vi.fn(),
      },
    },
  });

  cache = await import('../src/lib/lookup-cache');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lookupCacheKey', () => {
  const baseIdentity = {
    word: 'bank',
    sentence: 'I deposited money.',
    context: '',
    targetLang: 'en',
    sourceHint: '',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    contextShared: true,
    task: 'full' as const,
  };

  it('produces a versioned SHA-256 hex key', async () => {
    const key = await cache.lookupCacheKey(baseIdentity);
    expect(key).toMatch(/^lookup:v3:[0-9a-f]{64}$/);
  });

  it('produces different keys for different contexts', async () => {
    const a = await cache.lookupCacheKey({ ...baseIdentity, context: 'financial' });
    const b = await cache.lookupCacheKey({ ...baseIdentity, context: 'river' });
    expect(a).not.toBe(b);
  });

  it('produces different keys when contextShared changes', async () => {
    const shared = await cache.lookupCacheKey({ ...baseIdentity, contextShared: true });
    const privateKey = await cache.lookupCacheKey({
      ...baseIdentity,
      contextShared: false,
      sentence: '',
      context: '',
    });
    expect(shared).not.toBe(privateKey);
  });

  it('produces different keys when the prompt version changes', async () => {
    const keyForPrompt = async (promptVersion: string) => {
      vi.resetModules();
      vi.doMock('../src/lib/lookup-contract', () => ({
        LOOKUP_CONTRACT_VERSION: 'lexical-v4',
        LOOKUP_PROMPT_VERSION: promptVersion,
      }));
      const versionedCache = await import('../src/lib/lookup-cache');
      return versionedCache.lookupCacheKey(baseIdentity);
    };

    try {
      const first = await keyForPrompt('prompt-a');
      const second = await keyForPrompt('prompt-b');
      expect(second).not.toBe(first);
    } finally {
      vi.doUnmock('../src/lib/lookup-contract');
      vi.resetModules();
    }
  });

  it('normalizes NFC and trims whitespace', async () => {
    const a = await cache.lookupCacheKey({ ...baseIdentity, word: '  bank  ' });
    const b = await cache.lookupCacheKey({ ...baseIdentity, word: 'bank' });
    expect(a).toBe(b);
  });

  it('does not lowercase — case matters for homographs', async () => {
    const a = await cache.lookupCacheKey({ ...baseIdentity, word: 'Bank' });
    const b = await cache.lookupCacheKey({ ...baseIdentity, word: 'bank' });
    expect(a).not.toBe(b);
  });
});

describe('cache mutation queue', () => {
  it('serializes concurrent writes without losing index entries', async () => {
    const results = await Promise.all([
      cache.writeLookupCache('lookup:v3:aaa', makeLookupResult('a') as never, 'en'),
      cache.writeLookupCache('lookup:v3:bbb', makeLookupResult('b') as never, 'en'),
      cache.writeLookupCache('lookup:v3:ccc', makeLookupResult('c') as never, 'en'),
    ]);
    expect(results).toHaveLength(3);

    const index = localData['vocabuild:lookup-cache-index'] as Record<string, unknown>;
    expect(index).toBeDefined();
    expect(Object.keys(index)).toHaveLength(3);
    expect(index['lookup:v3:aaa']).toBeDefined();
    expect(index['lookup:v3:bbb']).toBeDefined();
    expect(index['lookup:v3:ccc']).toBeDefined();
  });

  it('skips caching an oversized single entry', async () => {
    // Create a result large enough to exceed the 2MB cache budget.
    const hugeText = 'x'.repeat(100_000); // 100KB per example
    const hugeResult = {
      ...makeLookupResult('huge'),
      examples: Array.from({ length: 30 }, (_, i) => ({
        sentence: `${hugeText}${i}`,
        translation: `${hugeText}t${i}`,
      })),
    };
    await cache.writeLookupCache('lookup:v3:huge', hugeResult as never, 'en');
    // The entry should not be in storage.
    expect(localData['lookup:v3:huge']).toBeUndefined();
  });
});

describe('readLookupCache', () => {
  it('returns null for missing keys', async () => {
    const result = await cache.readLookupCache('lookup:v3:missing');
    expect(result).toBeNull();
  });

  it('returns the envelope for valid unexpired entries', async () => {
    const envelope = {
      data: makeLookupResult('test'),
      cachedAt: Date.now() - 1000,
      expiresAt: Date.now() + 60_000,
      targetLang: 'en',
      contractVersion: 'lexical-v3',
      promptVersion: 'lexical-p1',
    };
    localData['lookup:v3:valid'] = envelope;

    const result = await cache.readLookupCache('lookup:v3:valid');
    expect(result).toEqual(envelope);
  });

  it('invalidates warm memory after an external storage update', async () => {
    const key = 'lookup:v3:external';
    await cache.writeLookupCache(key, makeLookupResult('before') as never, 'en');
    await cache.readLookupCache(key);
    const listener = storageListeners[0];
    expect(listener).toBeDefined();

    // First deliver the worker's own write event, then an external update.
    listener!({ [key]: { newValue: localData[key] } }, 'local');
    const updated = { ...localData[key], data: makeLookupResult('after') };
    localData[key] = updated;
    listener!({ [key]: { newValue: updated } }, 'local');

    const result = await cache.readLookupCache(key);
    expect(result?.data).toEqual(makeLookupResult('after'));
  });

  it('expires lazily without an alarms API', async () => {
    expect(chrome.alarms).toBeUndefined();
    localData['lookup:v3:expired'] = {
      data: makeLookupResult('expired'),
      cachedAt: Date.now() - 10_000,
      expiresAt: Date.now() - 1000,
      targetLang: 'en',
      contractVersion: 'lexical-v3',
      promptVersion: 'lexical-p1',
    };
    localData['vocabuild:lookup-cache-index'] = {
      'lookup:v3:expired': { expiresAt: Date.now() - 1000, lastAccessedAt: 1, bytes: 100 },
    };

    const result = await cache.readLookupCache('lookup:v3:expired');
    expect(result).toBeNull();
    expect(localData['lookup:v3:expired']).toBeUndefined();

    const index = localData['vocabuild:lookup-cache-index'] as Record<string, unknown>;
    expect(index['lookup:v3:expired']).toBeUndefined();
  });

  it('removes malformed entries', async () => {
    localData['lookup:v3:malformed'] = { data: { word: 'bad' } }; // missing fields

    const result = await cache.readLookupCache('lookup:v3:malformed');
    expect(result).toBeNull();
    expect(localData['lookup:v3:malformed']).toBeUndefined();
  });
});

describe('pruneExpiredLookupCache', () => {
  it('removes only expired entries from storage and index', async () => {
    localData['lookup:v3:expired'] = { data: makeLookupResult('e') };
    localData['lookup:v3:fresh'] = { data: makeLookupResult('f') };
    localData['vocabuild:lookup-cache-index'] = {
      'lookup:v3:expired': { expiresAt: Date.now() - 1000, lastAccessedAt: 1, bytes: 10 },
      'lookup:v3:fresh': { expiresAt: Date.now() + 60_000, lastAccessedAt: 2, bytes: 10 },
    };
    localData['vocabuild:settings'] = { targetLang: 'en' };

    await cache.pruneExpiredLookupCache();

    expect(localData['lookup:v3:expired']).toBeUndefined();
    expect(localData['lookup:v3:fresh']).toBeDefined();
    expect(localData['vocabuild:settings']).toEqual({ targetLang: 'en' });

    const index = localData['vocabuild:lookup-cache-index'] as Record<string, unknown>;
    expect(index['lookup:v3:expired']).toBeUndefined();
    expect(index['lookup:v3:fresh']).toBeDefined();
  });
});

describe('removeLookupCacheForHistoryIdentity', () => {
  it('removes every matching envelope and index record, including warm memory', async () => {
    await cache.writeLookupCache('lookup:v3:bank-a', makeLookupResult('bank') as never, 'en');
    await cache.writeLookupCache('lookup:v3:bank-b', makeLookupResult('bank') as never, 'en');
    await cache.writeLookupCache('lookup:v3:huis', makeLookupResult('huis') as never, 'en');
    await cache.readLookupCache('lookup:v3:bank-a');
    const { historyEntryIdentity } = await import('../src/lib/word-identity');

    await cache.removeLookupCacheForHistoryIdentity(
      historyEntryIdentity({
        word: 'bank',
        targetLang: 'en',
        result: makeLookupResult('bank') as never,
      }),
    );

    expect(localData['lookup:v3:bank-a']).toBeUndefined();
    expect(localData['lookup:v3:bank-b']).toBeUndefined();
    expect(localData['lookup:v3:huis']).toBeDefined();
    const index = localData['vocabuild:lookup-cache-index'] as Record<string, unknown>;
    expect(index['lookup:v3:bank-a']).toBeUndefined();
    expect(index['lookup:v3:bank-b']).toBeUndefined();
    expect(index['lookup:v3:huis']).toBeDefined();

    // Warm memory must be dropped too; if it survived, readLookupCache would
    // return it without touching the failing storage read below.
    const getSpy = vi.spyOn(localArea, 'get').mockRejectedValue(new Error('storage unavailable'));
    try {
      expect(await cache.readLookupCache('lookup:v3:bank-a')).toBeNull();
    } finally {
      getSpy.mockRestore();
    }
  });
});

describe('createSingleFlight', () => {
  it('coalesces concurrent calls with the same key', async () => {
    const singleFlight = cache.createSingleFlight<number>();
    let callCount = 0;
    const operation = async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return callCount;
    };

    const [a, b, c] = await Promise.all([
      singleFlight('key1', operation),
      singleFlight('key1', operation),
      singleFlight('key1', operation),
    ]);

    expect(callCount).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('runs separate operations for different keys', async () => {
    const singleFlight = cache.createSingleFlight<string>();
    const operation = async (value: string) => value;

    const [a, b] = await Promise.all([
      singleFlight('key1', () => operation('a')),
      singleFlight('key2', () => operation('b')),
    ]);

    expect(a).toBe('a');
    expect(b).toBe('b');
  });

  it('clears the entry after completion so subsequent calls re-run', async () => {
    const singleFlight = cache.createSingleFlight<number>();
    let callCount = 0;
    const operation = async () => ++callCount;

    const first = await singleFlight('key1', operation);
    const second = await singleFlight('key1', operation);

    expect(first).toBe(1);
    expect(second).toBe(2);
    expect(callCount).toBe(2);
  });
});

describe('migrateLegacyLookupCache', () => {
  it('removes lookup:v2 entries and their index records', async () => {
    localData['lookup:v2:old1'] = { data: makeLookupResult('old1') };
    localData['lookup:v2:old2'] = { data: makeLookupResult('old2') };
    localData['lookup:v3:keep'] = { data: makeLookupResult('keep') };
    localData['vocabuild:lookup-cache-index'] = {
      'lookup:v2:old1': { expiresAt: Date.now() + 1000, lastAccessedAt: 1, bytes: 10 },
      'lookup:v2:old2': { expiresAt: Date.now() + 1000, lastAccessedAt: 2, bytes: 10 },
      'lookup:v3:keep': { expiresAt: Date.now() + 1000, lastAccessedAt: 3, bytes: 10 },
    };
    localData['vocabuild:settings'] = { targetLang: 'en' };
    localData['vocabuild:history'] = [{ word: 'test' }];

    await cache.migrateLegacyLookupCache();

    expect(localData['lookup:v2:old1']).toBeUndefined();
    expect(localData['lookup:v2:old2']).toBeUndefined();
    expect(localData['lookup:v3:keep']).toBeDefined();
    expect(localData['vocabuild:settings']).toEqual({ targetLang: 'en' });
    expect(localData['vocabuild:history']).toEqual([{ word: 'test' }]);

    const index = localData['vocabuild:lookup-cache-index'] as Record<string, unknown>;
    expect(index['lookup:v2:old1']).toBeUndefined();
    expect(index['lookup:v2:old2']).toBeUndefined();
    expect(index['lookup:v3:keep']).toBeDefined();
  });

  it('persists completion so later worker starts do not dump storage', async () => {
    localData['lookup:v2:old'] = { data: makeLookupResult('old') };

    await cache.migrateLegacyLookupCache();

    expect(localData['vocabuild:lookup-cache-v2-migrated']).toBe(true);
    const getSpy = vi.spyOn(localArea, 'get');
    getSpy.mockClear();
    await cache.migrateLegacyLookupCache();
    expect(getSpy).toHaveBeenCalledWith('vocabuild:lookup-cache-v2-migrated');
    expect(getSpy).not.toHaveBeenCalledWith(null);
  });

  it('does nothing when no legacy entries exist', async () => {
    localData['lookup:v3:keep'] = { data: makeLookupResult('keep') };
    const removeSpy = vi.spyOn(localArea, 'remove');

    await cache.migrateLegacyLookupCache();

    expect(removeSpy).not.toHaveBeenCalled();
  });
});
