import Dexie from 'dexie';

import {extensionStorage} from './extension-storage';
import {REVIEW_LOGS_STORAGE_KEY, type FSRSReviewLogEntry} from './fsrs';
import {computeReviewStreak} from './review-stats';
import {streamStringKeyChunks} from './streaming';
import {getLocalDateKey} from './story-generator';
import {
    addDailyReview,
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

export interface ReviewHistorySummary {
    totals: ReviewHistoryTotals;
    reviewedToday: number;
    streakDays: number;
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

            const skippedByDay = new Map<string, DailyReviewStats>();
            if (validReviews.length > 0) {
                const ids = validReviews.map((r) => r.id);
                const existing = await db.reviews.bulkGet(ids);
                const toPut: ReviewRow[] = [];
                for (let i = 0; i < validReviews.length; i += 1) {
                    const row = validReviews[i];
                    if (!row) continue;
                    if (existing[i] === undefined) {
                        toPut.push(row);
                    } else if (typeof row.day === 'string' && row.day) {
                        const skipped = skippedByDay.get(row.day) ?? normalizeDaily(null, row.day);
                        skipped.reviews += 1;
                        if (row.rating === 'again' || row.rating === 'hard' || row.rating === 'good' || row.rating === 'easy') {
                            skipped[row.rating] += 1;
                        }
                        skippedByDay.set(row.day, skipped);
                    }
                }
                if (toPut.length > 0) await db.reviews.bulkPut(toPut);
            }

            // Daily aggregates: merge all legacy days into a map, subtracting any
            // overlapping review IDs that were already present in db.reviews.
            const dailyByDay = new Map<string, DailyReviewStats>();
            for (const raw of dailyRows) {
                const legacyDay = raw as Partial<DailyReviewStats> | null;
                if (!legacyDay || typeof legacyDay.day !== 'string' || !legacyDay.day) continue;

                const day = legacyDay.day;
                const current = dailyByDay.get(day)
                    ?? normalizeDaily(await db.daily.get(day), day);
                const skipped = skippedByDay.get(day);

                current.reviews += Math.max(0, readCount(legacyDay.reviews) - (skipped?.reviews ?? 0));
                current.again += Math.max(0, readCount(legacyDay.again) - (skipped?.again ?? 0));
                current.hard += Math.max(0, readCount(legacyDay.hard) - (skipped?.hard ?? 0));
                current.good += Math.max(0, readCount(legacyDay.good) - (skipped?.good ?? 0));
                current.easy += Math.max(0, readCount(legacyDay.easy) - (skipped?.easy ?? 0));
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

interface ReviewHistoryCollection {
    totals: ReviewHistoryTotals;
    activeDays: Set<string>;
    reviewedToday: number;
}

function emptyReviewHistoryCollection(): ReviewHistoryCollection {
    return {
        totals: {
            reviews: 0,
            days: 0,
            byRating: {again: 0, hard: 0, good: 0, easy: 0},
        },
        activeDays: new Set<string>(),
        reviewedToday: 0,
    };
}

async function collectReviewHistory(
    todayKey?: string,
    includeActiveDays = false,
    strict = false,
): Promise<ReviewHistoryCollection> {
    const collection = emptyReviewHistoryCollection();
    if (!isReviewHistoryAvailable()) return collection;

    try {
        await ensureReviewHistoryReady();
        await streamStringKeyChunks(getLocalDatabase().daily, 'day', (rows) => {
            for (const day of rows) {
                const normalized = normalizeDaily(day, day.day);
                mergeIntoTotals(collection.totals, normalized);
                if (includeActiveDays && normalized.reviews > 0) {
                    collection.activeDays.add(normalized.day);
                }
                if (todayKey !== undefined && normalized.day === todayKey) {
                    collection.reviewedToday = normalized.reviews;
                }
            }
        });
    } catch (error) {
        if (strict) throw error;
        console.warn('[Vocabuild] Could not read review history totals.', error);
    }
    return collection;
}

/**
 * Lifetime totals derived from the daily aggregates.
 * Streams rows with a cursor to avoid materializing the whole table.
 */
export async function getReviewHistoryTotals(): Promise<ReviewHistoryTotals> {
    const collection = await collectReviewHistory();
    return collection.totals;
}

/** Lifetime totals plus the today/streak values needed by dashboard stats. */
export async function getReviewHistorySummary(
    now = new Date(),
): Promise<ReviewHistorySummary> {
    const collection = await collectReviewHistory(getLocalDateKey(now), true, true);
    return {
        totals: collection.totals,
        reviewedToday: collection.reviewedToday,
        streakDays: computeReviewStreak(collection.activeDays, now),
    };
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
                    ?? normalizeDaily(await db.daily.get(record.day), record.day);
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