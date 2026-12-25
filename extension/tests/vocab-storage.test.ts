import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getLocalDatabase} from '../src/lib/local-database';
import type {Word} from '../src/lib/vocab-data';
import {
    addWord,
    listWords,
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
