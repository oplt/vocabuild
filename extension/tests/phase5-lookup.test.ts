import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/dictionary-client', () => ({
  dictionaryClient: { fetchCandidates: vi.fn(async () => []) },
}));

import type { LookupRequestPayload } from '../src/lib/types';
import { lookupDirect, lookupMoreExamplesDirect, testGroqConnection } from '../src/lib/direct';
import { normalizeLookup } from '../src/lib/lookup-normalize';

const fetchMock = vi.fn<typeof fetch>();

function request(overrides: Partial<LookupRequestPayload> = {}): LookupRequestPayload {
  return {
    word: 'gezellig',
    sentence: 'Het was gezellig.',
    context: 'Een gezellige avond.',
    target_lang: 'nl',
    ...overrides,
  };
}

function content(count: number) {
  return {
    source_language: 'nl',
    lexical: {
      lemma: 'gezellig',
      unit: 'gezellig',
      unit_kind: 'word',
      part_of_speech: 'adjective',
      definition: 'cosy',
      equivalents: ['cosy'],
      candidate_id: null,
    },
    sense_note: '',
    entry: {
      cefr: 'B2',
      mood: '',
      transitivity: '',
      register: '',
      conjugation: [],
      collocations: [],
      synonyms: [],
    },
    examples: Array.from({ length: count }, (_, index) => ({
      sentence: `Sentence ${index + 1}`,
      translation: `Translation ${index + 1}`,
    })),
  };
}

function verbContent(count: number) {
  const value = content(count);
  const tenses = ['present', 'past', 'present perfect', 'past perfect', 'future'];
  return {
    ...value,
    lexical: { ...value.lexical, lemma: 'gaan', unit: 'gaan', part_of_speech: 'verb' },
    entry: {
      ...value.entry,
      verb_forms: [{ label: 'present', form: 'ga' }, { label: 'past', form: 'ging' }],
    },
    examples: value.examples.map((example, index) => ({
      ...example,
      sentence: `Verb sentence ${index + 1}`,
      translation: `Verb translation ${index + 1}`,
      tense: tenses[index] ?? 'other',
    })),
  };
}

function response(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: () => Promise.resolve(payload),
  } as unknown as Response;
}

function groq(contentValue: unknown): Response {
  return response({ choices: [{ message: { content: JSON.stringify(contentValue) } }] });
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    'vocabuild:settings',
    JSON.stringify({
      aiProvider: 'groq',
      aiModel: 'openai/gpt-oss-20b',
      groqApiKey: 'gsk_test',
      translationLanguage: 'nl',
    }),
  );
  vi.stubGlobal('chrome', undefined);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('Phase 5 lookup policy', () => {
  it('keeps five examples by default and honors the selected Groq model', async () => {
    fetchMock.mockResolvedValue(groq(content(5)));
    const result = await lookupDirect(request());

    expect(result.ok).toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.model).toBe('openai/gpt-oss-20b');
    expect(JSON.parse(body.messages[1].content).example_count).toBe(5);
  });

  it('returns two examples only when fast mode is explicitly requested', async () => {
    fetchMock.mockResolvedValue(groq(content(2)));
    const result = await lookupDirect(request({ exampleCount: 2 }));

    expect(result).toMatchObject({ ok: true, data: { examples: { length: 2 } } });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(JSON.parse(body.messages[1].content).example_count).toBe(2);
  });

  it('does not route an unsupported selected provider to Groq', async () => {
    window.localStorage.setItem(
      'vocabuild:settings',
      JSON.stringify({ aiProvider: 'anthropic', groqApiKey: 'gsk_test', aiModel: 'claude-test' }),
    );

    const result = await lookupDirect(request());

    expect(result).toMatchObject({ ok: false, error: { code: 'provider_unsupported' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tests generation through the selected model route', async () => {
    fetchMock.mockResolvedValue(groq('OK'));
    const result = await testGroqConnection();

    expect(result).toMatchObject({
      ok: true,
      model: 'openai/gpt-oss-20b',
      generationValidated: true,
    });
  });

  it('generates only the three additional examples for a fast lookup', async () => {
    const base = normalizeLookup(content(2), 'gezellig', [], 2);
    fetchMock.mockResolvedValue(
      groq({
        examples: Array.from({ length: 3 }, (_, index) => ({
          sentence: `Additional ${index + 1}`,
          translation: `Extra translation ${index + 1}`,
        })),
      }),
    );

    const result = await lookupMoreExamplesDirect(
      request({ exampleCount: 2, sourceLanguageHint: 'de' }),
      base,
    );

    expect(result).toMatchObject({ ok: true, data: { length: 3 } });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const payload = JSON.parse(body.messages[1].content);
    expect(payload.example_count).toBe(3);
    expect(payload.source_language_hint).toBe('de');
    expect(payload.existing_example_sentences).toEqual(['Sentence 1', 'Sentence 2']);
    expect(body.response_format.json_schema.schema.properties.examples).not.toHaveProperty('minItems');
    const exampleSchema = body.response_format.json_schema.schema.properties.examples.items;
    expect(exampleSchema.required).toEqual(['sentence', 'translation', 'label', 'tense']);
    expect(exampleSchema.properties.label.type).toEqual(['string', 'null']);
    expect(exampleSchema.properties.tense.type).toEqual(['string', 'null']);
  });

  it('rejects an incorrect additional-example count after generation', async () => {
    const base = normalizeLookup(content(2), 'gezellig', [], 2);
    fetchMock.mockResolvedValue(groq({
      examples: [{ sentence: 'Only one.', translation: 'Only one.' }],
    }));

    const result = await lookupMoreExamplesDirect(request({ exampleCount: 2 }), base);

    expect(result).toMatchObject({ ok: false, error: { code: 'generation_failed' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bounds context for lazy additional examples', async () => {
    const base = normalizeLookup(content(2), 'gezellig', [], 2);
    const relevant = 'Het is niet gezellig.';
    const longText = `${'Filler. '.repeat(400)}${relevant} More detail.`;
    fetchMock.mockResolvedValue(
      groq({
        examples: Array.from({ length: 3 }, (_, index) => ({
          sentence: `Additional ${index + 1}`,
          translation: `Extra translation ${index + 1}`,
        })),
      }),
    );

    const result = await lookupMoreExamplesDirect(
      request({ exampleCount: 2, sentence: longText, context: longText }),
      base,
    );

    expect(result.ok).toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const payload = JSON.parse(body.messages[1].content);
    expect(payload.sentence).toBe(relevant);
    expect(payload.context).toBe(relevant);
  });

  it('keeps complementary tense labels in the fast additional-example flow', async () => {
    const base = normalizeLookup(verbContent(2), 'gaan', [], 2);
    fetchMock.mockResolvedValue(
      groq({
        examples: [
          { sentence: 'Present perfect example', translation: 'Present perfect translation', tense: 'present perfect' },
          { sentence: 'Past perfect example', translation: 'Past perfect translation', tense: 'past perfect' },
          { sentence: 'Future example', translation: 'Future translation', tense: 'future' },
        ],
      }),
    );

    const result = await lookupMoreExamplesDirect(
      request({ word: 'gaan', sentence: 'Ik ga naar huis.', exampleCount: 2 }),
      base,
    );

    expect(result).toMatchObject({
      ok: true,
      data: [
        { tense: 'present perfect' },
        { tense: 'past perfect' },
        { tense: 'future' },
      ],
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages[0].content).toContain('different tenses');
    const payload = JSON.parse(body.messages[1].content);
    expect(payload.existing_examples).toEqual([
      expect.objectContaining({ tense: 'present' }),
      expect.objectContaining({ tense: 'past' }),
    ]);
  });

  it('keeps the additional-example system prompt stable across lexical types', async () => {
    const verbBase = normalizeLookup(verbContent(2), 'gaan', [], 2);
    const nounBase = normalizeLookup(content(2), 'gezellig', [], 2);
    fetchMock.mockResolvedValue(
      groq({
        examples: Array.from({ length: 3 }, (_, index) => ({
          sentence: `Additional ${index + 1}`,
          translation: `Extra translation ${index + 1}`,
        })),
      }),
    );

    await lookupMoreExamplesDirect(
      request({ word: 'gaan', sentence: 'Ik ga naar huis.', exampleCount: 2 }),
      verbBase,
    );
    await lookupMoreExamplesDirect(request({ exampleCount: 2 }), nounBase);

    const systemPrompts = fetchMock.mock.calls.map((call) => {
      const body = JSON.parse(String(call[1]?.body));
      return body.messages[0].content;
    });
    expect(systemPrompts[0]).toBe(systemPrompts[1]);
    const verbBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const verbPayload = JSON.parse(verbBody.messages[1].content);
    expect(verbPayload.verb_instructions).toContain('present perfect');
  });

  it('accepts Markdown-fenced JSON from a local provider', async () => {
    window.localStorage.setItem(
      'vocabuild:settings',
      JSON.stringify({
        aiProvider: 'local',
        aiModel: 'llama3.2',
        providerBaseUrl: 'http://127.0.0.1:11434/v1',
        translationLanguage: 'nl',
      }),
    );
    const fenced = '```json\n' + JSON.stringify(content(5)) + '\n```';
    fetchMock.mockResolvedValue(
      response({ choices: [{ message: { content: fenced } }] }),
    );

    const result = await lookupDirect(request());

    expect(result).toMatchObject({ ok: true, data: { examples: { length: 5 } } });
  });

  it('accepts Markdown-fenced JSON for additional examples', async () => {
    const base = normalizeLookup(content(2), 'gezellig', [], 2);
    const fenced = '```json\n' + JSON.stringify({
      examples: Array.from({ length: 3 }, (_, index) => ({
        sentence: `Additional ${index + 1}`,
        translation: `Extra translation ${index + 1}`,
      })),
    }) + '\n```';
    fetchMock.mockResolvedValue(
      response({ choices: [{ message: { content: fenced } }] }),
    );

    const result = await lookupMoreExamplesDirect(
      request({ exampleCount: 2 }),
      base,
    );

    expect(result).toMatchObject({ ok: true, data: { length: 3 } });
  });

  it('requests an ISO source-language code when the provider returns a language name', async () => {
    fetchMock
      .mockResolvedValueOnce(groq({ ...content(5), source_language: 'Dutch' }))
      .mockResolvedValueOnce(groq(content(5)));

    const result = await lookupDirect(request());

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    const retryPayload = JSON.parse(retryBody.messages[1].content);
    expect(retryPayload.correction).toContain('source_language');
    expect(retryPayload.correction).toContain('lowercase ISO 639-1');
  });
});
