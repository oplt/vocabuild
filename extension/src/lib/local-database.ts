import Dexie, { type Table } from 'dexie';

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
  previousWord: Word,
): ReviewRow | null {
  const reviewedAtMs = Date.parse(log.reviewedAt);
  if (!Number.isFinite(reviewedAtMs)) return null;
  return { ...log, reviewedAtMs, day: getLocalDateKey(new Date(reviewedAtMs)), previousWord };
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
