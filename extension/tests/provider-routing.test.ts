import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerCacheIdentity, resolveAIProviderConfig } from '../src/lib/ai-policy';
import { lookupCacheKey } from '../src/lib/lookup-cache';
import { providerRequestBody, routeProviderCompletion } from '../src/lib/provider-router';
import { normalizeLookup } from '../src/lib/lookup-normalize';

const baseSettings = {
  aiProvider: 'groq' as const,
  aiModel: 'openai/gpt-oss-120b',
  groqApiKey: 'hosted-secret',
  providerApiKey: '',
  providerBaseUrl: '',
};

afterEach(() => vi.unstubAllGlobals());

describe('provider routing', () => {
  it('uses the exact local endpoint without a mandatory key or hosted fallback', async () => {
    const config = resolveAIProviderConfig({
      ...baseSettings, aiProvider: 'local', aiModel: 'local-model',
      providerApiKey: 'hosted-secret', localApiKey: '',
      providerBaseUrl: 'http://127.0.0.1:1234/v1',
    });
    const fetchMock = vi.fn(async () => ({ ok: true } as Response));
    vi.stubGlobal('fetch', fetchMock);
    await routeProviderCompletion({ config, systemPrompt: 'JSON only', userPayload: { word: 'bank' }, schema: {} }, new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:1234/v1/chat/completions');
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(request.headers).toEqual({ 'Content-Type': 'application/json' });
    const body = JSON.parse(String(request.body));
    expect(body.max_tokens).toBe(2048);
    expect(body.response_format).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.stream).toBe(false);
  });

  it('includes the response schema for local providers without structured output support', () => {
    const config = resolveAIProviderConfig({
      ...baseSettings,
      aiProvider: 'local',
      aiModel: 'local-model',
      providerBaseUrl: 'http://127.0.0.1:1234/v1',
    });
    const schema = {
      type: 'object',
      required: ['lexical', 'examples'],
      properties: { lexical: { type: 'object' }, examples: { type: 'array' } },
    };
    const body = providerRequestBody({
      config,
      systemPrompt: 'Return JSON only.',
      userPayload: { word: 'bank' },
      schema,
      schemaName: 'lookup',
    });
    const messages = body.messages as Array<{ content: string }>;
    const prompt = messages.map((message) => message.content).join('\n');

    expect(prompt).toContain('lexical');
    expect(prompt).toContain('examples');
    expect(body.response_format).toBeUndefined();
  });

  it('uses only the separately configured local key when one is needed', () => {
    const config = resolveAIProviderConfig({
      ...baseSettings, aiProvider: 'local', aiModel: 'local-model',
      providerApiKey: 'hosted-secret', localApiKey: 'local-secret',
    });
    expect(config.apiKey).toBe('local-secret');
    expect(providerCacheIdentity(config)).not.toContain('local-secret');
  });

  it('applies hosted structured output and reasoning only when supported', () => {
    const groq = resolveAIProviderConfig(baseSettings);
    const body = providerRequestBody({ config: groq, systemPrompt: 'JSON only', userPayload: {}, schema: { type: 'object' } });
    expect(body.response_format).toMatchObject({ type: 'json_schema' });
    expect(body.reasoning_effort).toBe('low');
    expect(body.max_completion_tokens).toBe(2048);
    const hosted = resolveAIProviderConfig({
      ...baseSettings, aiProvider: 'openai', aiModel: 'gpt-test', providerApiKey: 'other-secret',
    });
    const hostedBody = providerRequestBody({ config: hosted, systemPrompt: 'JSON only', userPayload: {}, schema: { type: 'object' } });
    expect(hostedBody.response_format).toMatchObject({ type: 'json_schema' });
    expect(hostedBody.reasoning_effort).toBeUndefined();
  });

  it('isolates endpoint and generation settings without including keys', async () => {
    const config = resolveAIProviderConfig(baseSettings);
    const identity = providerCacheIdentity(config);
    expect(identity).not.toContain('hosted-secret');
    const base = {
      word: 'bank', sentence: 'De bank staat hier.', context: '', targetLang: 'en',
      sourceHint: 'nl', provider: config.provider, model: config.model,
      contextShared: true, task: 'full' as const,
      endpointIdentity: identity, generationSettings: 'lookup:2048-3072:low',
    };
    const first = await lookupCacheKey(base);
    expect(first).not.toContain('hosted-secret');
    expect(await lookupCacheKey({ ...base, endpointIdentity: 'different-endpoint' })).not.toBe(first);
    expect(await lookupCacheKey({ ...base, generationSettings: 'lookup:4096:low' })).not.toBe(first);
  });

  it('keeps canonical sense separate from modifier translation across providers', () => {
    const raw = {
      source_language: 'nl',
      lexical: { lemma: 'fortuinlijk', unit: 'fortuinlijk', unit_kind: 'word',
        part_of_speech: 'adjective', definition: 'fortunate', equivalents: ['fortunate'], candidate_id: null },
      entry: { cefr: 'B2', conjugation: [], collocations: [], synonyms: [] },
      examples: Array.from({ length: 5 }, (_, i) => ({
        sentence: `Minder fortuinlijke leerling ${i} krijgt steun.`,
        translation: `Less fortunate student ${i} gets support.`,
      })),
    };
    const result = normalizeLookup(raw, 'fortuinlijke');
    expect(result.lexical?.equivalents).toEqual(['fortunate']);
    expect(result.examples[0]?.translation).toContain('Less fortunate');
    expect(() => normalizeLookup({ ...raw, lexical: { ...raw.lexical, unit: 'leerling' } }, 'fortuinlijke')).toThrow();
  });
});
