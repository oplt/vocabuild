import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    DEFAULT_BASE_URL,
    REQUEST_TIMEOUT_MS,
    checkHealth,
    isLookupResult,
    isValidBackendUrl,
    lookupWord,
    normalizeBaseUrl,
} from '../src/lib/api';
import {
    EXERCISE_TYPES,
    answerMatches,
    collectEncounteredWords,
    findTermMatch,
    generateExercises,
    normalizeAnswer,
    type ExerciseWord,
} from '../src/lib/exercises';
import type { LookupRequestPayload, LookupResult } from '../src/lib/types';

const lookupRequest: LookupRequestPayload = {
    word: 'gezellig',
    sentence: 'Het was gezellig.',
    context: 'Het was gezellig.',
    target_lang: 'nl',
};

const lookupResult: LookupResult = {
    word: 'gezellig',
    language: 'nl',
    meanings: [
        {
            part_of_speech: 'adjective',
            definition: 'cosy',
            source: 'test',
        },
    ],
    examples: [
        {
            sentence: 'Het was gezellig.',
            translation: 'Het was cosy.',
        },
    ],
};

type MockResponseOptions = {
    headers?: Record<string, string>;
    json?: () => Promise<unknown>;
};

function makeResponse(status: number, payload: unknown, options: MockResponseOptions = {}): Response {
    const headers = new Map(
        Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    );

    return {
        ok: status >= 200 && status < 300,
        status,
        headers: {
            get: (name: string) => headers.get(name.toLowerCase()) ?? null,
        },
        json: options.json ?? (() => Promise.resolve(payload)),
    } as unknown as Response;
}

function exerciseWord(term: string, translation: string, sentence: string): ExerciseWord {
    return {
        term,
        translation,
        definition: `Definition of ${term}`,
        example: sentence,
        examples: [{ sentence, translation: `${sentence} translation` }],
        language: 'nl',
        source: 'vocabulary',
    };
}

function makeLimitWords(count: number): ExerciseWord[] {
    return Array.from({ length: count }, (_, index) => {
        const term = `verb${index}en`;
        return exerciseWord(term, `meaning ${index}`, `Ik verb${index} vandaag.`);
    });
}

describe('API client', () => {
    const fetchMock = vi.fn<typeof fetch>();

    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    function mockAbortableFetch() {
        fetchMock.mockImplementation(
            (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                    const signal = init?.signal;
                    if (!signal) {
                        reject(new Error('Expected an abort signal'));
                        return;
                    }
                    if (signal.aborted) {
                        reject(signal.reason);
                        return;
                    }
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                }),
        );
    }

    describe('backend URL handling', () => {
        it('normalizes schemes, query strings, hashes, and trailing slashes', () => {
            expect(normalizeBaseUrl('  localhost:8000/  ')).toBe('http://localhost:8000');
            expect(normalizeBaseUrl('https://example.test/api/?x=1#top')).toBe(
                'https://example.test/api',
            );
            expect(normalizeBaseUrl('   ')).toBe('');
        });

        it.each([
            ['http://localhost:8000', true],
            ['https://example.test/api', true],
            ['localhost:8000', true],
            ['', false],
            ['   ', false],
            ['not a url', false],
            ['http://example.test:99999', false],
            ['javascript:alert(1)', false],
        ])('validates %s as %s', (raw, expected) => {
            expect(isValidBackendUrl(raw)).toBe(expected);
        });

        it.each(['ftp://example.test', 'ws://example.test'])(
            'rejects unsupported URL scheme %s instead of treating it as a hostname',
            (raw) => {
                expect(isValidBackendUrl(raw)).toBe(false);
            },
        );

        it.each([
            // Invalid hostnames and malformed input are returned unchanged before.
            ['http://', ''],
            ['https://exa mple.test', ''],
            ['http://example.test:99999', ''],
            ['not a url', ''],
            // Unsupported schemes and embedded credentials are rejected.
            ['ftp://example.test', ''],
            ['https://user:secret@example.test', ''],
            ['http://user@example.test/api', ''],
        ])('rejects %s instead of returning it unchanged', (raw, expected) => {
            expect(normalizeBaseUrl(raw)).toBe(expected);
        });

        it.each([
            ['localhost:8000', 'http://localhost:8000'],
            ['  http://localhost:8000/  ', 'http://localhost:8000'],
            ['http://[::1]:8000', 'http://[::1]:8000'],
            ['[::1]:8000', 'http://[::1]:8000'],
            ['https://example.test/api/v1', 'https://example.test/api/v1'],
        ])('normalizes %s to %s', (raw, expected) => {
            expect(normalizeBaseUrl(raw)).toBe(expected);
            expect(isValidBackendUrl(raw)).toBe(true);
        });

        it('rejects an invalid saved URL with a clear error and makes no request', async () => {
            const lookup = await lookupWord('https://user:secret@example.test', lookupRequest);
            const health = await checkHealth('ftp://example.test');

            expect(lookup).toEqual({
                ok: false,
                error: {
                    code: 'invalid_request',
                    message: 'Invalid backend URL. Check settings.',
                },
            });
            expect(health).toEqual(lookup);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    it('posts a lookup to the normalized endpoint and returns a validated result', async () => {
        const signal = new AbortController().signal;
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
        fetchMock.mockResolvedValue(makeResponse(200, lookupResult));

        const result = await lookupWord(' https://example.test/api/?x=1#top ', lookupRequest);

        expect(result).toEqual({ ok: true, data: lookupResult });
        expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('https://example.test/api/lookup');
        expect(init).toMatchObject({ method: 'POST', cache: 'no-store', signal });
        expect(init?.headers).toMatchObject({
            'Content-Type': 'application/json',
            Accept: 'application/json',
        });
        expect(JSON.parse(String(init?.body))).toEqual(lookupRequest);
    });

    it('maps frontend example count to the backend contract', async () => {
        fetchMock.mockResolvedValue(makeResponse(200, lookupResult));

        await lookupWord('http://localhost:8000', {
            ...lookupRequest,
            exampleCount: 2,
            sourceLanguageHint: 'nl',
        });

        expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
            ...lookupRequest,
            example_count: 2,
        });
    });

    it('uses the default backend for a blank health-check URL', async () => {
        fetchMock.mockResolvedValue(
            makeResponse(200, { status: 'ok', groq_configured: true, model: 'test-model' }),
        );

        const result = await checkHealth('   ');

        expect(fetchMock.mock.calls[0]?.[0]).toBe(`${DEFAULT_BASE_URL}/health`);
        expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'GET' });
        expect(result).toMatchObject({
            ok: true,
            status: 'ok',
            groq_configured: true,
            model: 'test-model',
        });
    });

    it('maps rate limits, backend messages, and Retry-After', async () => {
        fetchMock.mockResolvedValue(
            makeResponse(
                429,
                { detail: { code: 'rate_limited', message: '  Slow down  ' } },
                { headers: { 'Retry-After': '7' } },
            ),
        );

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({
            ok: false,
            error: {
                code: 'rate_limited',
                message: 'Slow down',
                status: 429,
                retryAfterSeconds: 7,
            },
        });
    });

    it('maps validation and missing-endpoint responses', async () => {
        fetchMock.mockResolvedValueOnce(makeResponse(422, { detail: [{ msg: 'word is required' }] }));
        const invalid = await lookupWord('http://localhost:8000', lookupRequest);
        expect(invalid).toMatchObject({
            ok: false,
            error: { code: 'invalid_request', message: 'word is required', status: 422 },
        });

        fetchMock.mockResolvedValueOnce(makeResponse(404, { detail: 'No such endpoint' }));
        const missing = await lookupWord('http://localhost:8000', lookupRequest);
        expect(missing).toMatchObject({
            ok: false,
            error: { code: 'not_found', message: 'No such endpoint', status: 404 },
        });
    });

    it('preserves a specific backend error code on an HTTP failure', async () => {
        fetchMock.mockResolvedValue(
            makeResponse(503, { detail: { code: 'groq_unreachable', message: 'Groq unavailable' } }),
        );

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({
            ok: false,
            error: { code: 'groq_unreachable', message: 'Groq unavailable', status: 503 },
        });
    });

    it('turns network failures into a structured offline result', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({ ok: false, error: { code: 'backend_offline' } });
    });

    it('handles malformed error bodies without throwing', async () => {
        fetchMock.mockResolvedValue(
            makeResponse(500, null, {
                json: () => Promise.reject(new SyntaxError('Invalid JSON')),
            }),
        );

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({ ok: false, error: { code: 'unknown', status: 500 } });
    });

    it('rejects malformed successful lookup responses as bad_response', async () => {
        fetchMock.mockResolvedValue(
            makeResponse(200, null, {
                json: () => Promise.reject(new SyntaxError('Invalid JSON')),
            }),
        );

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({
            ok: false,
            error: { code: 'bad_response', status: 200 },
        });
    });

    it.each([
        { label: 'empty examples', payload: { ...lookupResult, examples: [] } },
        {
            label: 'blank examples',
            payload: { ...lookupResult, examples: [{ sentence: ' ', translation: 'translation' }] },
        },
        { label: 'invalid optional entries', payload: { ...lookupResult, entry: { definition: 42 } } },
    ])('returns bad_response for $label', async ({ payload }) => {
        fetchMock.mockResolvedValue(makeResponse(200, payload));

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({
            ok: false,
            error: { code: 'bad_response', status: 200 },
        });
    });

    it('rejects malformed health responses', async () => {
        fetchMock.mockResolvedValue(makeResponse(200, { status: 42 }));

        const result = await checkHealth('http://localhost:8000');

        expect(result).toMatchObject({
            ok: false,
            error: { code: 'bad_response', status: 200 },
        });
    });

    it('exposes the runtime lookup guard for valid and invalid shapes', () => {
        expect(isLookupResult(lookupResult)).toBe(true);
        expect(
            isLookupResult({
                ...lookupResult,
                examples: [{ sentence: 'Bonjour', translation: 'Hello' }],
            })
        ).toBe(true);
        expect(
            isLookupResult({
                ...lookupResult,
                examples: [{ sentence: 'Bonjour', translation: 'Hello', label: 123 }],
            })
        ).toBe(false);
        expect(
            isLookupResult({
                ...lookupResult,
                examples: [{ sentence: 'Bonjour', translation: 'Hello', label: { text: 'formal' } }],
            })
        ).toBe(false);
        expect(isLookupResult({ ...lookupResult, examples: [] })).toBe(false);
        expect(isLookupResult(null)).toBe(false);
    });

    it('maps a timeout rejection to timeout and supplies the configured signal', async () => {
        const controller = new AbortController();
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
        mockAbortableFetch();

        const pending = lookupWord('http://localhost:8000', lookupRequest);
        controller.abort(new DOMException('Timed out', 'TimeoutError'));
        const result = await pending;

        expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
        expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
        expect(result).toMatchObject({ ok: false, error: { code: 'timeout' } });
    });

    it('turns an aborted fetch into a structured result instead of throwing', async () => {
        const controller = new AbortController();
        vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
        mockAbortableFetch();

        const pending = lookupWord('http://localhost:8000', lookupRequest);
        controller.abort(new DOMException('Cancelled', 'AbortError'));
        const result = await pending;

        expect(result).toMatchObject({ ok: false, error: { code: 'backend_offline' } });
    });

    it('reports a timeout while reading the response body', async () => {
        fetchMock.mockResolvedValue(
            makeResponse(200, lookupResult, {
                json: () => Promise.reject(new DOMException('Body timed out', 'TimeoutError')),
            }),
        );

        const result = await lookupWord('http://localhost:8000', lookupRequest);

        expect(result).toMatchObject({ ok: false, error: { code: 'timeout' } });
    });
});

describe('exercise generation', () => {
    const words = [
        exerciseWord('gezellig', 'cosy', 'Het was gezellig.'),
        exerciseWord('verwachten', 'to expect', 'We verwachten veel bezoekers.'),
        exerciseWord('werken', 'to work', 'Ik werk aan een project.'),
    ];

    it('builds each exercise type from the supplied words', () => {
        const map = generateExercises(words);

        expect(map['translation-recall']).toHaveLength(3);
        expect(map['translation-recall'][0]).toMatchObject({
            direction: 'term-to-translation',
            answer: 'cosy',
        });
        expect(map['translation-recall'][1]).toMatchObject({
            direction: 'translation-to-term',
            answer: 'verwachten',
        });
        expect(map['sentence-completion'][0]).toMatchObject({
            term: 'gezellig',
            answer: 'gezellig',
            before: 'Het was ',
            after: '.',
            fullSentence: 'Het was gezellig.',
        });
        expect(map['listening-spelling'][0]).toMatchObject({ answer: 'gezellig' });
        expect(map['free-writing']).toHaveLength(3);

        const puzzle = map['synonym-matching'][0]!;
        expect(puzzle.pairs).toHaveLength(3);
        expect(puzzle.rightColumn).toHaveLength(3);
        expect(puzzle.rightColumn.map((item) => item.id)).toEqual(
            expect.arrayContaining(puzzle.pairs.map((item) => item.id)),
        );

        const inflection = map['grammatical-inflection'][0]!;
        expect(inflection).toMatchObject({ lemma: 'werken', answer: 'werk' });
        expect(inflection.options[inflection.correctIndex]).toBe('werk');
    });

    it('returns empty results for empty words, empty history, and no requested types', () => {
        expect(collectEncounteredWords([], [])).toEqual([]);

        const noWords = generateExercises([]);
        const noTypes = generateExercises(words, []);
        for (const type of EXERCISE_TYPES) {
            expect(noWords[type]).toEqual([]);
            expect(noTypes[type]).toEqual([]);
        }
    });

    it('generates only the requested exercise types', () => {
        const map = generateExercises(words, ['free-writing']);

        expect(map['free-writing']).toHaveLength(3);
        for (const type of EXERCISE_TYPES) {
            if (type !== 'free-writing') expect(map[type]).toEqual([]);
        }
    });

    it('is deterministic and enforces the per-type limits', () => {
        const manyWords = makeLimitWords(14);
        const first = generateExercises(manyWords);
        const second = generateExercises(manyWords);

        expect(second).toEqual(first);
        expect(first['translation-recall']).toHaveLength(10);
        expect(first['sentence-completion']).toHaveLength(10);
        expect(first['listening-spelling']).toHaveLength(10);
        expect(first['synonym-matching']).toHaveLength(3);
        expect(first['grammatical-inflection']).toHaveLength(10);
        expect(first['free-writing']).toHaveLength(6);
    });
});

describe('exercise matching and scoring', () => {
    it('accepts exact normalized answers and alternative translations', () => {
        expect(answerMatches('Café, tea', 'cafe')).toBe(true);
        expect(answerMatches('cosy, convivial', '  CONVIVIAL!  ')).toBe(true);
        expect(answerMatches('to expect', 'expect')).toBe(true);
    });

    it('rejects empty, punctuation-only, and unrelated answers', () => {
        expect(answerMatches('', '')).toBe(false);
        expect(answerMatches('cat', '   ')).toBe(false);
        expect(answerMatches('cat', '!!!')).toBe(false);
        expect(answerMatches('cat', 'dog')).toBe(false);
    });

    it.each([
        { expected: 'cat', actual: 'catalog' },
        { expected: 'catalog', actual: 'cat' },
    ])('does not accept arbitrary substring $actual for expected $expected', ({ expected, actual }) => {
        expect(answerMatches(expected, actual)).toBe(false);
    });

    it('normalizes Unicode diacritics while preserving Unicode letters', () => {
        expect(normalizeAnswer('  Café, déjà vu!  ')).toBe('cafe deja vu');
        expect(answerMatches('café', 'CAFE')).toBe(true);
        expect(answerMatches('猫', '猫')).toBe(true);
        expect(answerMatches('猫', '猫猫')).toBe(false);
    });

    it('returns offsets for exact whole-word matches', () => {
        expect(findTermMatch('The CAT sat.', 'cat')).toEqual({
            start: 4,
            end: 7,
            matched: 'CAT',
        });
    });

    it('accepts supported inflections', () => {
        expect(findTermMatch('The cats sat.', 'cat')).toMatchObject({ matched: 'cats' });
    });

    it('does not match an arbitrary substring as a term', () => {
        expect(findTermMatch('catalog', 'cat')).toBeNull();
    });

    it('returns null for empty term and text inputs', () => {
        expect(findTermMatch('cat', '')).toBeNull();
        expect(findTermMatch('cat', '   ')).toBeNull();
        expect(findTermMatch('', 'cat')).toBeNull();
    });

    it('matches Unicode terms exactly', () => {
        expect(findTermMatch('CAFÉ au lait', 'café')).toMatchObject({ matched: 'CAFÉ' });
    });
});
