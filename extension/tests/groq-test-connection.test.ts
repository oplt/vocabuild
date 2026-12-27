import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type DirectModule = typeof import('../src/lib/direct');
type StorageData = Record<string, unknown>;

const SETTINGS_KEY = 'vocabuild:settings';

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

function makeResponse(status: number, payload: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(typeof payload === 'string' ? payload : JSON.stringify(payload)),
  } as unknown as Response;
}

let localData: StorageData;
let localArea: ReturnType<typeof makeStorageArea>;
let direct: DirectModule;
const fetchMock = vi.fn<typeof fetch>();

function seedGroqKey(key: string): void {
  localData[SETTINGS_KEY] = {
    groqApiKey: key,
    googleApiKey: '',
    providerApiKey: '',
    aiProvider: 'groq',
    translationLanguage: 'en',
  };
}

beforeEach(async () => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.useRealTimers();

  localData = {};
  localArea = makeStorageArea(localData);
  vi.stubGlobal('chrome', {
    storage: {
      local: localArea,
      sync: makeStorageArea({}),
    },
  });

  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);

  direct = await import('../src/lib/direct');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('testGroqConnection', () => {
  it('returns groq_not_configured when no API key is stored', async () => {
    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('groq_not_configured');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns ok when Groq accepts the API key', async () => {
    seedGroqKey('gsk_test_valid_key');
    fetchMock.mockResolvedValue(makeResponse(200, { choices: [{message: {content: 'OK'}, finish_reason: 'stop'}] }));

    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.groq_configured).toBe(true);
      expect(result.generationValidated).toBe(true);
    }
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.groq.com/openai/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer gsk_test_valid_key',
        }),
      }),
    );
  });

  it('returns groq_auth_failed when Groq rejects the key with 401', async () => {
    seedGroqKey('gsk_bad_key');
    fetchMock.mockResolvedValue(makeResponse(401, { error: { message: 'Invalid API Key' } }));

    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('groq_auth_failed');
    }
  });

  it('returns groq_auth_failed when Groq rejects the key with 403', async () => {
    seedGroqKey('gsk_bad_key');
    fetchMock.mockResolvedValue(makeResponse(403, { error: { message: 'Forbidden' } }));

    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('groq_auth_failed');
    }
  });

  it('returns rate_limited when Groq returns 429', async () => {
    seedGroqKey('gsk_test_key');
    fetchMock.mockResolvedValue(makeResponse(429, { error: { message: 'Rate limit' } }));

    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('rate_limited');
    }
  });

  it('returns groq_unreachable on network error', async () => {
    seedGroqKey('gsk_test_key');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('groq_unreachable');
    }
  });

  it('returns timeout on timeout', async () => {
    seedGroqKey('gsk_test_key');
    const timeoutError = new Error('The operation was aborted');
    timeoutError.name = 'TimeoutError';
    fetchMock.mockRejectedValue(timeoutError);

    const result = await direct.testGroqConnection();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('timeout');
    }
  });

  it('explains a local 401 without claiming a missing key was rejected', async () => {
    localData[SETTINGS_KEY] = {
      aiProvider: 'local', aiModel: 'local-model',
      providerBaseUrl: 'http://127.0.0.1:11434/v1',
      providerApiKey: 'hosted-secret', localApiKey: '',
    };
    fetchMock.mockResolvedValue(makeResponse(401, {error: {message: 'secret response'}}));

    const result = await direct.testGroqConnection();
    expect(result).toMatchObject({
      ok: false,
      error: {code: 'provider_auth_failed', message: expect.stringContaining('without a key')},
    });
    expect(JSON.stringify(result)).not.toContain('hosted-secret');
    expect(JSON.stringify(result)).not.toContain('secret response');
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:11434/v1/chat/completions',
      expect.objectContaining({headers: {'Content-Type': 'application/json'}}));
  });

  it('identifies Ollama origin denial on the chat route', async () => {
    localData[SETTINGS_KEY] = {
      aiProvider: 'local', aiModel: 'qwen3.5:4b',
      providerBaseUrl: 'http://127.0.0.1:11434/v1', localApiKey: '',
    };
    fetchMock.mockResolvedValue(makeResponse(403, {error: {message: 'forbidden origin'}}));

    const result = await direct.testGroqConnection();
    expect(result).toMatchObject({
      ok: false,
      error: {code: 'provider_auth_failed', message: expect.stringContaining('OLLAMA_ORIGINS')},
    });
    expect(JSON.stringify(result)).not.toContain('forbidden origin');
  });
});
