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

function makeLookupResult(word = 'bank', sense = 'financial'): Record<string, unknown> {
  return {
    word,
    language: 'en',
    meanings: [{ part_of_speech: 'noun', definition: sense, source: 'test' }],
    examples: [{ sentence: `A ${sense} example.`, translation: `Een ${sense} voorbeeld.` }],
    sense_summary: sense,
  };
}

let localData: StorageData;
let orchestrator: typeof import('../src/lib/lookup-orchestrator');
let cache: typeof import('../src/lib/lookup-cache');

function makeIdentity(overrides: Record<string, unknown> = {}) {
  return {
    word: 'bank',
    sentence: 'I deposited money.',
    context: '',
    targetLang: 'en',
    sourceHint: '',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    contextShared: true,
    task: 'full' as const,
    ...overrides,
  };
}

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    word: 'bank',
    sentence: 'I deposited money.',
    context: '',
    target_lang: 'en' as const,
    ...overrides,
  };
}

beforeEach(async () => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.useRealTimers();

  localData = {};
  const localArea = makeStorageArea(localData);
  vi.stubGlobal('chrome', {
    storage: {
      local: localArea,
      sync: makeStorageArea({}),
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  });

  cache = await import('../src/lib/lookup-cache');
  orchestrator = await import('../src/lib/lookup-orchestrator');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('orchestrateLookup', () => {
  it('generates, caches, and records history on a cache miss', async () => {
    const generate = vi.fn().mockResolvedValue({
      ok: true as const,
      data: makeLookupResult('bank', 'financial'),
    });
    const recordHistory = vi.fn().mockResolvedValue(undefined);

    const result = await orchestrator.orchestrateLookup(
      makeIdentity(),
      makePayload(),
      { generate, recordHistory, provider: 'groq', model: 'openai/gpt-oss-120b' },
    );

    expect(result.cached).toBe(false);
    expect(result.result.sense_summary).toBe('financial');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(recordHistory).toHaveBeenCalledTimes(1);

    // Verify the result was cached.
    const cacheKeys = Object.keys(localData).filter((k) => k.startsWith('lookup:v3:'));
    expect(cacheKeys).toHaveLength(1);
  });

  it('returns cached result without calling generate on a cache hit', async () => {
    // First call populates the cache.
    const generate = vi.fn().mockResolvedValue({
      ok: true as const,
      data: makeLookupResult('bank', 'financial'),
    });
    const recordHistory = vi.fn().mockResolvedValue(undefined);
    const deps = { generate, recordHistory, provider: 'groq', model: 'openai/gpt-oss-120b' };

    await orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps);
    expect(generate).toHaveBeenCalledTimes(1);

    // Second call should hit the cache.
    generate.mockClear();
    const result = await orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps);

    expect(result.cached).toBe(true);
    expect(generate).not.toHaveBeenCalled();
  });

  it('coalesces 20 identical concurrent lookups into one provider call', async () => {
    let generateCount = 0;
    const generate = vi.fn().mockImplementation(async () => {
      generateCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ok: true as const, data: makeLookupResult('bank', 'financial') };
    });
    const recordHistory = vi.fn().mockResolvedValue(undefined);
    const deps = { generate, recordHistory, provider: 'groq', model: 'openai/gpt-oss-120b' };

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps),
      ),
    );

    expect(generateCount).toBe(1);
    expect(recordHistory).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.cached === false)).toBe(true);
  });

  it('does not coalesce different identities', async () => {
    const generate = vi.fn().mockImplementation(async (payload: { context: string }) => ({
      ok: true as const,
      data: makeLookupResult('bank', payload.context || 'default'),
    }));
    const recordHistory = vi.fn().mockResolvedValue(undefined);
    const deps = { generate, recordHistory, provider: 'groq', model: 'openai/gpt-oss-120b' };

    const [a, b] = await Promise.all([
      orchestrator.orchestrateLookup(
        makeIdentity({ context: 'financial' }),
        makePayload({ context: 'financial' }),
        deps,
      ),
      orchestrator.orchestrateLookup(
        makeIdentity({ context: 'river' }),
        makePayload({ context: 'river' }),
        deps,
      ),
    ]);

    expect(generate).toHaveBeenCalledTimes(2);
    expect(a.result.sense_summary).toBe('financial');
    expect(b.result.sense_summary).toBe('river');
  });

  it('propagates generation errors without caching', async () => {
    const generate = vi.fn().mockResolvedValue({
      ok: false as const,
      error: { code: 'groq_auth_failed', message: 'Invalid key' },
    });
    const recordHistory = vi.fn().mockResolvedValue(undefined);

    await expect(
      orchestrator.orchestrateLookup(makeIdentity(), makePayload(), {
        generate,
        recordHistory,
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
      }),
    ).rejects.toThrow(orchestrator.OrchestratorError);

    expect(recordHistory).not.toHaveBeenCalled();
    const cacheKeys = Object.keys(localData).filter((k) => k.startsWith('lookup:v3:'));
    expect(cacheKeys).toHaveLength(0);
  });

  it('coalesces callers while the result is being persisted', async () => {
    const generate = vi.fn().mockResolvedValue({
      ok: true as const,
      data: makeLookupResult('bank', 'financial'),
    });
    let releaseHistory!: () => void;
    const historyGate = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const recordHistory = vi.fn().mockReturnValue(historyGate);
    const deps = { generate, recordHistory, provider: 'groq', model: 'openai/gpt-oss-120b' };

    const first = orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps);
    await vi.waitFor(() => expect(recordHistory).toHaveBeenCalledTimes(1));
    const second = orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps);
    const third = orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps);

    expect(generate).toHaveBeenCalledTimes(1);
    // Let the other callers finish their asynchronous cache-key computation
    // and join the existing flight before allowing persistence to finish.
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseHistory();
    const results = await Promise.all([first, second, third]);
    expect(recordHistory).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result.cached === false)).toBe(true);

    const cached = await orchestrator.orchestrateLookup(makeIdentity(), makePayload(), deps);
    expect(cached.cached).toBe(true);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
