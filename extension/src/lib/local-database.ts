import Dexie, { type Table } from 'dexie';
import { buildWordIdentityKey } from './word-identity';

import type { FSRSReviewLogEntry, ReviewGrade } from './fsrs';
import { getLocalDateKey } from './story-generator';
import type { Word } from './vocab-data';

/**
 * Single IndexedDB database that owns every locally stored record the review
 * flow touches. Keeping words and review history in one database is what makes
 * the "grade a card + record the review" update a real transaction.
 */

export const DB_NAME = 'vocabuild-vocab';
export const LEGACY_HISTORY_DB_NAME = 'vocabuild-history';

export interface WordRow extends Omit<Word, 'identityKey'> {
  identityKey: string;
  createdAt: number;
  updatedAt: number;
}

export interface MetaEntry {
  key: string;
  value: unknown;
}

/** A stored review event, with the pre-review word snapshot needed to undo it. */
export interface ReviewRow extends FSRSReviewLogEntry {
  reviewedAtMs: number;
  day: string;
  previousWord?: Word;
}

/** Aggregated review counts for one local calendar day. */
export interface DailyReviewStats {
  day: string;
  reviews: number;
  again: number;
  hard: number;
  good: number;
  easy: number;
}

const RATING_FIELDS: Record<ReviewGrade, Exclude<keyof DailyReviewStats, 'day' | 'reviews'>> = {
  again: 'again',
  hard: 'hard',
  good: 'good',
  easy: 'easy',
};

class LocalDatabase extends Dexie {
  words!: Table<WordRow, string>;
  meta!: Table<MetaEntry, string>;
  reviews!: Table<ReviewRow, string>;
  daily!: Table<DailyReviewStats, string>;

  constructor() {
    super(DB_NAME);
    this.version(1).stores({
      words: 'id, identityKey, createdAt, updatedAt, status',
      meta: 'key',
    });
    this.version(2).stores({
      words: 'id, identityKey, createdAt, updatedAt, status',
      meta: 'key',
      reviews: 'id, reviewedAtMs, day, wordId',
      daily: 'day',
    });
    this.version(3).stores({
      words: 'id, identityKey, createdAt, updatedAt, status, [createdAt+id]',
      meta: 'key',
      reviews: 'id, reviewedAtMs, day, wordId',
      daily: 'day',
    });
    this.version(4)
      .stores({
        words: 'id, identityKey, createdAt, updatedAt, status, [createdAt+id]',
        meta: 'key',
        reviews: 'id, reviewedAtMs, day, wordId',
        daily: 'day',
      })
      .upgrade(async (tx) => {
        const wordsTable = tx.table<WordRow, string>('words');
        const rows = await wordsTable.toArray();
        // Sort so the primary record (more reps, or earlier createdAt) claims the canonical key first.
        rows.sort((a, b) => {
          const repsDiff = (b.fsrs?.reps ?? 0) - (a.fsrs?.reps ?? 0);
          if (repsDiff !== 0) return repsDiff;
          return (a.createdAt ?? 0) - (b.createdAt ?? 0);
        });
        const seenKeys = new Set<string>();
        for (const row of rows) {
          const baseKey = buildWordIdentityKey({
            sourceLanguage: row.language,
            targetLanguage: row.targetLanguage,
            lemma: row.lemma?.trim() || row.term,
            sense: row.sense ?? row.definition ?? row.translation,
          });
          const nextKey = seenKeys.has(baseKey) ? `${baseKey}#${row.id}` : baseKey;
          seenKeys.add(nextKey);
          if (row.identityKey !== nextKey) {
            await wordsTable.put({ ...row, identityKey: nextKey });
          }
        }
      });
  }
}

let database: LocalDatabase | null = null;

export function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function getLocalDatabase(): LocalDatabase {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB is unavailable in this context.');
  }
  if (!database) database = new LocalDatabase();
  return database;
}

export function toReviewRow(
  log: FSRSReviewLogEntry,
  previousWord?: Word,
): ReviewRow | null {
  if (!log || typeof log !== 'object') return null;
  if (
    typeof log.id !== 'string' ||
    !log.id.trim() ||
    typeof log.wordId !== 'string' ||
    !log.wordId.trim() ||
    typeof log.term !== 'string' ||
    !log.term.trim() ||
    !['again', 'hard', 'good', 'easy'].includes(log.rating) ||
    typeof log.due !== 'string' ||
    typeof log.reviewedAt !== 'string'
  ) {
    return null;
  }

  const reviewedAtMs = Date.parse(log.reviewedAt);
  const dueMs = Date.parse(log.due);
  if (!Number.isFinite(reviewedAtMs) || !Number.isFinite(dueMs)) return null;

  const numericFields = [
    log.state,
    log.stability,
    log.difficulty,
    log.scheduledDays,
  ];
  if (
    !numericFields.every(
      (value) =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0,
    ) ||
    !Number.isInteger(log.state) ||
    log.state < 0 ||
    log.state > 3
  ) {
    return null;
  }

  if (
    log.durationMs !== undefined &&
    (typeof log.durationMs !== 'number' ||
      !Number.isFinite(log.durationMs) ||
      log.durationMs < 0)
  ) {
    return null;
  }

  return {
    ...log,
    reviewedAtMs,
    day: getLocalDateKey(new Date(reviewedAtMs)),
    ...(previousWord ? {previousWord} : {}),
  };
}

export function emptyDailyStats(day: string): DailyReviewStats {
  return { day, reviews: 0, again: 0, hard: 0, good: 0, easy: 0 };
}

export function addDailyReview(stats: DailyReviewStats, rating: ReviewGrade): void {
  if (
    !Object.prototype.hasOwnProperty.call(
      RATING_FIELDS,
      rating,
    )
  ) {
    throw new Error('Invalid review rating.');
  }

  const field = RATING_FIELDS[rating];

  stats.reviews += 1;
  stats[field] += 1;
}

/** Inverse of `addDailyReview`; counters never drop below zero. */
export function removeDailyReview(stats: DailyReviewStats, rating: ReviewGrade): DailyReviewStats {
  if (
    !Object.prototype.hasOwnProperty.call(
      RATING_FIELDS,
      rating,
    )
  ) {
    throw new Error('Invalid review rating.');
  }

  const next: DailyReviewStats = { ...stats };
  next.reviews = Math.max(0, next.reviews - 1);
  const field = RATING_FIELDS[rating];
  next[field] = Math.max(0, next[field] - 1);
  return next;
}
