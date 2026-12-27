import {IDBFactory, IDBKeyRange} from 'fake-indexeddb';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {
    FSRSReviewLogEntry,
    ReviewGrade,
} from '../src/lib/fsrs';
import type {
    DailyReviewStats,
    WordRow,
} from '../src/lib/local-database';
import type {
    SerializedFSRSCard,
    Word,
} from '../src/lib/vocab-data';
import type {ReviewUpdate} from '../src/lib/vocab-storage';

type LocalDatabaseModule = typeof import('../src/lib/local-database');
type TestContext = {
    Dexie: (typeof import('dexie'))['default'];
    localDatabase: LocalDatabaseModule;
    fsrs: typeof import('../src/lib/fsrs');
    storage: typeof import('../src/lib/vocab-storage');
    history: typeof import('../src/lib/review-history');
    db: ReturnType<LocalDatabaseModule['getLocalDatabase']>;
};

const NOW = new Date(2025, 0, 10, 12, 0, 0);
const REVIEW_AT = new Date(2025, 0, 10, 9, 0, 0);
const EMPTY_TOTALS = {
    reviews: 0,
    days: 0,
    byRating: {again: 0, hard: 0, good: 0, easy: 0},
};

function createLocalStorageMock() {
    const values = new Map<string, string>();
    return {
        get length() {
            return values.size;
        },
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        key: (index: number) => [...values.keys()][index] ?? null,
        removeItem: (key: string) => {
            values.delete(key);
        },
        setItem: (key: string, value: string) => {
            values.set(key, String(value));
        },
    };
}

let context: TestContext;
let activeDatabase: TestContext['db'] | null = null;
let localStorageMock: ReturnType<typeof createLocalStorageMock>;
let restoreDexieDependencies: (() => void) | null = null;

async function loadContext(): Promise<TestContext> {
    const {default: Dexie} = await import('dexie');
    // Dexie captures its dependencies when the package is first loaded. Use
    // this test's factory so no state leaks between tests.
    const previousDependencies = {
        indexedDB: Dexie.dependencies.indexedDB,
        IDBKeyRange: Dexie.dependencies.IDBKeyRange,
    };
    restoreDexieDependencies = () => {
        Dexie.dependencies.indexedDB = previousDependencies.indexedDB;
        Dexie.dependencies.IDBKeyRange = previousDependencies.IDBKeyRange;
    };
    Dexie.dependencies.indexedDB = indexedDB;
    Dexie.dependencies.IDBKeyRange = IDBKeyRange;

    const localDatabase = await import('../src/lib/local-database');
    const fsrs = await import('../src/lib/fsrs');
    const storage = await import('../src/lib/vocab-storage');
    const history = await import('../src/lib/review-history');

    return {
        Dexie,
        localDatabase,
        fsrs,
        storage,
        history,
        db: localDatabase.getLocalDatabase(),
    };
}

beforeEach(async () => {
    // The production modules cache their database connection and migration
    // promises, so reset both the module graph and the persistent state.
    vi.resetModules();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    vi.stubGlobal('chrome', undefined);

    localStorageMock = createLocalStorageMock();
    vi.stubGlobal('window', {
        localStorage: localStorageMock,
        confirm: vi.fn(() => true),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    });

    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(NOW);
    context = await loadContext();
    activeDatabase = context.db;
});

afterEach(() => {
    activeDatabase?.close();
    activeDatabase = null;
    restoreDexieDependencies?.();
    restoreDexieDependencies = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function makeWord(
    id: string,
    term = id,
    overrides: Partial<Word> = {},
): Word {
    return {
        id,
        term,
        translation: `${term} translation`,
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

function makeCard(
    overrides: Partial<SerializedFSRSCard> = {},
): SerializedFSRSCard {
    return {
        due: '2025-01-11T12:00:00.000Z',
        stability: 10,
        difficulty: 5,
        scheduled_days: 1,
        learning_steps: 0,
        reps: 1,
        lapses: 0,
        state: 2,
        last_review: '2025-01-10T09:00:00.000Z',
        ...overrides,
    };
}

function makeLog(
    id: string,
    overrides: Partial<FSRSReviewLogEntry> = {},
): FSRSReviewLogEntry {
    return {
        id,
        wordId: 'word',
        term: 'word',
        rating: 'good',
        state: 2,
        due: '2025-01-11T12:00:00.000Z',
        stability: 10,
        difficulty: 5,
        scheduledDays: 1,
        reviewedAt: REVIEW_AT.toISOString(),
        ...overrides,
    };
}

function localDay(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function makeUpdate(
    previousWord: Word,
    grade: ReviewGrade,
    reviewedAt: Date,
    id: string,
): ReviewUpdate {
    const result = context.fsrs.gradeWordWithFSRS(
        previousWord,
        grade,
        reviewedAt,
    );
    return {
        word: result.updatedWord,
        previousWord,
        log: {...result.reviewLog, id},
    };
}

function dayStats(
    day: string,
    reviews: number,
    again = 0,
    hard = 0,
    good = 0,
    easy = 0,
): DailyReviewStats {
    return {day, reviews, again, hard, good, easy};
}

async function seedLearningData(): Promise<{
    original: Word;
    update: ReviewUpdate;
}> {
    const original = await context.storage.addWord(
        makeWord('word', 'Word', {fsrs: makeCard()}),
    );
    const update = makeUpdate(
        original,
        'good',
        REVIEW_AT,
        'review-1',
    );
    await context.storage.applyReview(update);
    localStorageMock.setItem(
        'vocabuild:review-logs',
        JSON.stringify([update.log]),
    );
    localStorageMock.setItem(
        'vocabuild:exercise-attempts',
        JSON.stringify([{id: 'attempt-1', correct: true}]),
    );
    return {original, update};
}

describe('strict vocabulary payload and FSRS validation', () => {
    it('rejects malformed required and optional vocabulary fields', () => {
        const base = makeWord('strict', 'Strict', {fsrs: makeCard()});
        const invalidPayloads: Array<[string, unknown]> = [
            ['null payload', null],
            ['array payload', []],
            ['blank term', {...base, term: '   '}],
            ['invalid part of speech', {...base, partOfSpeech: 'Noun'}],
            ['invalid status', {...base, status: 'archived'}],
            ['non-string example', {...base, example: 42}],
            ['non-string definition', {...base, definition: 42}],
            ['non-array tags', {...base, tags: 'fruit'}],
            ['non-string tag item', {...base, tags: ['fruit', 42]}],
            ['non-finite strength', {...base, strength: Number.NaN}],
            ['infinite due days', {...base, dueInDays: Number.POSITIVE_INFINITY}],
            ['non-string source', {...base, source: 42}],
        ];

        for (const [, payload] of invalidPayloads) {
            expect(context.storage.parseWordPayload(payload)).toBeNull();
        }
    });

    it('rejects malformed FSRS dates, numbers, and states', () => {
        const base = makeWord('strict-fsrs', 'Strict FSRS');
        const invalidCards: Array<[string, unknown]> = [
            ['invalid due date', makeCard({due: 'not-a-date'})],
            ['invalid last review', makeCard({last_review: 'not-a-date'})],
            ['non-finite stability', makeCard({stability: Number.NaN})],
            [
                'non-numeric reps',
                makeCard({reps: '1'} as unknown as Partial<SerializedFSRSCard>),
            ],
            ['fractional state', makeCard({state: 1.5})],
            ['negative state', makeCard({state: -1})],
            ['state above range', makeCard({state: 4})],
        ];

        for (const [, card] of invalidCards) {
            expect(
                context.storage.parseWordPayload({...base, fsrs: card}),
            ).toBeNull();
        }
    });

    it('rejects impossible negative FSRS scheduling values', () => {
        const base = makeWord('negative-fsrs', 'Negative FSRS');
        const invalidCards: Array<[string, unknown]> = [
            ['negative stability', makeCard({stability: -1})],
            ['negative difficulty', makeCard({difficulty: -1})],
            ['negative scheduled days', makeCard({scheduled_days: -1})],
            ['negative learning steps', makeCard({learning_steps: -1})],
            ['negative reps', makeCard({reps: -1})],
            ['negative lapses', makeCard({lapses: -1})],
        ];

        for (const [, card] of invalidCards) {
            expect(
                context.storage.parseWordPayload({...base, fsrs: card}),
            ).toBeNull();
        }
    });

    it('clamps valid numeric fields and normalizes tags and FSRS dates', () => {
        const parsed = context.storage.parseWordPayload({
            ...makeWord('normalized', 'Normalized'),
            strength: 140,
            dueInDays: 2.6,
            lapses: 3.9,
            tags: [' one ', 'one', 'two'],
            fsrs: makeCard({
                due: '2025-01-11T12:00:00Z',
                last_review: '2025-01-10T09:00:00Z',
            }),
        });

        expect(parsed).toMatchObject({
            strength: 100,
            dueInDays: 3,
            lapses: 3,
            tags: ['one', 'two'],
            fsrs: {
                due: '2025-01-11T12:00:00.000Z',
                last_review: '2025-01-10T09:00:00.000Z',
            },
        });
    });

    it('rejects an invalid FSRS payload at the storage boundary without changing the deck', async () => {
        await context.storage.addWord(makeWord('keep', 'Keep'));

        await expect(
            context.storage.addWord({
                ...makeWord('bad', 'Bad'),
                fsrs: makeCard({due: 'not-a-date'}),
            }),
        ).rejects.toThrow('Invalid vocabulary word.');

        expect((await context.storage.listWords()).map((word) => word.id)).toEqual([
            'keep',
        ]);
    });
});

describe('legacy vocabulary migration', () => {
    it('migrates lenient records once, preserves duplicate cards, and removes the legacy key', async () => {
        localStorageMock.setItem(
            'vocabuild:words',
            JSON.stringify([
                {
                    id: 'w_1700000000000_old',
                    term: '  Legacy  ',
                    translation: '',
                    partOfSpeech: 'invalid',
                    status: 'invalid',
                    strength: 150,
                    dueInDays: -4,
                    lapses: -2,
                    source: ' ',
                    tags: [' one ', 'one', 7],
                },
                {id: 'legacy-duplicate', term: 'Legacy'},
                {term: 'Generated', translation: 'generated translation'},
                {term: '   '},
            ]),
        );

        const words = await context.storage.listWords();

        expect(words).toHaveLength(3);
        expect(words.filter((word) => word.term === 'Legacy').map((word) => word.id).sort()).toEqual([
            'legacy-duplicate', 'w_1700000000000_old',
        ]);
        expect(new Set(words.filter((word) => word.term === 'Legacy').map((word) => word.senseId)).size).toBe(2);
        expect(words.find((word) => word.id === 'w_1700000000000_old')).toMatchObject({
            id: 'w_1700000000000_old',
            term: 'Legacy',
            translation: '—',
            partOfSpeech: 'unknown',
            status: 'new',
            strength: 100,
            source: 'Manual',
            tags: ['one'],
            createdAt: 1_700_000_000_000,
        });
        expect(words.find((word) => word.term === 'Generated')?.id).toMatch(
            /^legacy_\d+_\d+$/,
        );
        expect(localStorageMock.getItem('vocabuild:words')).toBeNull();

        // A resolved migration must not import a later, unrelated legacy value.
        localStorageMock.setItem(
            'vocabuild:words',
            JSON.stringify([{term: 'Should not migrate'}]),
        );
        expect(await context.storage.listWords()).toHaveLength(3);
        expect(
            (await context.storage.listWords()).some(
                (word) => word.term === 'Should not migrate',
            ),
        ).toBe(false);
    });

    it('does not overwrite an existing current row when a legacy ID collides', async () => {
        const current: WordRow = {
            ...makeWord('shared', 'Current', {
                translation: 'current translation',
            }),
            identityKey: 'current-identity',
            createdAt: 1,
            updatedAt: 1,
        };
        await context.db.words.add(current);
        localStorageMock.setItem(
            'vocabuild:words',
            JSON.stringify([
                {
                    id: 'shared',
                    term: 'Legacy replacement',
                    translation: 'legacy translation',
                },
            ]),
        );

        await context.storage.listWords();

        expect(await context.db.words.get('shared')).toMatchObject({
            id: 'shared',
            term: 'Current',
            translation: 'current translation',
        });
    });
});

describe('toggle and saved identity', () => {
    it('adds and removes a word by its derived identity and trims status lookups', async () => {
        const input = makeWord('toggle', 'Toggle', {
            language: 'en',
            targetLanguage: 'nl',
            translation: 'toggle translation',
        });

        const first = await context.storage.toggleWordSaved(input);

        expect(first.saved).toBe(true);
        const identityKey = first.word?.identityKey;
        expect(identityKey).toBe(JSON.stringify(['v2', 'en', 'nl', 'Toggle', 'toggle translation']));
        expect(await context.storage.isWordSaved(`  ${identityKey}  `)).toBe(true);
        expect(await context.storage.isWordSaved('   ')).toBe(false);
        expect(await context.storage.isWordSaved('missing')).toBe(false);

        await expect(context.storage.toggleWordSaved(input)).resolves.toEqual({
            saved: false,
        });
        expect(await context.storage.isWordSaved(identityKey!)).toBe(false);
        expect(await context.storage.countWords()).toBe(0);
    });

    it('supports an explicit identity key and rejects invalid toggles without changing the deck', async () => {
        const input = makeWord('explicit', 'Explicit');

        const saved = await context.storage.toggleWordSaved(
            input,
            '  custom-key  ',
        );

        expect(saved).toMatchObject({
            saved: true,
            word: {identityKey: 'custom-key'},
        });
        expect(await context.storage.isWordSaved('custom-key')).toBe(true);

        await expect(
            context.storage.toggleWordSaved(input, '   '),
        ).rejects.toThrow('Missing word identity key.');
        await expect(
            context.storage.toggleWordSaved(
                {...input, translation: ''},
                'custom-key',
            ),
        ).rejects.toThrow('Invalid vocabulary word.');
        expect(await context.storage.countWords()).toBe(1);
    });
});

describe('clear and reset behavior', () => {
    it('clearVocabulary empties only the deck and preserves learning history and caches', async () => {
        await seedLearningData();

        await context.storage.clearVocabulary();

        expect(await context.db.words.count()).toBe(0);
        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.daily.count()).toBe(1);
        expect(localStorageMock.getItem('vocabuild:review-logs')).not.toBeNull();
        expect(
            localStorageMock.getItem('vocabuild:exercise-attempts'),
        ).not.toBeNull();
    });

    it('resetAllLearningData clears every learning record and prevents stale backfill', async () => {
        await seedLearningData();
        localStorageMock.setItem('vocabuild:saved-reads', '[]');
        localStorageMock.setItem('vocabuild:saved-read-draft', '{}');
        localStorageMock.setItem('vocabuild:practice-pilot-stats', '{}');

        await context.storage.resetAllLearningData();

        expect(await context.db.words.count()).toBe(0);
        expect(await context.db.reviews.count()).toBe(0);
        expect(await context.db.daily.count()).toBe(0);
        expect(localStorageMock.getItem('vocabuild:review-logs')).toBeNull();
        expect(
            localStorageMock.getItem('vocabuild:exercise-attempts'),
        ).toBeNull();
        expect(localStorageMock.getItem('vocabuild:saved-reads')).toBeNull();
        expect(localStorageMock.getItem('vocabuild:saved-read-draft')).toBeNull();
        expect(localStorageMock.getItem('vocabuild:practice-pilot-stats')).toBeNull();
        expect(
            (await context.db.meta.get(context.history.BACKFILL_MARKER))?.value,
        ).toBe(true);

        await expect(
            context.history.backfillReviewHistory([makeLog('after-reset')]),
        ).resolves.toBe(0);
        expect(await context.db.reviews.count()).toBe(0);
    });

    it('rolls back clearVocabulary when IndexedDB fails after clearing', async () => {
        const original = await context.storage.addWord(
            makeWord('keep-clear', 'Keep clear'),
        );
        const db = context.db;
        const originalClear = db.words.clear.bind(db.words);
        const clearSpy = vi
            .spyOn(db.words, 'clear')
            .mockImplementationOnce((async () => {
                await originalClear();
                throw new Error('forced clear failure');
            }) as unknown as typeof db.words.clear);

        try {
            await expect(context.storage.clearVocabulary()).rejects.toThrow(
                'forced clear failure',
            );
        } finally {
            clearSpy.mockRestore();
        }

        expect(await db.words.get(original.id)).toMatchObject({
            id: original.id,
            term: original.term,
        });
    });

    it('rolls back resetAllLearningData when its metadata write fails', async () => {
        const {original} = await seedLearningData();
        const db = context.db;
        const failMetadataWrite = (key: string) => {
            if (key === context.history.BACKFILL_MARKER) {
                throw new Error('forced metadata write failure');
            }
        };
        db.meta.hook.creating.subscribe(failMetadataWrite);
        db.meta.hook.updating.subscribe(failMetadataWrite);

        try {
            await expect(
                context.storage.resetAllLearningData(),
            ).rejects.toThrow('forced metadata write failure');
        } finally {
            db.meta.hook.creating.unsubscribe(failMetadataWrite);
            db.meta.hook.updating.unsubscribe(failMetadataWrite);
        }

        expect(await db.words.get(original.id)).toMatchObject({id: original.id});
        expect(await db.reviews.count()).toBe(1);
        expect(await db.daily.count()).toBe(1);
        expect(localStorageMock.getItem('vocabuild:review-logs')).not.toBeNull();
        expect(
            localStorageMock.getItem('vocabuild:exercise-attempts'),
        ).not.toBeNull();
    });

    it('does not leave a partially reset state when cached-log removal fails', async () => {
        const {original} = await seedLearningData();
        const logsBefore = localStorageMock.getItem('vocabuild:review-logs');
        const attemptsBefore = localStorageMock.getItem(
            'vocabuild:exercise-attempts',
        );
        const originalRemove = localStorageMock.removeItem;
        const removeSpy = vi
            .spyOn(localStorageMock, 'removeItem')
            .mockImplementation((key: string) => {
                if (key === 'vocabuild:review-logs') {
                    throw new Error('forced cache removal failure');
                }
                originalRemove(key);
            });

        try {
            await expect(
                context.storage.resetAllLearningData(),
            ).rejects.toThrow('forced cache removal failure');
        } finally {
            removeSpy.mockRestore();
        }

        expect({
            word: await context.db.words.get(original.id),
            reviews: await context.db.reviews.count(),
            daily: await context.db.daily.count(),
            logs: localStorageMock.getItem('vocabuild:review-logs'),
            attempts: localStorageMock.getItem('vocabuild:exercise-attempts'),
        }).toEqual({
            word: expect.objectContaining({id: original.id}),
            reviews: 1,
            daily: 1,
            logs: logsBefore,
            attempts: attemptsBefore,
        });
    });
});

describe('review input validation and collision edges', () => {
    it('rejects mismatched word identities and malformed review events without writes', async () => {
        const original = await context.storage.addWord(
            makeWord('review-word', 'Review word', {fsrs: makeCard()}),
        );
        const update = makeUpdate(
            original,
            'good',
            REVIEW_AT,
            'review-event',
        );

        await expect(
            context.storage.applyReview({
                ...update,
                word: {...update.word, translation: ''},
            }),
        ).rejects.toThrow('Invalid review payload.');
        await expect(
            context.storage.applyReview({
                ...update,
                previousWord: {...update.previousWord, translation: ''},
            }),
        ).rejects.toThrow('Invalid review payload.');
        await expect(
            context.storage.applyReview({
                ...update,
                previousWord: {...update.previousWord, id: 'other'},
            }),
        ).rejects.toThrow('Review word identity mismatch.');
        await expect(
            context.storage.applyReview({
                ...update,
                log: {...update.log, wordId: 'other'},
            }),
        ).rejects.toThrow('Review word identity mismatch.');
        await expect(
            context.storage.applyReview({
                ...update,
                log: {...update.log, rating: 'invalid'},
            } as unknown as ReviewUpdate),
        ).rejects.toThrow('Invalid review event.');
        await expect(
            context.storage.applyReview({
                ...update,
                log: {...update.log, reviewedAt: 'not-a-date'},
            }),
        ).rejects.toThrow('Invalid review event.');

        expect(await context.db.reviews.count()).toBe(0);
        expect(await context.db.daily.count()).toBe(0);
        expect(await context.db.words.get(original.id)).toMatchObject({
            fsrs: original.fsrs,
        });
    });

    it.each([
        ['due date', {due: 'not-a-date'}],
        ['stability', {stability: Number.NaN}],
        ['state', {state: 99}],
    ])('rejects a review event with an invalid %s', async (_label, patch) => {
        const original = await context.storage.addWord(
            makeWord('review-word', 'Review word', {fsrs: makeCard()}),
        );
        const update = makeUpdate(
            original,
            'good',
            REVIEW_AT,
            'review-event',
        );

        await expect(
            context.storage.applyReview({
                ...update,
                log: {...update.log, ...patch},
            } as ReviewUpdate),
        ).rejects.toThrow('Invalid review event.');

        expect(await context.db.reviews.count()).toBe(0);
        expect(await context.db.daily.count()).toBe(0);
        expect(await context.db.words.get(original.id)).toMatchObject({
            fsrs: original.fsrs,
        });
    });

    it('rejects a review ID collision when the review timestamp differs', async () => {
        const original = await context.storage.addWord(
            makeWord('review-word', 'Review word', {fsrs: makeCard()}),
        );
        const firstUpdate = makeUpdate(
            original,
            'good',
            REVIEW_AT,
            'shared-review',
        );
        const firstSaved = await context.storage.applyReview(firstUpdate);
        const collision = makeUpdate(
            original,
            'good',
            new Date(REVIEW_AT.getTime() + 60_000),
            'shared-review',
        );

        await expect(
            context.storage.applyReview(collision),
        ).rejects.toThrow('Review ID collision.');

        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.reviews.get('shared-review')).toMatchObject({
            reviewedAtMs: REVIEW_AT.getTime(),
            rating: 'good',
        });
        expect(await context.db.words.get(original.id)).toMatchObject({
            fsrs: firstSaved?.fsrs,
        });
        expect(await context.db.daily.count()).toBe(1);
    });

    it('rejects a review ID collision when the event belongs to another word', async () => {
        const firstWord = await context.storage.addWord(
            makeWord('word-a', 'Word A', {fsrs: makeCard()}),
        );
        const secondWord = await context.storage.addWord(
            makeWord('word-b', 'Word B', {fsrs: makeCard()}),
        );
        const firstUpdate = makeUpdate(
            firstWord,
            'good',
            REVIEW_AT,
            'shared-review',
        );
        const firstSaved = await context.storage.applyReview(firstUpdate);
        const collision = makeUpdate(
            secondWord,
            'easy',
            REVIEW_AT,
            'shared-review',
        );

        await expect(
            context.storage.applyReview(collision),
        ).rejects.toThrow('Review ID collision.');

        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.reviews.get('shared-review')).toMatchObject({
            wordId: firstWord.id,
            rating: 'good',
        });
        expect(await context.db.words.get(firstWord.id)).toMatchObject({
            fsrs: firstSaved?.fsrs,
        });
        expect(await context.db.words.get(secondWord.id)).toMatchObject({
            fsrs: secondWord.fsrs,
        });
    });

    it('treats a same-key but different event payload as a collision', async () => {
        const original = await context.storage.addWord(
            makeWord('review-word', 'Review word', {fsrs: makeCard()}),
        );
        const update = makeUpdate(
            original,
            'good',
            REVIEW_AT,
            'shared-review',
        );
        const firstSaved = await context.storage.applyReview(update);
        const collision: ReviewUpdate = {
            ...update,
            log: {...update.log, term: 'a different term'},
        };

        await expect(
            context.storage.applyReview(collision),
        ).rejects.toThrow('Review ID collision.');

        expect(await context.db.reviews.get('shared-review')).toMatchObject({
            term: original.term,
        });
        expect(await context.db.words.get(original.id)).toMatchObject({
            fsrs: firstSaved?.fsrs,
        });
        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.daily.count()).toBe(1);
    });
});

describe('review history empty, invalid, and error paths', () => {
    it('returns empty values for empty input and invalid limits', async () => {
        await expect(context.history.backfillReviewHistory([])).resolves.toBe(0);
        await expect(context.history.getDailyReviewStats()).resolves.toEqual([]);
        await expect(context.history.getDailyReviewStats(0)).resolves.toEqual([]);
        await expect(context.history.getDailyReviewStats(-1)).resolves.toEqual([]);
        await expect(
            context.history.getDailyReviewStats(Number.NaN),
        ).resolves.toEqual([]);
        await expect(context.history.getReviewHistoryTotals()).resolves.toEqual(
            EMPTY_TOTALS,
        );
    });

    it('returns safe empty values when IndexedDB is unavailable', async () => {
        vi.stubGlobal('indexedDB', undefined);

        expect(context.history.isReviewHistoryAvailable()).toBe(false);
        await expect(context.history.getDailyReviewStats()).resolves.toEqual([]);
        await expect(context.history.getReviewHistoryTotals()).resolves.toEqual(
            EMPTY_TOTALS,
        );
        await expect(
            context.history.backfillReviewHistory([makeLog('offline')]),
        ).resolves.toBe(0);
    });

    it('skips malformed log entries while importing a valid entry', async () => {
        const valid = makeLog('valid-review', {wordId: 'valid-word'});
        const invalidEntries: unknown[] = [
            null,
            {},
            makeLog('bad-rating', {
                rating: 'bad',
            } as unknown as Partial<FSRSReviewLogEntry>),
            makeLog('bad-date', {reviewedAt: 'not-a-date'}),
            makeLog(''),
        ];

        await expect(
            context.history.backfillReviewHistory([
                ...invalidEntries,
                valid,
            ] as FSRSReviewLogEntry[]),
        ).resolves.toBe(1);

        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.reviews.get(valid.id)).toMatchObject({
            id: valid.id,
            wordId: 'valid-word',
        });
        expect(await context.history.getDailyReviewStats()).toEqual([
            dayStats(localDay(REVIEW_AT), 1, 0, 0, 1, 0),
        ]);
    });

    it('allows a later valid backfill after an invalid-only batch', async () => {
        const invalid = makeLog('bad-rating', {
            rating: 'bad',
        } as unknown as Partial<FSRSReviewLogEntry>);
        await expect(
            context.history.backfillReviewHistory([invalid]),
        ).resolves.toBe(0);

        const valid = makeLog('valid-after-invalid');
        await expect(
            context.history.backfillReviewHistory([valid]),
        ).resolves.toBe(1);
        expect(await context.db.reviews.get(valid.id)).toBeDefined();
    });

    it('treats a null cached log payload as empty history', async () => {
        localStorageMock.setItem('vocabuild:review-logs', 'null');

        await expect(
            context.history.backfillReviewHistoryFromStorage(),
        ).resolves.toBe(0);
        expect(await context.db.reviews.count()).toBe(0);
    });

    it('returns empty values when daily history reads fail', async () => {
        await context.history.ensureReviewHistoryReady();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(context.db.daily, 'orderBy').mockImplementation(() => {
            throw new Error('forced daily read failure');
        });

        await expect(context.history.getDailyReviewStats()).resolves.toEqual([]);
        await expect(
            context.history.getDailyReviewStats(365, true),
        ).rejects.toThrow('forced daily read failure');
        await expect(context.history.getReviewHistoryTotals()).resolves.toEqual(
            EMPTY_TOTALS,
        );
        expect(warn).toHaveBeenCalled();
    });

    it('does not mark a failed backfill complete and allows a retry', async () => {
        const log = makeLog('retry-review');
        const failReviewCreate = (key: string) => {
            if (key === log.id) throw new Error('forced review write failure');
        };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        context.db.reviews.hook.creating.subscribe(failReviewCreate);

        try {
            await expect(
                context.history.backfillReviewHistory([log]),
            ).resolves.toBe(0);
        } finally {
            context.db.reviews.hook.creating.unsubscribe(failReviewCreate);
        }

        expect(
            await context.db.meta.get(context.history.BACKFILL_MARKER),
        ).toBeUndefined();
        expect(await context.db.reviews.count()).toBe(0);
        await expect(
            context.history.backfillReviewHistory([log]),
        ).resolves.toBe(1);
        expect(await context.db.reviews.count()).toBe(1);
        expect(warn).toHaveBeenCalled();
    });

    it('normalizes malformed daily rows when reading daily history', async () => {
        await context.db.daily.put({
            day: '2025-01-09',
            reviews: -2,
            again: 1.9,
            hard: 'bad',
            good: 2.8,
            easy: Number.NaN,
        } as unknown as DailyReviewStats);

        await expect(context.history.getDailyReviewStats()).resolves.toEqual([
            dayStats('2025-01-09', 0, 1, 0, 2, 0),
        ]);
    });
});
