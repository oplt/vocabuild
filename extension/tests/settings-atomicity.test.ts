import { beforeEach, describe, expect, it, vi } from 'vitest';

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

/** Minimal Web Locks mock that serializes operations on the same lock name. */
function makeLocksMock() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request: vi.fn(async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(callback, callback);
      tails.set(name, run.catch(() => {}));
      return run;
    }),
  };
}

describe('saveUnifiedSettings atomicity', () => {
  let localData: StorageData;
  let settingsModule: typeof import('../src/lib/settings-repository');

  beforeEach(async () => {
    vi.resetModules();
    localData = {};
    const localArea = makeStorageArea(localData);
    vi.stubGlobal('chrome', {
      storage: {
        local: localArea,
        sync: makeStorageArea({}),
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });
    vi.stubGlobal('navigator', {
      locks: makeLocksMock(),
    });
    settingsModule = await import('../src/lib/settings-repository');
  });

  it('merges partial updates without losing existing fields', async () => {
    const result = await settingsModule.saveUnifiedSettings({
      groqApiKey: 'test-key',
    });
    expect(result.groqApiKey).toBe('test-key');
    expect(result.translationLanguage).toBe('en'); // default preserved
  });

  it('supports updater function form', async () => {
    await settingsModule.saveUnifiedSettings({ groqApiKey: 'first' });
    const result = await settingsModule.saveUnifiedSettings((prev) => ({
      ...prev,
      googleApiKey: 'second',
    }));
    expect(result.groqApiKey).toBe('first');
    expect(result.googleApiKey).toBe('second');
  });

  it('normalizes values on write', async () => {
    const result = await settingsModule.saveUnifiedSettings({
      dailyGoal: 999, // should be clamped to 200
    });
    expect(result.dailyGoal).toBe(200);
  });

  it('preserves both concurrent unrelated updates via Web Locks', async () => {
    const p1 = settingsModule.saveUnifiedSettings({ groqApiKey: 'groq-key' });
    const p2 = settingsModule.saveUnifiedSettings({ googleApiKey: 'google-key' });
    await Promise.all([p1, p2]);

    const final = await settingsModule.loadUnifiedSettings();
    expect(final.groqApiKey).toBe('groq-key');
    expect(final.googleApiKey).toBe('google-key');
  });
});
