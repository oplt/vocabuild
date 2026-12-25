// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DB_NAME,
  getLocalDatabase,
  LEGACY_HISTORY_DB_NAME,
} from '../src/lib/local-database';
import { getReviewHistoryTotals } from '../src/lib/review-history';

describe('legacy review-history migration reconciliation', () => {
  afterEach(async () => {
    await Dexie.delete(DB_NAME);
    await Dexie.delete(LEGACY_HISTORY_DB_NAME);
  });

  it('does not double-count overlapping review IDs while preserving aggregate-only legacy days', async () => {
    const db = getLocalDatabase();
    await db.open();
    await db.reviews.add({
      id: 'rev_overlap',
      wordId: 'w_1',
      term: 'huis',
      rating: 'good',
      state: 2,
      due: '2026-01-02T00:00:00.000Z',
      reviewedAt: '2026-01-01T10:00:00.000Z',
      reviewedAtMs: Date.parse('2026-01-01T10:00:00.000Z'),
      day: '2026-01-01',
      stability: 2,
      difficulty: 5,
      scheduledDays: 1,
      elapsedDays: 0,
      lapses: 0,
    });
    await db.daily.put({
      day: '2026-01-01',
      reviews: 1,
      again: 0,
      hard: 0,
      good: 1,
      easy: 0,
    });

    const legacy = new Dexie(LEGACY_HISTORY_DB_NAME);
    legacy.version(1).stores({
      reviews: 'id, reviewedAtMs, day, wordId',
      daily: 'day',
      meta: 'key',
    });
    await legacy.open();
    await legacy.table('reviews').bulkAdd([
      {
        id: 'rev_overlap',
        wordId: 'w_1',
        term: 'huis',
        rating: 'good',
        state: 2,
        due: '2026-01-02T00:00:00.000Z',
        reviewedAt: '2026-01-01T10:00:00.000Z',
        reviewedAtMs: Date.parse('2026-01-01T10:00:00.000Z'),
        day: '2026-01-01',
        stability: 2,
        difficulty: 5,
        scheduledDays: 1,
        elapsedDays: 0,
        lapses: 0,
      },
      {
        id: 'rev_legacy_only',
        wordId: 'w_2',
        term: 'boom',
        rating: 'easy',
        state: 2,
        due: '2026-01-05T00:00:00.000Z',
        reviewedAt: '2026-01-01T11:00:00.000Z',
        reviewedAtMs: Date.parse('2026-01-01T11:00:00.000Z'),
        day: '2026-01-01',
        stability: 5,
        difficulty: 3,
        scheduledDays: 4,
        elapsedDays: 0,
        lapses: 0,
      },
    ]);
    await legacy.table('daily').bulkPut([
      {
        day: '2026-01-01',
        reviews: 2,
        again: 0,
        hard: 0,
        good: 1,
        easy: 1,
      },
      {
        day: '2025-12-31',
        reviews: 3,
        again: 1,
        hard: 0,
        good: 2,
        easy: 0,
      },
    ]);
    legacy.close();

    // Concurrent calls should not double-count
    const [totalsA, totalsB] = await Promise.all([
      getReviewHistoryTotals(),
      getReviewHistoryTotals(),
    ]);

    expect(totalsA.reviews).toBe(5);
    expect(totalsA.byRating).toEqual({ again: 1, hard: 0, good: 3, easy: 1 });
    expect(totalsB).toEqual(totalsA);
  });
});
