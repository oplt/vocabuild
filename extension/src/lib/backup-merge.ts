import {
    emptyDailyStats,
    type DailyReviewStats,
    type HistoryRow,
    type MetaEntry,
    type ReviewRow,
    type SenseRow,
    type WordRow,
} from './local-database';
import type {Word} from './vocab-data';

export const LOCAL_BACKUP_FORMAT = 'vocabuild-backup' as const;
export const LOCAL_BACKUP_VERSION = 1 as const;

export interface LocalBackup {
    format: typeof LOCAL_BACKUP_FORMAT;
    version: typeof LOCAL_BACKUP_VERSION;
    createdAt: string;
    data: {
        words: WordRow[];
        reviews: ReviewRow[];
        daily: DailyReviewStats[];
        history: HistoryRow[];
        senses: SenseRow[];
        meta: MetaEntry[];
    };
}

export type BackupData = LocalBackup['data'];

type Versioned<T> = {row: T; order: number};
type Source = {data: BackupData; order: number};

const RATING_FIELDS = ['again', 'hard', 'good', 'easy'] as const;

function chooseNewer<T>(
    candidate: Versioned<T>,
    existing: Versioned<T> | undefined,
    timestamp: (row: T) => number,
): Versioned<T> {
    if (!existing) return candidate;
    const difference = timestamp(candidate.row) - timestamp(existing.row);
    // Current data has order -1 and earlier files have lower order numbers.
    // On an exact tie, preserve the existing/current record.
    return difference > 0 || (difference === 0 && candidate.order < existing.order)
        ? candidate
        : existing;
}

function identityForWord(word: WordRow): string {
    return word.identityKey || word.id;
}

function remapPreviousWord(
    word: Word | undefined,
    canonicalWords: ReadonlyMap<string, WordRow>,
): Word | undefined {
    if (!word) return undefined;
    const canonical = canonicalWords.get(word.id);
    return canonical
        ? {...word, id: canonical.id, identityKey: canonical.identityKey}
        : word;
}

/**
 * Merge already validated snapshots without performing any I/O.
 *
 * Daily rows can contain aggregate-only history. Each snapshot has its known
 * reviews removed before its remaining counts are retained, and canonical
 * reviews are then added once. Taking the largest remaining counts per day,
 * rather than summing snapshots, avoids counting overlapping history twice.
 */
export function mergeBackupData(
    current: BackupData,
    backups: readonly LocalBackup[],
): {data: BackupData; obsoleteWordIds: string[]} {
    const sources: Source[] = [
        {data: current, order: -1},
        ...backups.map((backup, order) => ({data: backup.data, order})),
    ];

    const wordsById = new Map<string, Versioned<WordRow>>();
    for (const source of sources) {
        for (const row of source.data.words) {
            const candidate = {row, order: source.order};
            wordsById.set(
                row.id,
                chooseNewer(candidate, wordsById.get(row.id), (word) => word.updatedAt),
            );
        }
    }

    // A backup can contain the same semantic word under a different device ID.
    // Keep the newest row and remember how to remap review references.
    const wordsByIdentity = new Map<string, Versioned<WordRow>>();
    for (const candidate of wordsById.values()) {
        const key = identityForWord(candidate.row);
        wordsByIdentity.set(
            key,
            chooseNewer(candidate, wordsByIdentity.get(key), (word) => word.updatedAt),
        );
    }
    const canonicalByOriginalId = new Map<string, WordRow>();
    for (const candidate of wordsById.values()) {
        const canonical = wordsByIdentity.get(identityForWord(candidate.row));
        if (canonical) canonicalByOriginalId.set(candidate.row.id, canonical.row);
    }
    const obsoleteWordIds = [...wordsById.keys()].filter((id) => {
        const canonical = canonicalByOriginalId.get(id);
        return canonical !== undefined && canonical.id !== id;
    });

    const reviewsById = new Map<string, Versioned<ReviewRow>>();
    for (const source of sources) {
        for (const row of source.data.reviews) {
            const previousWord = remapPreviousWord(row.previousWord, canonicalByOriginalId);
            const mapped = {
                ...row,
                wordId: canonicalByOriginalId.get(row.wordId)?.id ?? row.wordId,
                ...(previousWord ? {previousWord} : {}),
            };
            const candidate = {row: mapped, order: source.order};
            reviewsById.set(
                row.id,
                chooseNewer(candidate, reviewsById.get(row.id), (review) => review.reviewedAtMs),
            );
        }
    }

    const historyByIdentity = new Map<string, Versioned<HistoryRow>>();
    for (const source of sources) {
        for (const row of source.data.history) {
            const key = row.identityKey || `${row.word}:${row.targetLang}`;
            const candidate = {row, order: source.order};
            historyByIdentity.set(
                key,
                chooseNewer(candidate, historyByIdentity.get(key), (entry) => entry.updatedAt),
            );
        }
    }

    // Senses and metadata have no progress timestamp. Prefer the current row,
    // then the first backup, while retaining records that are only in a backup.
    const sensesById = new Map<string, SenseRow>();
    const metaByKey = new Map<string, MetaEntry>();
    for (const source of sources) {
        for (const row of source.data.senses) {
            if (!sensesById.has(row.id)) sensesById.set(row.id, row);
        }
        for (const row of source.data.meta) {
            if (!metaByKey.has(row.key)) metaByKey.set(row.key, row);
        }
    }

    const canonicalReviews = [...reviewsById.values()].map(({row}) => row);
    const countReviews = (reviews: readonly ReviewRow[]): Map<string, DailyReviewStats> => {
        const counts = new Map<string, DailyReviewStats>();
        for (const review of reviews) {
            const bucket = counts.get(review.day) ?? emptyDailyStats(review.day);
            bucket.reviews += 1;
            bucket[review.rating] += 1;
            counts.set(review.day, bucket);
        }
        return counts;
    };
    const canonicalByDay = countReviews(canonicalReviews);
    const aggregateByDay = new Map<string, DailyReviewStats>();

    for (const source of sources) {
        const sourceIds = new Set(source.data.reviews.map((review) => review.id));
        const ownCounts = countReviews(source.data.reviews);
        const outsideCounts = countReviews(
            canonicalReviews.filter((review) => !sourceIds.has(review.id)),
        );
        for (const row of source.data.daily) {
            const own = ownCounts.get(row.day);
            const outside = outsideCounts.get(row.day);
            const residual = emptyDailyStats(row.day);
            residual.reviews = Math.max(
                0,
                row.reviews - (own?.reviews ?? 0) - (outside?.reviews ?? 0),
            );
            for (const field of RATING_FIELDS) {
                residual[field] = Math.max(
                    0,
                    row[field] - (own?.[field] ?? 0) - (outside?.[field] ?? 0),
                );
            }
            const existing = aggregateByDay.get(row.day);
            if (!existing) {
                aggregateByDay.set(row.day, residual);
                continue;
            }
            existing.reviews = Math.max(existing.reviews, residual.reviews);
            for (const field of RATING_FIELDS) {
                existing[field] = Math.max(existing[field], residual[field]);
            }
        }
    }

    const dailyByDay = new Map<string, DailyReviewStats>();
    for (const [day, residual] of aggregateByDay) dailyByDay.set(day, {...residual});
    for (const [day, canonical] of canonicalByDay) {
        const target = dailyByDay.get(day) ?? emptyDailyStats(day);
        target.reviews += canonical.reviews;
        for (const field of RATING_FIELDS) target[field] += canonical[field];
        dailyByDay.set(day, target);
    }
    for (const stats of dailyByDay.values()) {
        const ratingTotal = RATING_FIELDS.reduce((total, field) => total + stats[field], 0);
        stats.reviews = Math.max(stats.reviews, ratingTotal);
    }

    return {
        data: {
            words: [...wordsByIdentity.values()].map(({row}) => row),
            reviews: canonicalReviews,
            daily: [...dailyByDay.values()],
            history: [...historyByIdentity.values()].map(({row}) => row),
            senses: [...sensesById.values()],
            meta: [...metaByKey.values()],
        },
        obsoleteWordIds,
    };
}
