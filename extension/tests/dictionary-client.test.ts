import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DictionaryClient } from '../src/lib/dictionary-client';

type WiktionaryPage = Record<string, unknown[]>;

// Minimal Response-shaped object matching what DictionaryClient consumes.
function makeWiktionaryResponse(
  status: number,
  payload: unknown,
): Response {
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

describe('DictionaryClient', () => {
  let client: DictionaryClient;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    client = new DictionaryClient();
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    client.clearCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns candidates built from a Wiktionary page', async () => {
    fetchMock.mockResolvedValue(
      makeWiktionaryResponse(200, {
        nl: [
          { partOfSpeech: 'noun', definitions: [{ definition: 'sofa' }] },
          { partOfSpeech: 'noun', definitions: [{ definition: 'couch' }] },
        ],
      }),
    );

    const candidates = await client.fetchCandidates('bank', {
      sourceLanguage: 'nl',
    });

    expect(candidates.length).toBeGreaterThan(0);
    const sofa = candidates.find((c) => c.definition === 'sofa');
    expect(sofa).toMatchObject({
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
      source: 'wiktionary',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('orders hint-language candidates first', async () => {
    fetchMock.mockResolvedValue(
      makeWiktionaryResponse(200, {
        nl: [{ partOfSpeech: 'noun', definitions: [{ definition: 'sofa' }] }],
        en: [{ partOfSpeech: 'noun', definitions: [{ definition: 'river bank' }] }],
      }),
    );

    const candidates = await client.fetchCandidates('bank', {
      sourceLanguage: 'en',
    });

    expect(candidates[0].sourceLanguage).toBe('en');
    expect(candidates.some((c) => c.sourceLanguage === 'nl')).toBe(true);
  });

  it('treats a missing page (404) as empty evidence', async () => {
    fetchMock.mockResolvedValue(makeWiktionaryResponse(404, {}));

    const candidates = await client.fetchCandidates('nonexistent-word-xyz');
    expect(candidates).toEqual([]);
  });

  it('treats a network failure as empty evidence, not a thrown error', async () => {
    fetchMock.mockRejectedValue(new TypeError('network down'));

    // Should not throw.
    const candidates = await client.fetchCandidates('bank');
    expect(candidates).toEqual([]);
  });

  it('treats a non-2xx response as empty evidence', async () => {
    fetchMock.mockResolvedValue(makeWiktionaryResponse(500, {}));

    const candidates = await client.fetchCandidates('bank');
    expect(candidates).toEqual([]);
  });

  it('caches positive results so a repeated title is not refetched', async () => {
    fetchMock.mockResolvedValue(
      makeWiktionaryResponse(200, {
        nl: [{ partOfSpeech: 'noun', definitions: [{ definition: 'sofa' }] }],
      }),
    );

    await client.fetchCandidates('bank');
    await client.fetchCandidates('bank');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes an abort signal through to fetch', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValue(
      makeWiktionaryResponse(200, {
        nl: [{ partOfSpeech: 'noun', definitions: [{ definition: 'sofa' }] }],
      }),
    );

    await client.fetchCandidates('bank', { signal: controller.signal });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.signal).toBeTruthy();
    expect(typeof (init?.signal as AbortSignal)?.aborted).toBe('boolean');
  });

  it('respects the budget by not fetching when none remains', async () => {
    // budgetMs of 0 means the deadline is already passed before fetching.
    const candidates = await client.fetchCandidates('bank', { budgetMs: 0 });
    expect(candidates).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not fetch when the abort signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const candidates = await client.fetchCandidates('bank', { signal: controller.signal });
    expect(candidates).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('handles out-of-range numeric HTML entities gracefully', async () => {
    fetchMock.mockResolvedValue(
      makeWiktionaryResponse(200, {
        nl: [
          { partOfSpeech: 'noun', definitions: [{ definition: 'test &#99999999; entity' }] },
          { partOfSpeech: 'noun', definitions: [{ definition: 'test &#x110000; hex entity' }] },
          { partOfSpeech: 'noun', definitions: [{ definition: 'test &#65; valid entity' }] },
        ],
      }),
    );

    const candidates = await client.fetchCandidates('bank');
    expect(candidates.length).toBeGreaterThan(0);
    // Valid entity should be decoded, invalid ones should be left as-is
    const validCandidate = candidates.find((c) => c.definition.includes('A'));
    expect(validCandidate).toBeDefined();
  });
});
