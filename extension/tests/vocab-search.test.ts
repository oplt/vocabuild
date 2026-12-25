import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getLocalDatabase} from '../src/lib/local-database';
import type {Word} from '../src/lib/vocab-data';
import {addWord, searchWords} from '../src/lib/vocab-storage';

const localStorageMock = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
};

function makeWord(id: string, term: string, dueInDays: number): Word {
    return {
        id,
        term,
        translation: `${term} translation`,
        partOfSpeech: 'noun',
        example: '',
        status: 'learning',
        strength: 50,
        dueInDays,
        lapses: 0,
        source: 'Test',
        tags: [],
    };
}

describe('searchWords', () => {
    beforeEach(async () => {
        vi.stubGlobal('window', {
            confirm: vi.fn(() => true),
            localStorage: localStorageMock,
        });
        await getLocalDatabase().words.clear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('filters due words before calculating the total and page', async () => {
        await addWord(makeWord('due', 'due word', 0));
        await addWord(makeWord('future', 'future word', 5));
        await addWord(makeWord('later', 'later word', 10));

        const options = {due: true, page: 0, pageSize: 1};
        const result = await searchWords(options);

        expect(result.total).toBe(1);
        expect(result.words.map((word) => word.id)).toEqual(['due']);
    });
});
