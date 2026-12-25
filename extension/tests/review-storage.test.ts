import {IDBFactory, IDBKeyRange} from 'fake-indexeddb';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {
    FSRSReviewLogEntry,
    ReviewGrade,
} from '../src/lib/fsrs';
import type {
    DailyReviewStats,
    ReviewRow,
} from '../src/lib/local-database';
import type {Word} from '../src/lib/vocab-data';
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

function createLocalStorageMock() {
    const values = new Map<string, string>();
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
            values.set(key, String(value));
        },
        removeItem: (key: string) => {
            values.delete(key);
        },
        clear: () => values.clear(),
        key: (index: number) => [...values.keys()][index] ?? null,
        get length() {
            return values.size;
        },
    };
}

let context: TestContext;
let activeDatabase: TestContext['db'] | null = null;
let localStorageMock: ReturnType<typeof createLocalStorageMock>;
let restoreDexieDependencies: (() => void) | null = null;

async function loadContext(): Promise<TestContext> {
    const {default: Dexie} = await import('dexie');
    // Dexie is externalized by Vitest and its dependencies are captured when
    // the package is first loaded. Point it at this test's fresh factory too.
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
    // The storage modules cache their Dexie connection and migration promises.
    // Reset the module graph as well as using a new IndexedDB factory so each
    // test starts with both fresh module state and fresh persistent state.
    vi.resetModules();
    vi.restoreAllMocks();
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

    // Make FSRS fuzzing and generated IDs repeatable within each test.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    context = await loadContext();
    activeDatabase = context.db;
});

afterEach(() => {
    activeDatabase?.close();
    activeDatabase = null;
    restoreDexieDependencies?.();
    restoreDexieDependencies = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function makeWord(id: string, term: string, fsrs?: Word['fsrs']): Word {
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
        ...(fsrs ? {fsrs} : {}),
    };
}

function localDay(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function makeLog(
    id: string,
    rating: ReviewGrade,
    reviewedAt: Date,
    wordId = 'word',
): FSRSReviewLogEntry {
    return {
        id,
        wordId,
        term: wordId,
        rating,
        state: 0,
        due: reviewedAt.toISOString(),
        stability: 1,
        difficulty: 1,
        scheduledDays: 0,
        reviewedAt: reviewedAt.toISOString(),
    };
}

function makeReviewRow(log: FSRSReviewLogEntry): ReviewRow {
    const reviewedAtMs = Date.parse(log.reviewedAt);
    return {
        ...log,
        reviewedAtMs,
        day: localDay(new Date(reviewedAtMs)),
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

function makeUpdate(
    previousWord: Word,
    grade: ReviewGrade,
    reviewedAt: Date,
    id: string,
    durationMs?: number,
): ReviewUpdate {
    const result = context.fsrs.gradeWordWithFSRS(
        previousWord,
        grade,
        reviewedAt,
        durationMs,
    );
    return {
        word: result.updatedWord,
        previousWord,
        log: {...result.reviewLog, id},
    };
}

function expectSameSchedule(
    actual: Word | null | undefined,
    expected: Word,
): void {
    expect(actual).toBeDefined();
    expect(actual).not.toBeNull();
    expect(actual).toMatchObject({
        id: expected.id,
        fsrs: expected.fsrs,
        status: expected.status,
        strength: expected.strength,
        lapses: expected.lapses,
    });
}

describe('FSRS scheduling', () => {
    it('previews a valid next schedule for every review rating', () => {
        const now = new Date('2025-01-01T12:00:00.000Z');
        const word = makeWord(
            'preview-word',
            'preview word',
            context.fsrs.createNewWordCard(now),
        );

        const preview = context.fsrs.previewSchedule(word, now);

        expect(Object.keys(preview).sort()).toEqual([
            'again',
            'easy',
            'good',
            'hard',
        ]);
        for (const grade of ['again', 'hard', 'good', 'easy'] as const) {
            expect(Number.isFinite(preview[grade].days)).toBe(true);
            expect(preview[grade].days).toBeGreaterThanOrEqual(0);
            expect(Number.isFinite(Date.parse(preview[grade].nextDueIso))).toBe(true);
            expect(preview[grade].intervalLabel).not.toBe('');
        }
    });

    it.each(['again', 'hard', 'good', 'easy'] as const)(
        'applies the %s rating and matches the preview schedule',
        (grade) => {
            const now = new Date('2025-01-01T12:00:00.000Z');
            const card = context.fsrs.createNewWordCard(now);
            const word = makeWord('graded-word', 'graded word', card);
            const preview = context.fsrs.previewSchedule(word, now);

            const {updatedWord, reviewLog} = context.fsrs.gradeWordWithFSRS(
                word,
                grade,
                now,
                4200,
            );

            expect(updatedWord.fsrs?.due).toBe(preview[grade].nextDueIso);
            expect(updatedWord.fsrs?.scheduled_days).toBe(preview[grade].days);
            expect(updatedWord.fsrs?.last_review).toBe(now.toISOString());
            expect(Number.isFinite(updatedWord.strength)).toBe(true);
            expect(reviewLog).toMatchObject({
                wordId: word.id,
                term: word.term,
                rating: grade,
                state: card.state,
                due: card.last_review ?? card.due,
                stability: card.stability,
                difficulty: card.difficulty,
                scheduledDays: card.scheduled_days,
                durationMs: 4200,
                reviewedAt: now.toISOString(),
            });
            expect(reviewLog.id).toMatch(/^rl_/);
        },
    );
});

describe('applyReview', () => {
    it('persists the updated card, review event, and daily aggregate', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const original = await context.storage.addWord(
            makeWord(
                'word-1',
                'word one',
                context.fsrs.createNewWordCard(reviewedAt),
            ),
        );
        const update = makeUpdate(original, 'good', reviewedAt, 'review-1', 1500);

        const saved = await context.storage.applyReview(update);

        expectSameSchedule(saved, update.word);
        const row = await context.db.reviews.get(update.log.id);
        expect(row).toMatchObject({
            id: update.log.id,
            wordId: original.id,
            rating: 'good',
            reviewedAtMs: reviewedAt.getTime(),
            day: localDay(reviewedAt),
        });
        expect(row?.previousWord?.fsrs).toEqual(original.fsrs);
        expect(await context.db.daily.get(localDay(reviewedAt))).toEqual(
            dayStats(localDay(reviewedAt), 1, 0, 0, 1, 0),
        );
    });

    it('treats an identical retry as idempotent', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const original = await context.storage.addWord(
            makeWord(
                'word-retry',
                'retry word',
                context.fsrs.createNewWordCard(reviewedAt),
            ),
        );
        const update = makeUpdate(original, 'hard', reviewedAt, 'review-retry');
        const first = await context.storage.applyReview(update);
        const reviewsBefore = await context.db.reviews.toArray();
        const dailyBefore = await context.db.daily.toArray();

        const retry = await context.storage.applyReview(update);

        expect(retry).toEqual(first);
        expect(await context.db.reviews.toArray()).toEqual(reviewsBefore);
        expect(await context.db.daily.toArray()).toEqual(dailyBefore);
        expect(await context.db.reviews.count()).toBe(1);
    });

    it('rolls back the card and review event when the daily write fails', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const original = await context.storage.addWord(
            makeWord(
                'word-atomic',
                'atomic word',
                context.fsrs.createNewWordCard(reviewedAt),
            ),
        );
        const update = makeUpdate(original, 'easy', reviewedAt, 'review-atomic');
        const day = localDay(reviewedAt);
        const failDailyCreate = (_key: string, row: {day?: string}) => {
            if (row.day === day) throw new Error('forced daily write failure');
        };
        context.db.daily.hook.creating.subscribe(failDailyCreate);

        try {
            await expect(context.storage.applyReview(update)).rejects.toThrow(
                'forced daily write failure',
            );
        } finally {
            context.db.daily.hook.creating.unsubscribe(failDailyCreate);
        }

        expect(await context.db.words.get(original.id)).toMatchObject({
            fsrs: original.fsrs,
        });
        expect(await context.db.reviews.count()).toBe(0);
        expect(await context.db.daily.count()).toBe(0);
    });

    it('rejects a stale card without changing the newer review', async () => {
        const firstAt = new Date(2025, 0, 10, 9, 0, 0);
        const staleAt = new Date(2025, 0, 10, 9, 1, 0);
        const original = await context.storage.addWord(
            makeWord(
                'word-stale',
                'stale word',
                context.fsrs.createNewWordCard(firstAt),
            ),
        );
        const firstUpdate = makeUpdate(original, 'good', firstAt, 'review-stale-first');
        const first = await context.storage.applyReview(firstUpdate);
        const staleUpdate = makeUpdate(original, 'easy', staleAt, 'review-stale-second');

        await expect(context.storage.applyReview(staleUpdate)).rejects.toThrow(
            'This card has changed. Refresh and retry.',
        );

        expectSameSchedule(await context.db.words.get(original.id), first);
        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.daily.get(localDay(firstAt))).toEqual(
            dayStats(localDay(firstAt), 1, 0, 0, 1, 0),
        );
    });

    it('returns null for a missing word without recording history', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const missing = makeWord(
            'missing-word',
            'missing word',
            context.fsrs.createNewWordCard(reviewedAt),
        );
        const update = makeUpdate(missing, 'good', reviewedAt, 'review-missing');

        await expect(context.storage.applyReview(update)).resolves.toBeNull();

        expect(await context.db.reviews.count()).toBe(0);
        expect(await context.db.daily.count()).toBe(0);
    });

    it('rejects a review ID collision without overwriting the original event', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const original = await context.storage.addWord(
            makeWord(
                'word-collision',
                'collision word',
                context.fsrs.createNewWordCard(reviewedAt),
            ),
        );
        const firstUpdate = makeUpdate(original, 'good', reviewedAt, 'shared-review-id');
        const first = await context.storage.applyReview(firstUpdate);
        const collision = makeUpdate(original, 'easy', reviewedAt, 'shared-review-id');

        await expect(context.storage.applyReview(collision)).rejects.toThrow(
            'Review ID collision.',
        );

        expectSameSchedule(await context.db.words.get(original.id), first);
        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.reviews.get('shared-review-id')).toMatchObject({
            rating: 'good',
        });
        expect(await context.db.daily.get(localDay(reviewedAt))).toEqual(
            dayStats(localDay(reviewedAt), 1, 0, 0, 1, 0),
        );
    });
});

describe('undoReview', () => {
    it('allows only the latest undo and restores each prior card snapshot', async () => {
        const firstAt = new Date(2025, 0, 10, 9, 0, 0);
        const secondAt = new Date(2025, 0, 10, 9, 1, 0);
        const original = await context.storage.addWord(
            makeWord(
                'word-undo',
                'undo word',
                context.fsrs.createNewWordCard(firstAt),
            ),
        );
        const firstUpdate = makeUpdate(original, 'again', firstAt, 'undo-review-1');
        const first = await context.storage.applyReview(firstUpdate);
        const secondUpdate = makeUpdate(first!, 'good', secondAt, 'undo-review-2');
        const second = await context.storage.applyReview(secondUpdate);
        const day = localDay(firstAt);

        expect(second).not.toBeNull();
        expect(await context.db.reviews.count()).toBe(2);
        await expect(context.storage.undoReview(firstUpdate.log.id)).rejects.toThrow(
            'Only the most recent review can be undone.',
        );
        expect(await context.db.reviews.count()).toBe(2);

        const restoredSecond = await context.storage.undoReview(secondUpdate.log.id);

        expectSameSchedule(restoredSecond, first!);
        expect(await context.db.reviews.toArray()).toEqual([
            expect.objectContaining({id: firstUpdate.log.id}),
        ]);
        expect(await context.db.daily.get(day)).toEqual(
            dayStats(day, 1, 1, 0, 0, 0),
        );

        const restoredFirst = await context.storage.undoReview(firstUpdate.log.id);

        expectSameSchedule(restoredFirst, original);
        expect(await context.db.reviews.count()).toBe(0);
        expect(await context.history.getDailyReviewStats()).toEqual([]);
        await expect(context.storage.undoReview('missing-review')).resolves.toBeNull();
    });
});

describe('review history', () => {
    it('migrates the legacy database once without duplicating its rows', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const log = makeLog('legacy-review', 'good', reviewedAt, 'legacy-word');
        const day = localDay(reviewedAt);
        const legacy = new context.Dexie(context.localDatabase.LEGACY_HISTORY_DB_NAME);
        legacy.version(1).stores({
            reviews: 'id, reviewedAtMs, day, wordId',
            daily: 'day',
            meta: 'key',
        });

        try {
            await legacy.open();
            await legacy.table('reviews').add(makeReviewRow(log));
            await legacy.table('daily').add(dayStats(day, 1, 0, 0, 1, 0));
        } finally {
            legacy.close();
        }

        await context.history.ensureReviewHistoryReady();

        expect(await context.db.reviews.toArray()).toEqual([
            expect.objectContaining({id: log.id, rating: 'good'}),
        ]);
        expect(await context.db.daily.toArray()).toEqual([
            dayStats(day, 1, 0, 0, 1, 0),
        ]);

        await context.history.ensureReviewHistoryReady();
        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.daily.toArray()).toEqual([
            dayStats(day, 1, 0, 0, 1, 0),
        ]);
    });

    it('deduplicates backfilled events against stored rows and repeated runs', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const day = localDay(reviewedAt);
        const existing = makeLog('existing-review', 'again', reviewedAt);
        const fresh = makeLog('fresh-review', 'easy', reviewedAt);
        await context.db.reviews.add(makeReviewRow(existing));
        await context.db.daily.put(dayStats(day, 1, 1, 0, 0, 0));

        await expect(
            context.history.backfillReviewHistory([existing, fresh]),
        ).resolves.toBe(1);

        expect(await context.db.reviews.count()).toBe(2);
        expect(await context.db.daily.get(day)).toEqual(
            dayStats(day, 2, 1, 0, 0, 1),
        );

        const dailyBefore = await context.db.daily.toArray();
        await context.db.meta.delete(context.history.BACKFILL_MARKER);
        await expect(
            context.history.backfillReviewHistory([existing, fresh]),
        ).resolves.toBe(0);
        expect(await context.db.reviews.count()).toBe(2);
        expect(await context.db.daily.toArray()).toEqual(dailyBefore);
    });

    it('deduplicates repeated IDs within one backfill batch', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const log = makeLog('duplicate-review', 'good', reviewedAt);

        await expect(
            context.history.backfillReviewHistory([log, log]),
        ).resolves.toBe(1);

        expect(await context.db.reviews.count()).toBe(1);
        expect(await context.db.reviews.get(log.id)).toMatchObject({rating: 'good'});
        expect(await context.db.daily.get(localDay(reviewedAt))).toEqual(
            dayStats(localDay(reviewedAt), 1, 0, 0, 1, 0),
        );
    });

    it('backfills the review log cache from extension storage', async () => {
        const reviewedAt = new Date(2025, 0, 10, 9, 0, 0);
        const log = makeLog('storage-review', 'hard', reviewedAt);
        localStorageMock.setItem(
            'vocabuild:review-logs',
            JSON.stringify([log]),
        );

        await expect(
            context.history.backfillReviewHistoryFromStorage(),
        ).resolves.toBe(1);

        expect(await context.db.reviews.get(log.id)).toMatchObject({
            id: log.id,
            rating: 'hard',
        });
    });

    it('aggregates ratings by local day and computes totals and limits', async () => {
        const firstAt = new Date(2025, 0, 10, 8, 0, 0);
        const firstLaterAt = new Date(2025, 0, 10, 9, 0, 0);
        const secondAt = new Date(2025, 0, 11, 8, 0, 0);
        const secondLaterAt = new Date(2025, 0, 11, 9, 0, 0);
        const firstDay = localDay(firstAt);
        const secondDay = localDay(secondAt);
        const logs = [
            makeLog('day-1-again', 'again', firstAt),
            makeLog('day-1-good', 'good', firstLaterAt),
            makeLog('day-2-hard', 'hard', secondAt),
            makeLog('day-2-easy', 'easy', secondLaterAt),
        ];

        await expect(context.history.backfillReviewHistory(logs)).resolves.toBe(4);

        expect(await context.history.getDailyReviewStats()).toEqual([
            dayStats(firstDay, 2, 1, 0, 1, 0),
            dayStats(secondDay, 2, 0, 1, 0, 1),
        ]);
        expect(await context.history.getDailyReviewStats(1)).toEqual([
            dayStats(secondDay, 2, 0, 1, 0, 1),
        ]);
        expect(await context.history.getReviewHistoryTotals()).toEqual({
            reviews: 4,
            days: 2,
            byRating: {again: 1, hard: 1, good: 1, easy: 1},
        });
    });
});
