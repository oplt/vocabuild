import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
    getLocalDatabase,
    type DailyReviewStats,
    type HistoryRow,
    type MetaEntry,
    type ReviewRow,
    type SenseRow,
    type WordRow,
} from '../src/lib/local-database';
import type {Word} from '../src/lib/vocab-data';
import type {LocalBackup} from '../src/lib/vocab-storage';
import {
    addWord,
    createLocalBackup,
    listWords,
    mergeLocalBackups,
    replaceAllWords,
} from '../src/lib/vocab-storage';

const localStorageMock = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
};

function makeWord(id: string, term: string): Word {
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
        source: 'Import',
        tags: [],
    };
}

describe('replaceAllWords', () => {
    beforeEach(async () => {
        vi.stubGlobal('window', {
            confirm: vi.fn(() => true),
            localStorage: localStorageMock,
        });
        const db = getLocalDatabase();
        await db.words.clear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('rejects duplicate IDs without clearing the existing vocabulary', async () => {
        await addWord(makeWord('existing', 'keep'));

        await expect(
            replaceAllWords([
                makeWord('duplicate', 'first'),
                makeWord('duplicate', 'second'),
            ]),
        ).rejects.toThrow('Duplicate vocabulary ID: duplicate');

        expect((await listWords()).map((word) => word.id)).toEqual([
            'existing',
        ]);
    });

    it('rejects duplicate vocabulary identities without clearing the existing vocabulary', async () => {
        await addWord(makeWord('existing', 'keep'));

        await expect(
            replaceAllWords([
                makeWord('first', 'same'),
                makeWord('second', 'same'),
            ]),
        ).rejects.toThrow('Duplicate vocabulary identity: same');

        expect((await listWords()).map((word) => word.id)).toEqual([
            'existing',
        ]);
    });

    it('preserves the existing vocabulary when replacement is not confirmed', async () => {
        await addWord(makeWord('existing', 'keep'));
        const confirm = vi.fn(() => false);
        vi.stubGlobal('window', {confirm, localStorage: localStorageMock});

        await replaceAllWords([makeWord('replacement', 'new')]);

        expect(confirm).toHaveBeenCalledOnce();
        expect((await listWords()).map((word) => word.id)).toEqual([
            'existing',
        ]);
    });
});

describe('createLocalBackup', () => {
    beforeEach(async () => {
        vi.stubGlobal('window', {confirm: vi.fn(() => true), localStorage: localStorageMock});
        vi.stubGlobal('chrome', undefined);
        const db = getLocalDatabase();
        await Promise.all([
            db.words.clear(),
            db.reviews.clear(),
            db.daily.clear(),
            db.history.clear(),
            db.senses.clear(),
            db.meta.clear(),
        ]);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('exports vocabulary and progression as a versioned snapshot', async () => {
        const db = getLocalDatabase();
        const word: WordRow = {
            ...makeWord('word-1', 'bank'),
            identityKey: 'identity-1',
            createdAt: 1,
            updatedAt: 1,
            dueAtMs: 1,
            dueFlag: 0,
        };
        const review: ReviewRow = {
            id: 'review-1',
            wordId: 'word-1',
            term: 'bank',
            rating: 'good',
            state: 1,
            due: '2026-01-02T00:00:00.000Z',
            stability: 1,
            difficulty: 1,
            scheduledDays: 1,
            reviewedAt: '2026-01-01T00:00:00.000Z',
            reviewedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
            day: '2026-01-01',
        };
        const daily: DailyReviewStats = {
            day: '2026-01-01', reviews: 1, again: 0, hard: 0, good: 1, easy: 0,
        };
        const history: HistoryRow = {
            identityKey: 'history-1', word: 'bank', targetLang: 'en', lookedUpAt: 1, updatedAt: 1,
        };
        const sense: SenseRow = {
            id: 'sense-1', scope: 'scope', provenance: 'ai-generated', equivalents: [], aliases: [],
        };
        const meta: MetaEntry = {key: 'test-meta', value: 'test-value'};

        await db.words.put(word);
        await db.reviews.put(review);
        await db.daily.put(daily);
        await db.history.put(history);
        await db.senses.put(sense);
        await db.meta.put(meta);

        const backup = await createLocalBackup();

        expect(backup).toMatchObject({
            format: 'vocabuild-backup',
            version: 1,
            data: {
                words: [word],
                reviews: [review],
                daily: [daily],
                history: [history],
                senses: [sense],
                meta: expect.arrayContaining([meta]),
            },
        });
        expect(backup.createdAt).toEqual(expect.any(String));
    });
});

describe('mergeLocalBackups', () => {
    const day = '2026-01-01';
    const firstReviewAt = Date.parse('2026-01-01T00:00:00.000Z');

    function storedWord(id: string, updatedAt: number, translation = 'bank translation'): WordRow {
        return {
            ...makeWord(id, 'bank'),
            translation,
            identityKey: `identity-${id}`,
            createdAt: updatedAt,
            updatedAt,
            dueAtMs: updatedAt + 1000,
            dueFlag: 0,
        };
    }

    function storedReview(
        id: string,
        wordId: string,
        reviewedAtMs: number,
        rating: ReviewRow['rating'] = 'good',
    ): ReviewRow {
        const reviewedAt = new Date(reviewedAtMs).toISOString();
        return {
            id,
            wordId,
            term: 'bank',
            rating,
            state: 1,
            due: new Date(reviewedAtMs + 1000).toISOString(),
            stability: 1,
            difficulty: 1,
            scheduledDays: 1,
            reviewedAt,
            reviewedAtMs,
            day,
        };
    }

    function backup(
        words: WordRow[],
        reviews: ReviewRow[],
        daily: DailyReviewStats[],
        createdAt: string,
    ): LocalBackup {
        return {
            format: 'vocabuild-backup' as const,
            version: 1 as const,
            createdAt,
            data: {words, reviews, daily, history: [], senses: [], meta: []},
        };
    }

    beforeEach(async () => {
        vi.stubGlobal('window', {confirm: vi.fn(() => true), localStorage: localStorageMock});
        vi.stubGlobal('chrome', undefined);
        const db = getLocalDatabase();
        await Promise.all([
            db.words.clear(),
            db.reviews.clear(),
            db.daily.clear(),
            db.history.clear(),
            db.senses.clear(),
            db.meta.clear(),
        ]);
        await db.meta.bulkPut([
            {key: 'legacy-words-migrated', value: true},
            {key: 'legacy-history-migrated', value: true},
            {key: 'logs-backfilled', value: true},
        ]);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('merges multiple backups without double-counting overlapping reviews', async () => {
        const olderWord = storedWord('word-1', firstReviewAt - 1000, 'old translation');
        const newerWord = storedWord('word-1', firstReviewAt, 'new translation');
        const olderReview = storedReview('review-1', 'word-1', firstReviewAt, 'good');
        const newerReview = storedReview('review-1', 'word-1', firstReviewAt + 1000, 'easy');
        const secondReview = storedReview('review-2', 'word-1', firstReviewAt + 2000, 'good');
        const olderBackup = backup(
            [olderWord],
            [olderReview],
            [{day, reviews: 1, again: 0, hard: 0, good: 1, easy: 0}],
            '2026-01-01T00:00:00.000Z',
        );
        const newerBackup = backup(
            [newerWord],
            [newerReview, secondReview],
            [{day, reviews: 2, again: 0, hard: 0, good: 1, easy: 1}],
            '2026-01-02T00:00:00.000Z',
        );

        await mergeLocalBackups([olderBackup, newerBackup]);

        const db = getLocalDatabase();
        expect(await db.words.toArray()).toHaveLength(1);
        expect(await db.words.get('word-1')).toMatchObject({updatedAt: newerWord.updatedAt});
        expect(await db.reviews.toArray()).toHaveLength(2);
        expect(await db.reviews.get('review-1')).toMatchObject({rating: 'easy'});
        expect(await db.daily.get(day)).toMatchObject({
            reviews: 2,
            again: 0,
            hard: 0,
            good: 1,
            easy: 1,
        });
    });

    it('keeps newer current rows and adds records that only exist in a backup', async () => {
        const db = getLocalDatabase();
        const currentWord = storedWord('word-1', firstReviewAt + 5000, 'current translation');
        const oldBackupWord = storedWord('word-1', firstReviewAt, 'old translation');
        const backupOnlyWord = storedWord('word-2', firstReviewAt + 1000, 'backup translation');
        await db.words.put(currentWord);

        await mergeLocalBackups([
            backup(
                [oldBackupWord, backupOnlyWord],
                [],
                [],
                '2026-01-01T00:00:00.000Z',
            ),
        ]);

        expect(await db.words.toArray()).toHaveLength(2);
        expect(await db.words.get('word-1')).toMatchObject({translation: 'current translation'});
        expect(await db.words.get('word-2')).toMatchObject({translation: 'backup translation'});
    });

    it('rejects a malformed backup before changing existing data', async () => {
        const db = getLocalDatabase();
        const currentWord = storedWord('word-1', firstReviewAt);
        await db.words.put(currentWord);

        const validBackup = backup(
            [storedWord('word-2', firstReviewAt + 1000)],
            [],
            [],
            '2026-01-02T00:00:00.000Z',
        );
        await expect(mergeLocalBackups([validBackup, {format: 'not-a-backup'}])).rejects.toThrow();

        expect(await db.words.toArray()).toEqual([currentWord]);
        expect(await db.reviews.count()).toBe(0);
    });

    it('deduplicates a word across device IDs and remaps its reviews', async () => {
        const oldWord = storedWord('device-a', firstReviewAt, 'old translation');
        oldWord.identityKey = 'shared-identity';
        const newWord = storedWord('device-b', firstReviewAt + 1000, 'new translation');
        newWord.identityKey = 'shared-identity';
        const review = storedReview('review-1', 'device-a', firstReviewAt + 2000, 'good');
        const oldBackup = backup(
            [oldWord],
            [review],
            [{day, reviews: 1, again: 0, hard: 0, good: 1, easy: 0}],
            '2026-01-01T00:00:00.000Z',
        );
        const newBackup = backup(
            [newWord],
            [],
            [],
            '2026-01-02T00:00:00.000Z',
        );

        await mergeLocalBackups([oldBackup, newBackup]);

        const db = getLocalDatabase();
        expect(await db.words.toArray()).toHaveLength(1);
        expect(await db.words.get('device-a')).toBeUndefined();
        expect(await db.words.get('device-b')).toMatchObject({translation: 'new translation'});
        expect(await db.reviews.get('review-1')).toMatchObject({wordId: 'device-b'});
        expect(await db.daily.get(day)).toMatchObject({reviews: 1, good: 1});
    });

    it('uses the newest review version when snapshot timestamps disagree', async () => {
        const oldWord = storedWord('word-1', firstReviewAt + 10000, 'older snapshot');
        const newWord = storedWord('word-1', firstReviewAt + 1000, 'newer review snapshot');
        const oldReview = storedReview('review-1', 'word-1', firstReviewAt, 'good');
        const newReview = storedReview('review-1', 'word-1', firstReviewAt + 2000, 'easy');
        const oldSnapshot = backup(
            [oldWord],
            [oldReview],
            [{day, reviews: 1, again: 0, hard: 0, good: 1, easy: 0}],
            '2026-01-03T00:00:00.000Z',
        );
        const newSnapshot = backup(
            [newWord],
            [newReview],
            [{day, reviews: 1, again: 0, hard: 0, good: 0, easy: 1}],
            '2026-01-01T00:00:00.000Z',
        );

        await mergeLocalBackups([oldSnapshot, newSnapshot]);

        const db = getLocalDatabase();
        expect(await db.reviews.get('review-1')).toMatchObject({rating: 'easy'});
        expect(await db.daily.get(day)).toMatchObject({
            reviews: 1,
            again: 0,
            hard: 0,
            good: 0,
            easy: 1,
        });
    });

    it('does not double-count aggregate-only daily rows when reviews are restored', async () => {
        const db = getLocalDatabase();
        await db.daily.put({day, reviews: 2, again: 0, hard: 0, good: 2, easy: 0});
        const review = storedReview('review-1', 'word-1', firstReviewAt, 'good');
        const snapshot = backup(
            [storedWord('word-1', firstReviewAt)],
            [review],
            [{day, reviews: 2, again: 0, hard: 0, good: 2, easy: 0}],
            '2026-01-02T00:00:00.000Z',
        );

        await mergeLocalBackups([snapshot]);

        expect(await db.daily.get(day)).toMatchObject({reviews: 2, good: 2});
    });

    it('keeps the newest history row for each identity', async () => {
        const db = getLocalDatabase();
        const currentHistory: HistoryRow = {
            identityKey: 'history-1',
            word: 'current',
            targetLang: 'en',
            lookedUpAt: firstReviewAt + 5000,
            updatedAt: firstReviewAt + 5000,
        };
        const oldHistory: HistoryRow = {
            ...currentHistory,
            word: 'old',
            lookedUpAt: firstReviewAt,
            updatedAt: firstReviewAt,
        };
        const newHistory: HistoryRow = {
            ...currentHistory,
            identityKey: 'history-2',
            word: 'new',
            lookedUpAt: firstReviewAt + 1000,
            updatedAt: firstReviewAt + 1000,
        };
        await db.history.put(currentHistory);
        const snapshot = backup([], [], [], '2026-01-01T00:00:00.000Z');
        snapshot.data.history = [oldHistory, newHistory];

        await mergeLocalBackups([snapshot]);

        expect(await db.history.get('history-1')).toMatchObject({word: 'current'});
        expect(await db.history.get('history-2')).toMatchObject({word: 'new'});
    });
});
