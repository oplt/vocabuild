import { describe, expect, it } from 'vitest';

import {
  AIConfigError,
  DEFAULT_GROQ_MODEL,
  normalizeFeedbackSentence,
  parseRetryAfter,
  resolveAIProviderConfig,
} from '../src/lib/ai-policy';

const baseSettings = {
  aiProvider: 'groq' as const,
  aiModel: DEFAULT_GROQ_MODEL,
  groqApiKey: 'gsk_test',
  providerApiKey: '',
};

describe('AI provider policy', () => {
  it('uses the validated Groq model and key selected in settings', () => {
    expect(
      resolveAIProviderConfig({
        ...baseSettings,
        aiModel: 'openai/gpt-oss-20b',
        groqApiKey: '  gsk_selected  ',
      }),
    ).toMatchObject({
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
      apiKey: 'gsk_selected',
      baseUrl: 'https://api.groq.com/openai/v1',
    });
  });

  it('rejects an unsupported provider instead of silently routing to Groq', () => {
    expect(() =>
      resolveAIProviderConfig({ ...baseSettings, aiProvider: 'anthropic' }),
    ).toThrowError(AIConfigError);
    try {
      resolveAIProviderConfig({ ...baseSettings, aiProvider: 'anthropic' });
    } catch (error) {
      expect(error).toMatchObject({ code: 'provider_unsupported' });
    }
  });

  it('requires the Groq key rather than borrowing another provider key', () => {
    expect(() =>
      resolveAIProviderConfig({ ...baseSettings, groqApiKey: ' ', providerApiKey: 'other' }),
    ).toThrowError(expect.objectContaining({ code: 'not_configured' }));
  });

  it('rejects malformed model identifiers', () => {
    expect(() =>
      resolveAIProviderConfig({ ...baseSettings, aiModel: 'bad model\n' }),
    ).toThrowError(expect.objectContaining({ code: 'invalid_model' }));
  });
});

describe('AI request policy helpers', () => {
  it('parses numeric and HTTP-date Retry-After values', () => {
    const now = Date.parse('2025-01-01T00:00:00.000Z');
    expect(parseRetryAfter('3', now)).toBe(3);
    expect(parseRetryAfter('0.5', now)).toBe(0.5);
    expect(parseRetryAfter(new Date(now + 3000).toUTCString(), now)).toBe(3);
    expect(parseRetryAfter(new Date(now - 1000).toUTCString(), now)).toBe(0);
    expect(parseRetryAfter('not-a-date', now)).toBeUndefined();
    expect(parseRetryAfter('-1', now)).toBeUndefined();
  });

  it('normalizes feedback sentences without erasing meaningful changes', () => {
    expect(normalizeFeedbackSentence('  Hello, world!  ')).toBe('Hello, world!');
    expect(normalizeFeedbackSentence('Hello  world!')).toBe('Hello  world!');
    expect(normalizeFeedbackSentence('hello, world!')).not.toBe('Hello, world!');
  });
});
