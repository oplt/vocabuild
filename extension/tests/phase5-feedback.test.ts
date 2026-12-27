import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { evaluateWriting } from '../src/lib/writing-feedback';

const fetchMock = vi.fn<typeof fetch>();

function feedbackResponse(): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: () => Promise.resolve({
      choices: [{
        message: {
          content: JSON.stringify({
            verdict: 'correct',
            feedback: 'Good sentence.',
            correctedSentence: 'The cat sat down.',
            suggestions: [],
            targetWordUsed: true,
          }),
        },
      }],
    }),
  } as unknown as Response;
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    'vocabuild:settings',
    JSON.stringify({ aiProvider: 'groq', aiModel: 'openai/gpt-oss-120b', groqApiKey: 'gsk_test' }),
  );
  vi.stubGlobal('chrome', undefined);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => Promise.resolve(feedbackResponse()));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('Phase 5 writing feedback cache', () => {
  it('reuses feedback for the same normalized sentence and lexical sense', async () => {
    const input = {
      sentence: '  The cat sat down.  ',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
      senseId: 'cat-feline',
    };

    const first = await evaluateWriting(input);
    const second = await evaluateWriting({ ...input, sentence: 'The cat sat down.' });

    expect(first.source).toBe('ai');
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not collapse punctuation, wording, or lexical-sense changes', async () => {
    const input = { term: 'cat', meaning: 'feline', language: 'en', senseId: 'cat-feline' };
    await evaluateWriting({ ...input, sentence: 'The cat sat down.' });
    await evaluateWriting({ ...input, sentence: 'The cat sat down!' });
    await evaluateWriting({ ...input, sentence: 'The cat ran down.' });
    await evaluateWriting({ ...input, sentence: 'The cat sat down.', meaning: 'domestic cat' });

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('uses the selected model in the feedback cache identity', async () => {
    const input = { sentence: 'The cat sat down.', term: 'cat', meaning: 'feline', language: 'en' };
    await evaluateWriting(input);
    window.localStorage.setItem(
      'vocabuild:settings',
      JSON.stringify({ aiProvider: 'groq', aiModel: 'openai/gpt-oss-20b', groqApiKey: 'gsk_test' }),
    );
    await evaluateWriting(input);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body.model).toBe('openai/gpt-oss-20b');
  });
});
