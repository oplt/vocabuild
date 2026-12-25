import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getLocalDatabase} from '../src/lib/local-database';
import type {Word} from '../src/lib/vocab-data';
import {
    addWord,
    addWords,
    countWords,
    getVocabularyMetadata,
    isWordSaved,
    listWords,
    listWordsPage,
    removeWord,
    replaceAllWords,
    searchWords,
    updateWord,
} from '../src/lib/vocab-storage';

function makeWord(id: string, term: string, overrides: Partial<Word> = {}): Word {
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
        ...overrides,
    };
}

function createStorageMock() {
    const values = new Map<string, string>();
    return {
        get length() {
            return values.size;
        },
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        key: (index: number) => [...values.keys()][index] ?? null,
        removeItem: (key: string) => {
            values.delete(key);
        },
        setItem: (key: string, value: string) => {
            values.set(key, String(value));
        },
    };
}

// Replacement assigns fresh storage timestamps; all other serialized word
// data, including identity and FSRS state, must survive the JSON round-trip.
function withoutStorageTimestamps(words: Word[]): Word[] {
    return words.map((word) => ({...word, createdAt: 0, updatedAt: 0}));
}

let confirmMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
    confirmMock = vi.fn(() => true);
    vi.stubGlobal('window', {
        confirm: confirmMock,
        localStorage: createStorageMock(),
    });
    // Force the extensionStorage fallback to the browser storage stub above.
    vi.stubGlobal('chrome', undefined);
    await getLocalDatabase().words.clear();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('vocabulary CRUD and identity', () => {
    it('creates, reads, updates, and removes a word', async () => {
        const created = await addWord(
            makeWord('word-1', 'Apple', {
                translation: 'appel',
                tags: ['fruit'],
            }),
        );

        expect(created).toMatchObject({
            id: 'word-1',
            term: 'Apple',
            translation: 'appel',
            tags: ['fruit'],
        });
        expect(created.identityKey).toEqual(expect.any(String));
        expect(created.fsrs).toBeDefined();
        expect(await countWords()).toBe(1);
        expect(await listWords()).toHaveLength(1);
        expect(await isWordSaved(created.identityKey!)).toBe(true);

        const updated = await updateWord({
            ...created,
            term: 'Apple pie',
            translation: 'appelgebak',
            status: 'learning',
            tags: ['bakery'],
        });

        expect(updated).toMatchObject({
            id: 'word-1',
            term: 'Apple pie',
            translation: 'appelgebak',
            status: 'learning',
            tags: ['bakery'],
        });
        expect(updated!.identityKey).not.toBe(created.identityKey);
        expect(await isWordSaved(created.identityKey!)).toBe(false);
        expect((await listWords())[0]).toMatchObject({
            id: 'word-1',
            term: 'Apple pie',
            translation: 'appelgebak',
        });
        expect(await updateWord(makeWord('missing', 'Missing'))).toBeNull();

        await removeWord('  word-1  ');

        expect(await countWords()).toBe(0);
        expect(await listWords()).toEqual([]);
        expect(await isWordSaved(updated!.identityKey!)).toBe(false);
    });

    it('rejects an invalid word without changing the deck', async () => {
        await addWord(makeWord('keep', 'Keep'));

        await expect(
            addWord(makeWord('bad', 'Bad', {translation: ''})),
        ).rejects.toThrow('Invalid vocabulary word.');

        expect((await listWords()).map((word) => word.id)).toEqual(['keep']);
    });

    it('allocates a new ID for a distinct word with a colliding ID', async () => {
        const first = await addWord(
            makeWord('shared', 'First', {translation: 'one'}),
        );
        const sameIdentity = await addWord(
            makeWord('other', 'First', {translation: 'one'}),
        );
        const second = await addWord(
            makeWord('shared', 'Second', {translation: 'two'}),
        );

        expect(sameIdentity.id).toBe(first.id);
        expect(second.id).toBe('shared_1');
        expect(await countWords()).toBe(2);
    });

    it('rejects an update that duplicates another identity without modifying either word', async () => {
        const first = await addWord(
            makeWord('first', 'Alpha', {translation: 'one'}),
        );
        const second = await addWord(
            makeWord('second', 'Beta', {translation: 'two'}),
        );

        await expect(
            updateWord({
                ...second,
                term: first.term,
                translation: first.translation,
            }),
        ).rejects.toThrow(
            'A vocabulary word with this identity already exists.',
        );

        const words = await listWords();
        expect(words.map((word) => word.id).sort()).toEqual(['first', 'second']);
        expect(words.find((word) => word.id === 'second')).toMatchObject({
            term: 'Beta',
            translation: 'two',
        });
    });
});

describe('batch and concurrent writes', () => {
    it('deduplicates a batch by identity both within the batch and against storage', async () => {
        const existing = await addWord(
            makeWord('stored', 'Apple', {translation: 'appel'}),
        );

        const result = await addWords([
            makeWord('batch-1', 'Banana', {translation: 'banaan'}),
            makeWord('duplicate-stored', 'Apple', {translation: 'appel'}),
            makeWord('duplicate-new', 'Banana', {translation: 'banaan'}),
            makeWord('batch-2', 'Cherry', {translation: 'kers'}),
        ]);

        expect(result.map((word) => word.id)).toEqual([
            'batch-1',
            existing.id,
            'batch-1',
            'batch-2',
        ]);
        expect(await countWords()).toBe(3);
        expect(await addWords([])).toEqual([]);
        expect(await countWords()).toBe(3);
    });

    it('validates an entire batch before writing any of it', async () => {
        await expect(
            addWords([
                makeWord('valid', 'Valid'),
                makeWord('bad', 'Bad', {translation: ''}),
            ]),
        ).rejects.toThrow('Invalid vocabulary word.');

        expect(await countWords()).toBe(0);
    });

    it('serializes concurrent writes with colliding IDs without losing words', async () => {
        const inputs = Array.from({length: 6}, (_, index) =>
            makeWord('concurrent', `Word ${index}`, {
                translation: `Translation ${index}`,
            }),
        );

        const saved = await Promise.all(
            inputs.map((input) => addWord(input)),
        );

        expect(new Set(saved.map((word) => word.id)).size).toBe(inputs.length);
        expect(await countWords()).toBe(inputs.length);
        expect((await getVocabularyMetadata()).identityKeys).toHaveLength(
            inputs.length,
        );
    });

    it('deduplicates concurrent writes of the same identity', async () => {
        const results = await Promise.all([
            addWord(makeWord('same', 'Same', {translation: 'same translation'})),
            addWord(
                makeWord('same-other', 'Same', {
                    translation: 'same translation',
                }),
            ),
        ]);

        expect(results[0]?.id).toBe(results[1]?.id);
        expect(await countWords()).toBe(1);
    });
});

describe('repository pagination, search, filters, and metadata', () => {
    it('returns newest-first pages without overlap', async () => {
        await addWords(
            ['one', 'two', 'three', 'four', 'five'].map((term, index) =>
                makeWord(`page-${index + 1}`, term),
            ),
        );

        expect((await listWordsPage(0, 2)).map((word) => word.id)).toEqual([
            'page-5',
            'page-4',
        ]);
        expect((await listWordsPage(1, 2)).map((word) => word.id)).toEqual([
            'page-3',
            'page-2',
        ]);
        expect((await listWordsPage(2, 2)).map((word) => word.id)).toEqual([
            'page-1',
        ]);
        expect(await listWordsPage(3, 2)).toEqual([]);
        expect(await countWords()).toBe(5);
    });

    it('uses keyset cursors with deterministic timestamp tie-breaking', async () => {
        const db = getLocalDatabase();
        await db.words.bulkPut(
            ['a', 'b', 'c'].map((id) => ({
                ...makeWord(id, id),
                identityKey: `identity-${id}`,
                createdAt: 100,
                updatedAt: 100,
            })),
        );
        await db.words.put({
            ...makeWord('d', 'd'),
            identityKey: 'identity-d',
            createdAt: 50,
            updatedAt: 50,
        });

        const first = await listWordsPage(0, 2);
        expect(first.map((word) => word.id)).toEqual(['c', 'b']);
        const last = first.at(-1)!;
        const second = await listWordsPage(1, 2, {
            createdAt: last.createdAt!,
            id: last.id,
        });

        expect(second.map((word) => word.id)).toEqual(['a', 'd']);
        await expect(
            listWordsPage(1, 2, {createdAt: Number.NaN, id: 'b'}),
        ).rejects.toThrow('Invalid vocabulary cursor.');
    });

    it('combines query, status, tag, and due filters before pagination', async () => {
        await addWords([
            makeWord('repo-new', 'Apple', {
                translation: 'appel',
                status: 'new',
                tags: ['fruit', 'red'],
            }),
            makeWord('repo-due', 'Banana', {
                translation: 'gele banaan',
                status: 'learning',
                dueInDays: 0,
                tags: ['fruit'],
            }),
            makeWord('repo-future', 'Cherry', {
                translation: 'kers',
                status: 'learning',
                dueInDays: 5,
                tags: ['fruit'],
            }),
            makeWord('repo-mastered', 'Date', {
                translation: 'datum',
                status: 'mastered',
                dueInDays: 10,
                tags: ['time'],
            }),
        ]);

        expect(
            (await searchWords({query: '  APP  '})).words.map((word) => word.id),
        ).toEqual(['repo-new']);
        expect(
            (await searchWords({query: 'GELE'})).words.map((word) => word.id),
        ).toEqual(['repo-due']);

        const due = await searchWords({
            status: 'learning',
            tag: 'fruit',
            due: true,
        });
        expect(due.total).toBe(1);
        expect(due.words.map((word) => word.id)).toEqual(['repo-due']);

        const firstPage = await searchWords({
            status: 'learning',
            tag: 'fruit',
            page: 0,
            pageSize: 1,
        });
        expect(firstPage.total).toBe(2);
        expect(firstPage.words.map((word) => word.id)).toEqual(['repo-future']);

        const secondPage = await searchWords({
            status: 'learning',
            tag: 'fruit',
            page: 1,
            pageSize: 1,
        });
        expect(secondPage.total).toBe(2);
        expect(secondPage.words.map((word) => word.id)).toEqual(['repo-due']);
    });

    it('collects sorted unique tags and all stored identity keys', async () => {
        const saved = await addWords([
            makeWord('meta-1', 'Apple', {
                translation: 'appel',
                tags: ['fruit', 'red'],
            }),
            makeWord('meta-2', 'Banana', {
                translation: 'banaan',
                tags: ['fruit'],
            }),
            makeWord('meta-3', 'Date', {
                translation: 'datum',
                tags: ['time'],
            }),
        ]);

        const metadata = await getVocabularyMetadata();

        expect(metadata.tags).toEqual(['fruit', 'red', 'time']);
        expect(metadata.identityKeys).toHaveLength(saved.length);
        expect(metadata.identityKeys).toEqual(
            expect.arrayContaining(saved.map((word) => word.identityKey!)),
        );
    });
});

describe('JSON replacement', () => {
    it('round-trips listWords through JSON and replaceAllWords', async () => {
        await addWords([
            makeWord('json-1', 'Alpha', {
                translation: 'alpha translation',
                definition: 'A first letter',
                sense: 'alpha sense',
                example: 'An example',
                exampleTranslation: 'Een voorbeeld',
                language: 'en',
                targetLanguage: 'nl',
                status: 'learning',
                strength: 42,
                dueInDays: 3,
                lapses: 1,
                source: 'JSON test',
                tags: ['one', 'shared'],
            }),
            makeWord('json-2', 'Beta', {
                translation: 'beta translation',
                status: 'mastered',
                strength: 90,
                dueInDays: 10,
                tags: ['two', 'shared'],
            }),
        ]);
        const before = await listWords();
        const serialized = JSON.stringify(before);
        const parsed = JSON.parse(serialized) as Word[];

        await replaceAllWords(parsed);

        const after = await listWords();
        expect(after.map((word) => word.id)).toEqual(
            before.map((word) => word.id),
        );
        expect(withoutStorageTimestamps(after)).toEqual(
            withoutStorageTimestamps(before),
        );
    });

    it('rolls back replacement when parsed JSON contains an invalid word', async () => {
        await addWord(makeWord('existing', 'Keep', {translation: 'keep'}));
        const before = await listWords();
        const parsed = JSON.parse(
            JSON.stringify([
                makeWord('replacement', 'Replacement'),
                makeWord('invalid', 'Invalid', {translation: ''}),
            ]),
        ) as Word[];

        await expect(replaceAllWords(parsed)).rejects.toThrow(
            'Invalid vocabulary word.',
        );

        expect(withoutStorageTimestamps(await listWords())).toEqual(
            withoutStorageTimestamps(before),
        );
    });

    it('rejects duplicate IDs and identities without clearing existing words', async () => {
        await addWord(makeWord('existing', 'Keep'));

        await expect(
            replaceAllWords([
                makeWord('duplicate', 'First'),
                makeWord('duplicate', 'Second'),
            ]),
        ).rejects.toThrow('Duplicate vocabulary ID: duplicate');
        expect((await listWords()).map((word) => word.id)).toEqual(['existing']);

        await expect(
            replaceAllWords([
                makeWord('first', 'Same'),
                makeWord('second', 'Same'),
            ]),
        ).rejects.toThrow('Duplicate vocabulary identity: Same');
        expect((await listWords()).map((word) => word.id)).toEqual(['existing']);
    });

    it('preserves existing words when replacement confirmation is declined', async () => {
        await addWord(makeWord('existing', 'Keep'));
        confirmMock.mockReturnValue(false);

        await replaceAllWords([makeWord('replacement', 'New')]);

        expect(confirmMock).toHaveBeenCalledOnce();
        expect((await listWords()).map((word) => word.id)).toEqual(['existing']);
    });
});
