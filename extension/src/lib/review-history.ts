import Dexie from 'dexie';

import {extensionStorage} from './extension-storage';
import {REVIEW_LOGS_STORAGE_KEY, type FSRSReviewLogEntry} from './fsrs';
import {
    addDailyReview,
    emptyDailyStats,
    getLocalDatabase,
    hasIndexedDb,
    LEGACY_HISTORY_DB_NAME,
    type DailyReviewStats,
    type ReviewRow,
} from './local-database';
import {getLocalDateKey} from './story-generator';

/**
 * Long-term review history. Review events live in the same IndexedDB database
 * as the vocabulary (`local-database`), so applying a review and undoing one
 * are single transactions over the words, reviews and daily tables. The
 * chrome.storage log list is only a capped recent-events cache.
 */

export const BACKFILL_MARKER = 'logs-backfilled';
const LEGACY_MIGRATION_MARKER = 'legacy-history-migrated';

export type ReviewRecord = ReviewRow;
export type {DailyReviewStats};

export interface ReviewHistoryTotals {
    reviews: number;
    days: number;
    byRating: Record<'again' | 'hard' | 'good' | 'easy', number>;
}

export function isReviewHistoryAvailable(): boolean {
    return hasIndexedDb();
}

function mergeIntoTotals(totals: ReviewHistoryTotals, day: DailyReviewStats): void {
    totals.reviews += day.reviews;
    totals.days += 1;
    totals.byRating.again += day.again;
    totals.byRating.hard += day.hard;
    totals.byRating.good += day.good;
    totals.byRating.easy += day.easy;
}

function readDailyCount(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * Copies the review events and daily aggregates of the retired
 * `vocabuild-history` database into the shared database once. Existing rows
 * are skipped, so a repeated run cannot double-count anything.
 */
async function migrateLegacyHistoryDatabase(): Promise<void> {
    const db = getLocalDatabase();

    if (await db.meta.get(LEGACY_MIGRATION_MARKER)) return;

    const legacy = new Dexie(LEGACY_HISTORY_DB_NAME);

    legacy.version(1).stores({
        reviews: 'id, reviewedAtMs, day, wordId',
        daily: 'day',
        meta: 'key',
    });

    try {
        await legacy.open();

        const reviewRows = (
            await legacy.table('reviews').toArray()
        ) as unknown[];

        const dailyRows = (
            await legacy.table('daily').toArray()
        ) as unknown[];

        await db.transaction(
            'rw',
            db.reviews,
            db.daily,
            db.meta,
            async () => {
                // Prevent concurrent duplicate migration.
                if (await db.meta.get(LEGACY_MIGRATION_MARKER)) {
                    return;
                }

                for (const raw of reviewRows) {
                    const row = raw as ReviewRow | null;

                    if (!row || typeof row.id !== 'string' || !row.id) {
                        continue;
                    }

                    if (await db.reviews.get(row.id)) continue;

                    await db.reviews.put(row);
                }

                for (const raw of dailyRows) {
                    const legacyDay =
                        raw as Partial<DailyReviewStats> | null;

                    if (
                        !legacyDay ||
                        typeof legacyDay.day !== 'string' ||
                        !legacyDay.day
                    ) {
                        continue;
                    }

                    const current =
                        (await db.daily.get(legacyDay.day)) ??
                        emptyDailyStats(legacyDay.day);

                    current.reviews += readDailyCount(legacyDay.reviews);
                    current.again += readDailyCount(legacyDay.again);
                    current.hard += readDailyCount(legacyDay.hard);
                    current.good += readDailyCount(legacyDay.good);
                    current.easy += readDailyCount(legacyDay.easy);

                    await db.daily.put(current);
                }

                await db.meta.put({
                    key: LEGACY_MIGRATION_MARKER,
                    value: Date.now(),
                });
            },
        );
    } catch (error) {
      legacy.close();

      console.warn(
        '[Vocabuild] Could not migrate legacy history.',
        error,
      );

      throw error;
    }
}

let readyPromise: Promise<void> | null = null;

/** Runs the legacy-history migration at most once per context. */
export function ensureReviewHistoryReady(): Promise<void> {
    if (!isReviewHistoryAvailable()) return Promise.resolve();
    if (!readyPromise) {
        readyPromise = migrateLegacyHistoryDatabase().catch((error: unknown) => {
            readyPromise = null;
            throw error;
        });
    }
    return readyPromise;
}

/** Daily aggregates, oldest day first. */
export async function getDailyReviewStats(
    limit = 365,
): Promise<DailyReviewStats[]> {
    if (!isReviewHistoryAvailable()) return [];

    if (Number.isNaN(limit) || limit <= 0) return [];

    try {
        await ensureReviewHistoryReady();

        const query = getLocalDatabase()
            .daily
            .orderBy('day')
            .reverse();

        const rows = Number.isFinite(limit)
            ? await query
                  .limit(Math.max(0, Math.floor(limit)))
                  .toArray()
            : await query.toArray();

        return rows.reverse();
    } catch (error) {
        console.warn(
            '[Vocabuild] Could not read daily review statistics.',
            error,
        );

        return [];
    }
}

/** Lifetime totals derived from the daily aggregates. */
export async function getReviewHistoryTotals(): Promise<ReviewHistoryTotals> {
    const totals: ReviewHistoryTotals = {
        reviews: 0,
        days: 0,
        byRating: {again: 0, hard: 0, good: 0, easy: 0},
    };
    for (const day of await getDailyReviewStats(Number.POSITIVE_INFINITY)) {
        mergeIntoTotals(totals, day);
    }
    return totals;
}

/**
 * Copies the capped chrome.storage log list into IndexedDB once, so review
 * events recorded before this history existed are kept when the list rotates.
 * Events that are already stored are skipped, so a repeated run cannot
 * double-count them.
 */
export async function backfillReviewHistory(logs: FSRSReviewLogEntry[]): Promise<number> {
    if (logs.length === 0 || !isReviewHistoryAvailable()) return 0;

    try {
        await ensureReviewHistoryReady();
        const db = getLocalDatabase();
        return await db.transaction('rw', db.reviews, db.daily, db.meta, async () => {
            const marker = await db.meta.get(BACKFILL_MARKER);
            if (marker) return 0;

            const byDay = new Map<string, DailyReviewStats>();
            let imported = 0;
            for (const log of logs) {
                const reviewedAtMs = Date.parse(log.reviewedAt);
                if (!Number.isFinite(reviewedAtMs)) continue;
                const record: ReviewRow = {
                    ...log,
                    reviewedAtMs,
                    day: getLocalDateKey(new Date(reviewedAtMs)),
                };
                if (typeof record.id !== 'string' || !record.id) continue;
                if (await db.reviews.get(record.id)) continue;
                await db.reviews.add(record);
                const current = byDay.get(record.day) ?? (await db.daily.get(record.day)) ?? emptyDailyStats(record.day);
                addDailyReview(current, log.rating);
                byDay.set(record.day, current);
                imported += 1;
            }

            if (byDay.size > 0) await db.daily.bulkPut([...byDay.values()]);
            await db.meta.put({key: BACKFILL_MARKER, value: true});
            return imported;
        });
    } catch (error) {
        console.warn('[Vocabuild] Could not backfill review history.', error);
        return 0;
    }
}

/** Reads the capped chrome.storage log list and backfills it once. */
export async function backfillReviewHistoryFromStorage(): Promise<number> {
    const logs = await extensionStorage.get<FSRSReviewLogEntry[]>(REVIEW_LOGS_STORAGE_KEY, []);
    return backfillReviewHistory(logs);
}
