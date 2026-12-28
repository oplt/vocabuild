import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stableCandidateId } from '../src/lib/lexical-candidates';
type DirectModule = typeof import('../src/lib/direct');

function makeResponse(status: number, payload: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(
      typeof payload === 'string' ? payload : JSON.stringify(payload),
    ),
  } as unknown as Response;
}

function makeGroqResponse(payload: unknown): Response {
  return makeResponse(200, {
    choices: [{ message: { content: JSON.stringify(payload) } }],
  });
}

const EXAMPLES = [
  { sentence: 'Het was gezellig.', translation: 'It was cosy.' },
  { sentence: 'We zijn gezellig wezen.', translation: 'We were cosy.' },
  { sentence: 'Een gezellige avond.', translation: 'A cosy evening.' },
  { sentence: 'Hij is gezellig.', translation: 'He is cosy.' },
  { sentence: 'Wat gezellig.', translation: 'How cosy.' },
];

function makeGroqPayload(lexical: Record<string, unknown>): unknown {
  return {
    source_language: 'nl',
    lexical: {
      lemma: 'gezellig',
      unit: 'gezellig',
      unit_kind: 'word',
      part_of_speech: 'adjective',
      definition: 'cosy',
      equivalents: ['cosy', 'pleasant'],
      candidate_id: null,
      ...lexical,
    },
    sense_note: 'contextual sense',
    entry: {
      cefr: 'B1',
      mood: '',
      transitivity: '',
      register: 'neutral',
      conjugation: [],
      collocations: [],
      synonyms: [],
    },
    examples: EXAMPLES,
  };
}

let localData: Record<string, unknown>;
let direct: DirectModule;
const fetchMock = vi.fn<typeof fetch>();

function seedKeys(groq = 'gsk_test', google = 'gsk_google') {
  localData['vocabuild:settings'] = {
    groqApiKey: groq,
    googleApiKey: google,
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
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[] | null) => {
          if (keys === null) return { ...localData };
          const requested = Array.isArray(keys) ? keys : [keys];
          const result: Record<string, unknown> = {};
          for (const key of requested) {
            if (Object.prototype.hasOwnProperty.call(localData, key))
              result[key] = localData[key];
          }
          return result;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(localData, items);
        }),
      },
      sync: { get: vi.fn(), set: vi.fn() },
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

const groqCallBody = () => {
  const call = fetchMock.mock.calls.find((c) =>
    String(c[0]).includes('/chat/completions'),
  );
  if (!call) return null;
  const body = JSON.parse(String(call[1]?.body));
  const userContent = body.messages?.[1]?.content;
  return userContent ? JSON.parse(userContent) : body;
};

const groqUserPayload = () => {
  const body = groqCallBody();
  return body ? body.dictionary_candidates : null;
};

describe('lookupDirect dictionary evidence and Google fallback', () => {
  it('passes dictionary candidates to Groq and returns a grounded result', async () => {
    seedKeys();
    const sofaId = stableCandidateId({
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
    });
    fetchMock
      .mockResolvedValueOnce(
        makeResponse(200, {
          nl: [{ partOfSpeech: 'noun', definitions: [{ definition: 'sofa' }] }],
        }),
      )
      .mockResolvedValueOnce(
        makeGroqResponse(makeGroqPayload({
          lemma: 'bank',
          unit: 'bank',
          part_of_speech: 'noun',
          definition: 'sofa',
          equivalents: ['sofa', 'couch'],
          candidate_id: sofaId,
        })),
      );

    const result = await direct.lookupDirect({
      word: 'bank',
      sentence: 'Ik zit op de bank.',
      context: 'op de bank zitten',
      target_lang: 'en',
      sourceLanguageHint: 'nl',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.lexical?.candidateId).toBe(sofaId);
      expect(result.data.lexical?.provenance).toBe('dictionary-grounded');
      expect(result.data.meanings.some((m) => m.source === 'Wiktionary')).toBe(true);
    }

    const body = groqCallBody();
    expect(body).toBeDefined();
    expect(Array.isArray(body.dictionary_candidates)).toBe(true);
    expect(body.dictionary_candidates.length).toBeGreaterThan(0);
    expect(body.dictionary_candidates[0].id).toBe(sofaId);
  });

  it('uses Google Translate only as a fallback when no dictionary candidate is grounded', async () => {
    seedKeys();
    fetchMock
      .mockResolvedValueOnce(makeResponse(404, {})) // no Wiktionary page
      .mockResolvedValueOnce(
        makeGroqResponse(makeGroqPayload({
          lemma: 'bank',
          unit: 'bank',
          part_of_speech: 'noun',
          definition: 'financial institution',
          equivalents: ['bank', 'lender'],
          candidate_id: null,
        })),
      )
      .mockResolvedValueOnce(
        makeResponse(200, {
          data: { translations: [{ translatedText: 'financial institution' }] },
        }),
      );

    const result = await direct.lookupDirect({
      word: 'bank',
      sentence: 'Ik werk bij een bank.',
      context: 'bij een bank',
      target_lang: 'en',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.lexical?.provenance).toBe('ai-generated');
      expect(result.data.meanings.some((m) => m.source === 'Google Translate')).toBe(true);
    }
  });

  it('does not call Google when a dictionary candidate is grounded', async () => {
    seedKeys();
    const sofaId = stableCandidateId({
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
    });
    fetchMock
      .mockResolvedValueOnce(
        makeResponse(200, {
          nl: [{ partOfSpeech: 'noun', definitions: [{ definition: 'sofa' }] }],
        }),
      )
      .mockResolvedValueOnce(
        makeGroqResponse(makeGroqPayload({
          lemma: 'bank',
          unit: 'bank',
          part_of_speech: 'noun',
          definition: 'sofa',
          equivalents: ['sofa'],
          candidate_id: sofaId,
        })),
      );

    const result = await direct.lookupDirect({
      word: 'bank',
      sentence: 'Ik zit op de bank.',
      context: '',
      target_lang: 'en',
    });

    expect(result.ok).toBe(true);
    const googleCalls = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes('translation.googleapis.com'),
    );
    expect(googleCalls).toHaveLength(0);
  });

  it('does not discard the lexical result when Google fails', async () => {
    seedKeys();
    fetchMock
      .mockResolvedValueOnce(makeResponse(404, {}))
      .mockResolvedValueOnce(
        makeGroqResponse(makeGroqPayload({
          lemma: 'rare',
          unit: 'rare',
          part_of_speech: 'adjective',
          definition: 'uncommon',
          equivalents: ['uncommon'],
          candidate_id: null,
        })),
      )
      .mockRejectedValueOnce(new TypeError('google network down'));

    const result = await direct.lookupDirect({
      word: 'rare',
      sentence: 'Dit is zeldzaam.',
      context: '',
      target_lang: 'en',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.lexical?.definition).toBe('uncommon');
      expect(result.data.meanings.some((m) => m.source === 'Google Translate')).toBe(false);
    }
  });

  it('bounds direct provider text to complete relevant sentences', async () => {
    seedKeys('gsk_test', '');
    const relevant = 'This is not a river bank.';
    const longSentence = `${'Filler. '.repeat(400)}${relevant} More detail.`;
    const longContext = `${'Context filler. '.repeat(400)}${relevant} Extra detail.`;
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes('wiktionary')) return makeResponse(404, {});
      return makeGroqResponse(makeGroqPayload({
        lemma: 'bank',
        unit: 'bank',
        part_of_speech: 'noun',
        definition: 'river bank',
        equivalents: ['river bank'],
        candidate_id: null,
      }));
    });

    const result = await direct.lookupDirect({
      word: 'bank',
      sentence: longSentence,
      context: longContext,
      target_lang: 'en',
    });

    expect(result.ok).toBe(true);
    const body = groqCallBody();
    expect(body.sentence).toBe(relevant);
    expect(body.context).toBe(relevant);
  });

  it('retries a transient provider HTTP 400 during word lookup', async () => {
    seedKeys('gsk_test', '');
    fetchMock
      .mockResolvedValueOnce(makeResponse(404, {})) // Wiktionary: no evidence
      .mockResolvedValueOnce(makeResponse(400, {})) // transient provider failure
      .mockResolvedValueOnce(
        makeGroqResponse(makeGroqPayload({
          lemma: 'bank',
          unit: 'bank',
          part_of_speech: 'noun',
          definition: 'financial institution',
          equivalents: ['bank'],
          candidate_id: null,
        })),
      );

    const result = await direct.lookupDirect({
      word: 'bank',
      sentence: 'Ik werk bij een bank.',
      context: '',
      target_lang: 'en',
    });

    expect(result.ok).toBe(true);
    expect(
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes('/chat/completions'),
      ),
    ).toHaveLength(2);
  });

  it('maps Groq errors to structured failures', async () => {
    seedKeys();
    fetchMock
      .mockResolvedValueOnce(makeResponse(200, {})) // Wiktionary: no evidence
      .mockResolvedValueOnce(makeResponse(401, { error: { message: 'bad key' } })); // Groq 401

    const result = await direct.lookupDirect({
      word: 'bank',
      sentence: 'Ik zit op de bank.',
      context: '',
      target_lang: 'en',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('groq_auth_failed');
    }
  });
});
