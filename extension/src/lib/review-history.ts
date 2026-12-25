import Dexie from 'dexie';

import {extensionStorage} from './extension-storage';
import {REVIEW_LOGS_STORAGE_KEY, type FSRSReviewLogEntry} from './fsrs';
import {
    addDailyReview,
    emptyDailyStats,
    getLocalDatabase,
    hasIndexedDb,
    LEGACY_HISTORY_DB_NAME,
    toReviewRow,
    type DailyReviewStats,
    type ReviewRow,
} from './local-database';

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

function readCount(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.floor(value))
        : 0;
}

/** Normalizes an untrusted daily row so malformed storage cannot poison totals. */
function normalizeDaily(row: Partial<DailyReviewStats> | null | undefined, day: string): DailyReviewStats {
    return {
        day,
        reviews: readCount(row?.reviews),
        again: readCount(row?.again),
        hard: readCount(row?.hard),
        good: readCount(row?.good),
        easy: readCount(row?.easy),
    };
}

function mergeIntoTotals(totals: ReviewHistoryTotals, day: DailyReviewStats): void {
    totals.reviews += readCount(day.reviews);
    totals.days += 1;
    totals.byRating.again += readCount(day.again);
    totals.byRating.hard += readCount(day.hard);
    totals.byRating.good += readCount(day.good);
    totals.byRating.easy += readCount(day.easy);
}

/**
 * Copies the review events and daily aggregates of the retired
 * `vocabuild-history` database into the shared database once. Existing rows
 * are skipped, so a repeated run cannot double-count anything.
 */
async function migrateLegacyHistoryDatabase(): Promise<void> {
    const db = getLocalDatabase();

    if (await db.meta.get(LEGACY_MIGRATION_MARKER)) return;

    let legacy: Dexie | null = null;
    try {
        legacy = new Dexie(LEGACY_HISTORY_DB_NAME);
        legacy.version(1).stores({
            reviews: 'id, reviewedAtMs, day, wordId',
            daily: 'day',
            meta: 'key',
        });

        await legacy.open();

        const reviewRows = (await legacy.table('reviews').toArray()) as unknown[];
        const dailyRows = (await legacy.table('daily').toArray()) as unknown[];

        await db.transaction('rw', db.reviews, db.daily, db.meta, async () => {
            // Prevent concurrent duplicate migration.
            if (await db.meta.get(LEGACY_MIGRATION_MARKER)) return;

            // Filter to valid ids, then bulk-fetch existing keys to avoid N+1.
            const validReviews: ReviewRow[] = [];
            for (const raw of reviewRows) {
                const row = raw as ReviewRow | null;
                if (row && typeof row.id === 'string' && row.id) {
                    validReviews.push(row);
                }
            }

            if (validReviews.length > 0) {
                const ids = validReviews.map((r) => r.id);
                const existing = await db.reviews.bulkGet(ids);
                const toPut = validReviews.filter((_, i) => existing[i] === undefined);
                if (toPut.length > 0) await db.reviews.bulkPut(toPut);
            }

            // Daily aggregates: merge all legacy days into a map, then bulkPut.
            const dailyByDay = new Map<string, DailyReviewStats>();
            for (const raw of dailyRows) {
                const legacyDay = raw as Partial<DailyReviewStats> | null;
                if (!legacyDay || typeof legacyDay.day !== 'string' || !legacyDay.day) continue;

                const day = legacyDay.day;
                const current = dailyByDay.get(day)
                    ?? normalizeDaily(await db.daily.get(day), day)
                    ?? emptyDailyStats(day);

                current.reviews += readCount(legacyDay.reviews);
                current.again += readCount(legacyDay.again);
                current.hard += readCount(legacyDay.hard);
                current.good += readCount(legacyDay.good);
                current.easy += readCount(legacyDay.easy);
                dailyByDay.set(day, current);
            }

            if (dailyByDay.size > 0) {
                await db.daily.bulkPut([...dailyByDay.values()]);
            }

            await db.meta.put({key: LEGACY_MIGRATION_MARKER, value: Date.now()});
        });
    } catch (error) {
        console.warn('[Vocabuild] Could not migrate legacy history.', error);
        throw error;
    } finally {
        // Always close the legacy connection, on success and failure alike.
        try {
            legacy?.close();
        } catch {
            // ignore close errors
        }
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
    strict = false,
): Promise<DailyReviewStats[]> {
    if (!isReviewHistoryAvailable()) return [];
    if (Number.isNaN(limit) || limit <= 0) return [];

    try {
        await ensureReviewHistoryReady();

        const query = getLocalDatabase().daily.orderBy('day').reverse();
        const rows = Number.isFinite(limit)
            ? await query.limit(Math.max(0, Math.floor(limit))).toArray()
            : await query.toArray();

        return rows.reverse().map((row) => normalizeDaily(row, row.day));
    } catch (error) {
        if (strict) throw error;
        console.warn('[Vocabuild] Could not read daily review statistics.', error);
        return [];
    }
}

/**
 * Lifetime totals derived from the daily aggregates.
 * Streams rows with a cursor to avoid materializing the whole table.
 */
export async function getReviewHistoryTotals(): Promise<ReviewHistoryTotals> {
    const totals: ReviewHistoryTotals = {
        reviews: 0,
        days: 0,
        byRating: {again: 0, hard: 0, good: 0, easy: 0},
    };

    if (!isReviewHistoryAvailable()) return totals;

    try {
        await ensureReviewHistoryReady();

        await getLocalDatabase()
            .daily.orderBy('day')
            .each((day) => {
                mergeIntoTotals(totals, normalizeDaily(day, day.day));
            });

        return totals;
    } catch (error) {
        console.warn('[Vocabuild] Could not read review history totals.', error);
        return totals;
    }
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

            // Normalize + validate first, then bulk-fetch existing ids.
            const candidates: ReviewRow[] = [];
            const seenIds = new Set<string>();
            for (const log of logs) {
                const row = toReviewRow(log);
                if (!row || seenIds.has(row.id)) continue;
                seenIds.add(row.id);
                candidates.push(row);
            }

            if (candidates.length === 0) return 0;

            const existing = await db.reviews.bulkGet(candidates.map((r) => r.id));
            const fresh = candidates.filter((_, i) => existing[i] === undefined);

            if (fresh.length > 0) {
                await db.reviews.bulkAdd(fresh);
            }

            // Aggregate daily counts from the fresh rows only.
            const byDay = new Map<string, DailyReviewStats>();
            for (const record of fresh) {
                const current = byDay.get(record.day)
                    ?? normalizeDaily(await db.daily.get(record.day), record.day)
                    ?? emptyDailyStats(record.day);
                addDailyReview(current, record.rating);
                byDay.set(record.day, current);
            }

            if (byDay.size > 0) {
                await db.daily.bulkPut([...byDay.values()]);
            }

            await db.meta.put({key: BACKFILL_MARKER, value: true});
            return fresh.length;
        });
    } catch (error) {
        console.warn('[Vocabuild] Could not backfill review history.', error);
        return 0;
    }
}

/** Reads the capped chrome.storage log list and backfills it once. */
export async function backfillReviewHistoryFromStorage(): Promise<number> {
    const stored = await extensionStorage.get<unknown>(REVIEW_LOGS_STORAGE_KEY, []);
    const logs = Array.isArray(stored)
        ? (stored as FSRSReviewLogEntry[])
        : [];
    return backfillReviewHistory(logs);
}