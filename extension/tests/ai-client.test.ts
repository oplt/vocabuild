import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AIClient, AIRequestError } from '../src/lib/ai-client';
import type { AIRequestOptions } from '../src/lib/ai-client';
import { aiMetrics } from '../src/lib/ai-metrics';

const config = {
  provider: 'groq' as const,
  model: 'openai/gpt-oss-120b',
  apiKey: 'gsk_test',
  baseUrl: 'https://api.groq.com/openai/v1',
  capabilities: {
    structuredJson: 'schema' as const,
    streaming: false as const,
    reasoning: true,
    tokenLimitParameter: 'max_completion_tokens' as const,
  },
};

function options(overrides: Partial<AIRequestOptions> = {}): AIRequestOptions {
  return {
    task: 'lookup',
    config,
    systemPrompt: 'stable system prefix',
    userPayload: { word: 'bank' },
    schema: { type: 'object' },
    timeoutMs: 1_000,
    queueTimeoutMs: 100,
    maxCompletionTokens: 100,
    ...overrides,
  };
}

function response(content: string, status = 200, headers = new Headers()): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    json: () => Promise.resolve({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  aiMetrics.reset();
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AIClient', () => {
  it('separates in-flight credentials without placing key text in request bodies', async () => {
    const firstResponse = deferred<Response>();
    const secondResponse = deferred<Response>();
    const fetchMock = vi.mocked(fetch)
      .mockReturnValueOnce(firstResponse.promise)
      .mockReturnValueOnce(secondResponse.promise);
    const client = new AIClient();
    const first = client.request(options({ config: { ...config, apiKey: 'key-one' } }));
    const second = client.request(options({ config: { ...config, apiKey: 'key-two' } }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    for (const [, request] of fetchMock.mock.calls) {
      expect(String(request?.body)).not.toContain('key-one');
      expect(String(request?.body)).not.toContain('key-two');
    }
    firstResponse.resolve(response('{"ok":true}'));
    secondResponse.resolve(response('{"ok":true}'));
    await expect(first).resolves.toMatchObject({ content: '{"ok":true}' });
    await expect(second).resolves.toMatchObject({ content: '{"ok":true}' });
  });

  it('coalesces identical requests into one provider call', async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockReturnValue(pending.promise);
    const client = new AIClient();
    const first = client.request(options());
    const second = client.request(options());

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    pending.resolve(response('{"ok":true}'));

    await expect(first).resolves.toMatchObject({ content: '{"ok":true}' });
    await expect(second).resolves.toMatchObject({ content: '{"ok":true}' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(aiMetrics.snapshot().tasks.lookup.providerRequests).toBe(1);
    expect(aiMetrics.snapshot().tasks.lookup.completed).toBe(1);
  });

  it('does not retry invalid credentials', async () => {
    vi.mocked(fetch).mockResolvedValue(response('', 401));
    const client = new AIClient();

    await expect(client.request(options())).rejects.toMatchObject({
      code: 'groq_auth_failed',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not retry HTTP 400 for non-lookup tasks', async () => {
    vi.mocked(fetch).mockResolvedValue(response('', 400));
    const client = new AIClient();

    await expect(
      client.request(options({ task: 'story', retryDelayMs: 0 })),
    ).rejects.toMatchObject({ code: 'generation_failed', status: 400 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a local authentication denial without claiming a key was rejected', async () => {
    vi.mocked(fetch).mockResolvedValue(response('', 401));
    const client = new AIClient();
    await expect(client.request(options({config: {
      ...config, provider: 'local', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1',
      capabilities: {...config.capabilities, structuredJson: 'none', reasoning: false, tokenLimitParameter: 'max_tokens'},
    }}))).rejects.toMatchObject({
      code: 'provider_auth_failed',
      message: expect.stringContaining('without a key'),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('explains an opaque local network or CORS failure', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    const client = new AIClient();
    await expect(client.request(options({config: {
      ...config, provider: 'local', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1',
      capabilities: {...config.capabilities, structuredJson: 'none', reasoning: false, tokenLimitParameter: 'max_tokens'},
    }}))).rejects.toMatchObject({
      code: 'provider_unreachable',
      message: expect.stringContaining('OLLAMA_ORIGINS'),
    });
  });

  it('honors a numeric Retry-After header with one bounded retry', async () => {
    const headers = new Headers({ 'Retry-After': '0' });
    vi.mocked(fetch)
      .mockResolvedValueOnce(response('', 429, headers))
      .mockResolvedValueOnce(response('{"ok":true}'));
    const client = new AIClient();

    await expect(client.request(options())).resolves.toMatchObject({
      content: '{"ok":true}',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(aiMetrics.snapshot().tasks.lookup.providerRequests).toBe(2);
    expect(aiMetrics.snapshot().tasks.lookup.retries).toBe(1);
  });

  it('retries an HTTP 400 response once and honors Retry-After', async () => {
    const headers = new Headers({ 'Retry-After': '0' });
    vi.mocked(fetch)
      .mockResolvedValueOnce(response('', 400, headers))
      .mockResolvedValueOnce(response('{"ok":true}'));
    const client = new AIClient();

    await expect(client.request(options())).resolves.toMatchObject({
      content: '{"ok":true}',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(aiMetrics.snapshot().tasks.lookup.retries).toBe(1);
  });

  it('stops retrying HTTP 400 at the configured limit', async () => {
    vi.mocked(fetch).mockResolvedValue(response('', 400));
    const client = new AIClient();

    await expect(
      client.request(options({ maxRetries: 2, retryDelayMs: 0 })),
    ).rejects.toMatchObject({ code: 'generation_failed', status: 400 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('waits with exponential backoff between HTTP 400 retries', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch)
      .mockResolvedValueOnce(response('', 400))
      .mockResolvedValueOnce(response('', 400))
      .mockResolvedValueOnce(response('{"ok":true}'));
    const client = new AIClient();
    const request = client.request(
      options({ maxRetries: 2, retryDelayMs: 100 }),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(199);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);

    await expect(request).resolves.toMatchObject({ content: '{"ok":true}' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('cancels a queued request without starting its provider call', async () => {
    const firstResponse = deferred<Response>();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockReturnValue(firstResponse.promise);
    const client = new AIClient({ maxConcurrent: 1, maxBackgroundConcurrent: 1 });
    const first = client.request(options({ task: 'story', priority: 'background' }));
    const controller = new AbortController();
    const queued = client.request(
      options({ task: 'lookup', priority: 'interactive', signal: controller.signal }),
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(queued).rejects.toMatchObject({ code: 'unknown' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    firstResponse.resolve(response('{"ok":true}'));
    await expect(first).resolves.toBeDefined();
  });

  it('reserves a scheduler slot for interactive work ahead of queued stories', async () => {
    const pending: Array<{ resolve: (value: Response) => void }> = [];
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => pending.push({ resolve })),
    );
    const client = new AIClient({ maxConcurrent: 2, maxBackgroundConcurrent: 1 });
    const firstStory = client.request(
      options({ task: 'story', priority: 'background', userPayload: { id: 1 }, queueTimeoutMs: 5_000 }),
    );
    const queuedStory = client.request(
      options({ task: 'story', priority: 'background', userPayload: { id: 2 }, queueTimeoutMs: 5_000 }),
    );
    const interactive = client.request(
      options({ task: 'lookup', priority: 'interactive', userPayload: { id: 3 }, queueTimeoutMs: 5_000 }),
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const ids = fetchMock.mock.calls.map((call) =>
      JSON.parse(JSON.parse(String(call[1]?.body)).messages[1].content).id,
    );
    expect(ids).toEqual([1, 3]);

    // The queued story must wait for the background slot, not take the
    // reserved interactive slot while the first story is still running.
    pending[0]!.resolve(response('{"ok":true}'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    pending.forEach((item) => item.resolve(response('{"ok":true}')));
    await Promise.all([firstStory, queuedStory, interactive]);
  });

  it('records provider usage only when returned by the provider', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.resolve({
        choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 7,
          total_tokens: 19,
          prompt_tokens_details: { cached_tokens: 4 },
          completion_tokens_details: { reasoning_tokens: 3 },
        },
      }),
    } as unknown as Response);
    const client = new AIClient();

    await expect(client.request(options())).resolves.toMatchObject({
      usage: { promptTokens: 12, completionTokens: 7, reasoningTokens: 3, cachedTokens: 4 },
    });
    expect(aiMetrics.snapshot().tasks.lookup).toMatchObject({
      providerRequests: 1, promptTokens: 12, completionTokens: 7, cachedTokens: 4,
    });
  });
});
