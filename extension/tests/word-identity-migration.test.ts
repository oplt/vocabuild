// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { DB_NAME, getLocalDatabase } from '../src/lib/local-database';
import type { LookupResult } from '../src/lib/types';
import {
  buildWordIdentityKey,
  IDENTITY_KEY_VERSION,
  lookupResultToWord,
} from '../src/lib/word-identity';

describe('word-identity v2 and Dexie v4 migration', () => {
  afterEach(async () => {
    await Dexie.delete(DB_NAME);
  });

  it('preserves lemma, provenance, NFC normalization, and case-sensitive lemmas in v2 keys', () => {
    const baseResult: LookupResult = {
      word: 'liefen',
      lemma: 'lopen',
      language: 'NL',
      meanings: [],
      examples: [{ sentence: 'Wij liepen naar huis.', translation: 'We walked home.' }],
      sense_summary: 'to walk',
    };

    const word = lookupResultToWord(baseResult, 'en', 'Web lookup', new Date(), {
      sourceSentence: 'Gisteren liepen we naar het station.',
      sourceUrl: 'https://example.test/article',
      sourceTitle: 'Example Article',
    });

    expect(word.lemma).toBe('lopen');
    expect(word.sourceSentence).toBe('Gisteren liepen we naar het station.');
    expect(word.sourceUrl).toBe('https://example.test/article');
    expect(word.sourceTitle).toBe('Example Article');
    expect(word.language).toBe('NL');
    expect(word.targetLanguage).toBe('en');
    // Unverified legacy snapshots retain their v2 identity until refreshed.
    expect(word.identityKey).toBe(JSON.stringify(['v2', 'nl', 'en', 'lopen', 'to walk']));
    expect(word.senseId).toBeUndefined();

    // Case-sensitive lemma (e.g. German nouns vs verbs)
    const lowerKey = buildWordIdentityKey({
      sourceLanguage: 'de',
      targetLanguage: 'en',
      lemma: 'essen',
      sense: 'to eat',
    });
    const upperKey = buildWordIdentityKey({
      sourceLanguage: 'de',
      targetLanguage: 'en',
      lemma: 'Essen',
      sense: 'food',
    });
    expect(lowerKey).not.toBe(upperKey);

    // NFC normalization
    const nfdKey = buildWordIdentityKey({
      sourceLanguage: 'fr',
      targetLanguage: 'en',
      lemma: 'cafe\u0301',
      sense: 'coffee',
    });
    const nfcKey = buildWordIdentityKey({
      sourceLanguage: 'fr',
      targetLanguage: 'en',
      lemma: 'café',
      sense: 'coffee',
    });
    expect(nfdKey).toBe(nfcKey);
  });

  it('migrates v3 records to v4, preserving FSRS history and resolving duplicate collisions', async () => {
    // Seed a v3 database directly
    const legacyDb = new Dexie(DB_NAME);
    legacyDb.version(3).stores({
      words: 'id, identityKey, createdAt, updatedAt, status, [createdAt+id]',
      meta: 'key',
      reviews: 'id, reviewedAtMs, day, wordId',
      daily: 'day',
    });
    await legacyDb.open();

    await legacyDb.table('words').bulkAdd([
      {
        id: 'w_old_low_reps',
        term: 'gezellig',
        translation: 'cozy',
        language: 'nl',
        targetLanguage: 'en',
        identityKey: 'nl|en|gezellig|cozy',
        status: 'learning',
        strength: 10,
        dueInDays: 1,
        lapses: 0,
        source: 'Web lookup',
        tags: ['nl'],
        fsrs: { due: '2026-01-01T00:00:00.000Z', stability: 1, difficulty: 5, scheduled_days: 1, learning_steps: 0, reps: 1, lapses: 0, state: 1 },
        createdAt: 100,
        updatedAt: 100,
      },
      {
        id: 'w_dup_high_reps',
        term: 'gezellig',
        translation: 'cozy',
        language: 'nl',
        targetLanguage: 'en',
        identityKey: 'nl|en|gezellig|cozy',
        status: 'review',
        strength: 80,
        dueInDays: 7,
        lapses: 0,
        source: 'Web lookup',
        tags: ['nl'],
        fsrs: { due: '2026-01-10T00:00:00.000Z', stability: 7, difficulty: 4, scheduled_days: 7, learning_steps: 0, reps: 5, lapses: 0, state: 2 },
        createdAt: 200,
        updatedAt: 200,
      },
      {
        id: 'w_fr',
        term: 'bonjour',
        translation: 'hello',
        language: 'fr',
        targetLanguage: 'en',
        identityKey: 'fr|en|bonjour|hello',
        status: 'new',
        strength: 0,
        dueInDays: 0,
        lapses: 0,
        source: 'Web lookup',
        tags: ['fr'],
        createdAt: 300,
        updatedAt: 300,
      },
    ]);
    await legacyDb.table('reviews').add({
      id: 'rev_1',
      wordId: 'w_dup_high_reps',
      term: 'gezellig',
      rating: 'good',
      state: 2,
      due: '2026-01-10T00:00:00.000Z',
      reviewedAt: '2026-01-03T00:00:00.000Z',
      reviewedAtMs: Date.parse('2026-01-03T00:00:00.000Z'),
      day: '2026-01-03',
      stability: 7,
      difficulty: 4,
      scheduledDays: 7,
      elapsedDays: 3,
      lapses: 0,
      previousWord: {
        id: 'w_dup_high_reps', term: 'gezellig', translation: 'cozy',
        fsrs: { due: '2026-01-03T00:00:00.000Z', reps: 4 },
      },
    });
    legacyDb.close();

    // Open with getLocalDatabase() to trigger v4 upgrade
    const db = getLocalDatabase();
    await db.open();

    const words = await db.words.toArray();
    const byId = new Map(words.map((w) => [w.id, w]));

    const expectedNlKey = JSON.stringify(['v3', 'nl', 'en', 'gezellig', '', 'legacy:w_dup_high_reps']);
    const expectedFrKey = JSON.stringify(['v3', 'fr', 'en', 'bonjour', '', 'legacy:w_fr']);

    expect(byId.get('w_dup_high_reps')?.identityKey).toBe(expectedNlKey);
    expect(byId.get('w_dup_high_reps')?.fsrs?.reps).toBe(5);
    expect(byId.get('w_old_low_reps')?.identityKey).toBe(
      JSON.stringify(['v3', 'nl', 'en', 'gezellig', '', 'legacy:w_old_low_reps']),
    );
    expect(byId.get('w_old_low_reps')?.fsrs?.due).toBe('2026-01-01T00:00:00.000Z');
    expect(byId.get('w_fr')?.identityKey).toBe(expectedFrKey);

    const reviews = await db.reviews.toArray();
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.wordId).toBe('w_dup_high_reps');
    expect(reviews[0]?.previousWord).toEqual({
      id: 'w_dup_high_reps', term: 'gezellig', translation: 'cozy',
      fsrs: { due: '2026-01-03T00:00:00.000Z', reps: 4 },
    });

    db.close();
  });
});
