import {describe, expect, it, vi} from 'vitest';

import {
    buildLookupIdentityKey,
    buildWordIdentityKey,
    createNewWordCard,
    formatInterval,
    gradeWordWithFSRS,
    getWordDueInDays,
    getWordRetrievability,
    isWordDue,
    lookupResultToWord,
    migrateWordCard,
    normalizeWord,
    previewSchedule,
} from '../src/lib/fsrs';
import type {LookupResult} from '../src/lib/types';
import type {Word} from '../src/lib/vocab-data';

const NOW = new Date('2025-01-01T12:00:00.000Z');
const DAY_MS = 86_400_000;

function makeWord(overrides: Partial<Word> = {}): Word {
    return {
        id: 'word-1',
        term: 'word',
        translation: 'word translation',
        partOfSpeech: 'noun',
        example: '',
        status: 'new',
        strength: 0,
        dueInDays: 0,
        lapses: 0,
        source: 'Test',
        tags: [],
        ...overrides,
    };
}

function makeLookupResult(overrides: Partial<LookupResult> = {}): LookupResult {
    return {
        word: '  Nice   Day  ',
        language: 'EN',
        meanings: [
            {
                part_of_speech: 'noun',
                definition: 'a pleasant day',
                source: 'dictionary',
            },
        ],
        examples: [
            {
                sentence: 'Have a nice day.',
                translation: 'Fijne dag.',
            },
        ],
        ...overrides,
    };
}

describe('FSRS card migration and due calculations', () => {
    it('migrates legacy progress without resetting it and is idempotent', () => {
        const legacy = makeWord({
            status: 'mastered',
            strength: 90,
            dueInDays: 5,
            lapses: 2,
        });

        const card = migrateWordCard(legacy, NOW);
        const normalized = normalizeWord(legacy, NOW);

        expect(card).toMatchObject({
            stability: expect.any(Number),
            difficulty: expect.any(Number),
            scheduled_days: 5,
            reps: 2,
            lapses: 2,
            state: 2,
        });
        expect(Date.parse(card.due)).toBe(NOW.getTime() + 5 * DAY_MS);
        expect(normalized.fsrs).toEqual(card);
        expect(normalized.dueInDays).toBe(5);
        expect(normalizeWord(normalized, NOW)).toBe(normalized);
    });

    it('uses legacy due values for due checks and day calculations', () => {
        const future = makeWord({status: 'learning', strength: 50, dueInDays: 2});
        const due = makeWord({status: 'learning', strength: 50, dueInDays: 0});

        expect(isWordDue(future, NOW)).toBe(false);
        expect(getWordDueInDays(future, NOW)).toBe(2);
        expect(isWordDue(due, NOW)).toBe(true);
        expect(getWordDueInDays(due, NOW)).toBe(0);
    });

    it('calculates retrievability from a migrated legacy card instead of reporting zero', () => {
        const legacy = makeWord({
            status: 'mastered',
            strength: 90,
            dueInDays: 5,
        });
        const normalized = normalizeWord(legacy, NOW);

        const actual = getWordRetrievability(legacy, NOW);

        expect(actual).toBeGreaterThan(0);
        expect(actual).toBeLessThanOrEqual(1);
        expect(actual).toBeCloseTo(getWordRetrievability(normalized, NOW), 10);
        expect(getWordRetrievability(makeWord(), NOW)).toBe(0);
    });

    it('repairs missing review timestamps on older serialized cards without resetting them', () => {
        const word = makeWord({
            status: 'mastered',
            strength: 80,
            fsrs: {
                due: new Date(NOW.getTime() + 5 * DAY_MS).toISOString(),
                stability: 10,
                difficulty: 5,
                scheduled_days: 5,
                learning_steps: 0,
                reps: 5,
                lapses: 0,
                state: 2,
            },
        });

        expect(() => getWordRetrievability(word, NOW)).not.toThrow();
        const {updatedWord} = gradeWordWithFSRS(word, 'good', NOW);
        expect(updatedWord.fsrs?.stability).toBeGreaterThan(0);
        expect(updatedWord.fsrs?.last_review).toBe(NOW.toISOString());
    });

    it('grades a migrated legacy card and records a complete review event', () => {
        const legacy = makeWord({
            status: 'learning',
            strength: 50,
            dueInDays: 0,
        });

        const {updatedWord, reviewLog} = gradeWordWithFSRS(legacy, 'good', NOW, 1250);

        expect(updatedWord.fsrs?.last_review).toBe(NOW.toISOString());
        expect(updatedWord.fsrs?.due).toBeDefined();
        expect(reviewLog).toMatchObject({
            wordId: legacy.id,
            rating: 'good',
            reviewedAt: NOW.toISOString(),
            durationMs: 1250,
        });
        expect(Number.isFinite(reviewLog.stability)).toBe(true);
        expect(Number.isFinite(reviewLog.difficulty)).toBe(true);
    });
});

describe('FSRS presentation and lookup conversion', () => {
    it('honors scheduler retention, fuzz, and maximum-interval options', () => {
        const word = makeWord({
            status: 'mastered',
            strength: 80,
            fsrs: {
                due: NOW.toISOString(),
                stability: 10,
                difficulty: 5,
                scheduled_days: 20,
                learning_steps: 0,
                reps: 5,
                lapses: 0,
                state: 2,
                last_review: new Date(NOW.getTime() - 20 * DAY_MS).toISOString(),
            },
        });
        const baseOptions = {enableFuzz: false} as const;
        const uncapped = previewSchedule(word, NOW, {
            ...baseOptions,
            maximumInterval: 36_500,
        });
        const capped = previewSchedule(word, NOW, {
            ...baseOptions,
            maximumInterval: 30,
        });
        const lowerRetention = previewSchedule(word, NOW, {
            ...baseOptions,
            desiredRetention: 0.7,
        });
        const higherRetention = previewSchedule(word, NOW, {
            ...baseOptions,
            desiredRetention: 0.97,
        });

        expect(uncapped.good.days).toBeGreaterThan(30);
        expect(capped.good.days).toBe(30);
        expect(lowerRetention.good.days).not.toBe(higherRetention.good.days);
        expect(
            gradeWordWithFSRS(word, 'good', NOW, undefined, {
                ...baseOptions,
                maximumInterval: 30,
            }).updatedWord.fsrs?.scheduled_days,
        ).toBe(capped.good.days);

        const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
        try {
            const withoutFuzz = previewSchedule(word, NOW, {enableFuzz: false});
            const withFuzz = previewSchedule(word, NOW, {enableFuzz: true});
            expect(withFuzz.good.days).not.toBe(withoutFuzz.good.days);
        } finally {
            random.mockRestore();
        }
    });

    it('formats due intervals at their observable boundaries', () => {
        expect(formatInterval(new Date(NOW.getTime() - 1), NOW)).toBe('<1m');
        expect(formatInterval(new Date(NOW.getTime() + 2 * 60_000), NOW)).toBe('2m');
        expect(formatInterval(new Date(NOW.getTime() + 2 * 3_600_000), NOW)).toBe('2h');
        expect(formatInterval(new Date(NOW.getTime() + 3 * DAY_MS), NOW)).toBe('3d');
        expect(formatInterval(new Date(NOW.getTime() + 60 * DAY_MS), NOW)).toBe('2mo');
        expect(formatInterval(new Date(NOW.getTime() + 400 * DAY_MS), NOW)).toBe('1y');
    });

    it('builds stable identity keys from normalized lookup context', () => {
        expect(
            buildWordIdentityKey({
                sourceLanguage: ' EN ',
                targetLanguage: 'NL',
                lemma: '  Nice   Day ',
                sense: ' pleasant   day ',
            }),
        ).toBe(
            JSON.stringify([
                'v2',
                'en',
                'nl',
                'Nice Day',
                'pleasant day',
            ]),
        );

        const result = makeLookupResult({
            sense_summary: '  contextual sense  ',
            entry: {
                part_of_speech: 'proper noun',
                cefr: 'B2',
                mood: 'indicative',
                transitivity: 'intransitive',
                register: 'neutral',
                definition: 'entry definition',
                equivalents: ['nice day'],
                conjugation: [],
                collocations: [],
                synonyms: [],
            },
        });
        expect(buildLookupIdentityKey(result, 'nl')).toBe(
            JSON.stringify([
                'v2',
                'en',
                'nl',
                'Nice Day',
                'contextual sense',
            ]),
        );
    });

    it('converts a lookup result into a complete local word without another request', () => {
        const result = makeLookupResult({
            sense_summary: 'contextual sense',
            entry: {
                part_of_speech: 'proper noun',
                cefr: 'B2',
                mood: 'indicative',
                transitivity: 'intransitive',
                register: 'neutral',
                definition: 'entry definition',
                equivalents: ['nice day'],
                conjugation: [],
                collocations: [],
                synonyms: [],
            },
        });

        const word = lookupResultToWord(result, 'nl', 'Test lookup', NOW);

        expect(word).toMatchObject({
            term: 'Nice   Day',
            translation: 'nice day',
            definition: 'entry definition',
            sense: 'contextual sense',
            partOfSpeech: 'proper noun',
            example: 'Have a nice day.',
            exampleTranslation: 'Fijne dag.',
            language: 'EN',
            targetLanguage: 'nl',
            status: 'new',
            source: 'Test lookup',
            tags: ['en'],
        });
        expect(word.id).toMatch(/^w_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
        expect(word.identityKey).toBe(buildLookupIdentityKey(result, 'nl'));
        expect(word.fsrs).toEqual(createNewWordCard(NOW));
    });

    it('handles sparse lookup payloads with safe fallbacks', () => {
        const word = lookupResultToWord(
            makeLookupResult({meanings: [], examples: [], sense_summary: null, entry: null}),
            'de',
            undefined,
            NOW,
        );

        expect(word).toMatchObject({
            translation: '—',
            partOfSpeech: 'unknown',
            example: '',
            source: 'Web lookup',
            targetLanguage: 'de',
        });
        expect(word.definition).toBeUndefined();
        expect(word.exampleTranslation).toBeUndefined();
    });

    it('gives different ids to the same term saved in the same millisecond', () => {
        const sameLanguageOtherSense = makeLookupResult({
            language: 'EN',
            sense_summary: 'a pleasant day',
        });
        const otherLanguage = makeLookupResult({
            language: 'DE',
            sense_summary: 'a pleasant day',
        });
        const otherSense = makeLookupResult({
            language: 'EN',
            sense_summary: 'the opposite of night',
        });

        const ids = [sameLanguageOtherSense, otherLanguage, otherSense].map(
            (result) => lookupResultToWord(result, 'nl', 'Web lookup', NOW).id,
        );

        expect(new Set(ids).size).toBe(3);
        for (const id of ids) {
            expect(id).toMatch(
                /^w_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
            );
        }
    });
});