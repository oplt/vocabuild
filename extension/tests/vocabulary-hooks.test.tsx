import '@testing-library/jest-dom/vitest'

import {act, cleanup, render, renderHook, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {ReactNode} from 'react'
import {SWRConfig} from 'swr'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {useVocabulary} from '../hooks/use-vocabulary'
import {
    useVocabularyPage,
    type UseVocabularyPageParams,
} from '../hooks/use-vocabulary-page'
import {AppShell} from '../src/dashboard/app-shell'
import {StoryPage} from '../src/dashboard/pages/story'
import {
    getLocalDatabase,
    type WordRow,
} from '../src/lib/local-database'
import type {Word} from '../src/lib/vocab-data'
import {VOCAB_REVISION_KEY} from '../src/lib/vocab-data'
import {DAILY_STORIES_STORAGE_KEY} from '../src/lib/story-generator'
import {listWords} from '../src/lib/vocab-storage'

const WAIT_OPTIONS = {timeout: 5000}

function createWrapper() {
    const cache = new Map()

    return function Wrapper({children}: {children: ReactNode}) {
        return (
            <SWRConfig
                value={{
                    provider: () => cache,
                    dedupingInterval: 0,
                    shouldRetryOnError: false,
                }}
            >
                {children}
            </SWRConfig>
        )
    }
}

function makeWord(id: string, overrides: Partial<Word> = {}): Word {
    return {
        id,
        term: id,
        translation: `${id} translation`,
        partOfSpeech: 'noun',
        example: '',
        status: 'learning',
        strength: 50,
        dueInDays: 5,
        lapses: 0,
        source: 'Test',
        tags: [],
        ...overrides,
    }
}

async function insertWords(words: readonly Word[]) {
    const now = Date.now()
    const rows: WordRow[] = words.map((word, index) => ({
        ...word,
        identityKey: word.identityKey ?? `identity-${word.id}`,
        createdAt: word.createdAt ?? now + index,
        updatedAt: word.updatedAt ?? now + index,
    }))

    await getLocalDatabase().words.bulkAdd(rows)
}

function publishRemoteRevision(revision: string) {
    act(() => {
        window.dispatchEvent(
            new StorageEvent('storage', {
                key: `vocabuild:${VOCAB_REVISION_KEY}`,
                newValue: JSON.stringify(revision),
            }),
        )
    })
}

beforeEach(async () => {
    window.localStorage.clear()
    window.history.replaceState({}, '', '/dashboard.html?page=overview')

    // Let any previous migration finish before resetting the shared fake DB.
    await listWords()
    const db = getLocalDatabase()
    await Promise.all([
        db.words.clear(),
        db.meta.clear(),
        db.reviews.clear(),
        db.daily.clear(),
    ])
    window.localStorage.clear()
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('useVocabularyPage', () => {
    it('paginates unfiltered words without losing the total', async () => {
        await insertWords([
            makeWord('first', {createdAt: 100}),
            makeWord('second', {createdAt: 200}),
            makeWord('third', {createdAt: 300}),
        ])

        const {result, rerender} = renderHook(
            (props: UseVocabularyPageParams) => useVocabularyPage(props),
            {
                initialProps: {page: 0, pageSize: 2},
                wrapper: createWrapper(),
            },
        )

        await waitFor(() => {
            expect(result.current.words.map((word) => word.id)).toEqual([
                'third',
                'second',
            ])
            expect(result.current.total).toBe(3)
        }, WAIT_OPTIONS)

        rerender({page: 1, pageSize: 2})

        await waitFor(() => {
            expect(result.current.words.map((word) => word.id)).toEqual([
                'first',
            ])
            expect(result.current.total).toBe(3)
        }, WAIT_OPTIONS)
    })

    it('searches terms and translations case-insensitively before paginating', async () => {
        await insertWords([
            makeWord('term-match', {
                term: 'Alpha',
                translation: 'first',
                createdAt: 100,
            }),
            makeWord('translation-match', {
                term: 'beta',
                translation: 'alpha translation',
                createdAt: 200,
            }),
            makeWord('other', {
                term: 'gamma',
                translation: 'delta',
                createdAt: 300,
            }),
        ])

        const {result, rerender} = renderHook(
            (props: UseVocabularyPageParams) => useVocabularyPage(props),
            {
                initialProps: {query: '  ALPHA  ', page: 0, pageSize: 1},
                wrapper: createWrapper(),
            },
        )

        await waitFor(() => {
            expect(result.current.words.map((word) => word.id)).toEqual([
                'translation-match',
            ])
            expect(result.current.total).toBe(2)
        }, WAIT_OPTIONS)

        rerender({query: '  ALPHA  ', page: 1, pageSize: 1})

        await waitFor(() => {
            expect(result.current.words.map((word) => word.id)).toEqual([
                'term-match',
            ])
            expect(result.current.total).toBe(2)
        }, WAIT_OPTIONS)
    })

    it('filters due words before calculating the result total', async () => {
        await insertWords([
            makeWord('due', {dueInDays: 0, createdAt: 100}),
            makeWord('future', {dueInDays: 5, createdAt: 200}),
        ])

        const {result, rerender} = renderHook(
            (props: UseVocabularyPageParams) => useVocabularyPage(props),
            {
                initialProps: {due: true, pageSize: 1},
                wrapper: createWrapper(),
            },
        )

        await waitFor(() => {
            expect(result.current.words.map((word) => word.id)).toEqual(['due'])
            expect(result.current.total).toBe(1)
        }, WAIT_OPTIONS)

        rerender({due: false, pageSize: 1})

        await waitFor(() => {
            expect(result.current.words.map((word) => word.id)).toEqual([
                'future',
            ])
            expect(result.current.total).toBe(2)
        }, WAIT_OPTIONS)
    })
})

describe('useVocabulary', () => {
    it('stays disabled until enabled and then loads the full vocabulary query', async () => {
        await insertWords(
            Array.from({length: 101}, (_, index) =>
                makeWord(`word-${index}`, {createdAt: index + 1}),
            ),
        )

        const {result, rerender} = renderHook(
            ({enabled}: {enabled: boolean}) => useVocabulary({enabled}),
            {
                initialProps: {enabled: false},
                wrapper: createWrapper(),
            },
        )

        expect(result.current[0]).toEqual([])
        expect(result.current[2]).toBe(false)
        expect(result.current[3]).toBeUndefined()

        rerender({enabled: true})

        await waitFor(() => {
            expect(result.current[0]).toHaveLength(101)
            expect(result.current[2]).toBe(false)
        }, WAIT_OPTIONS)
        expect(result.current[0].map((word) => word.id)).toContain('word-0')
        expect(result.current[0].map((word) => word.id)).toContain('word-100')
    })
})

describe('vocabulary revision synchronization', () => {
    it('revalidates full and paginated queries after a remote tab revision', async () => {
        await insertWords([makeWord('initial', {createdAt: 100})])

        const {result} = renderHook(
            () => ({
                page: useVocabularyPage({pageSize: 1}),
                vocabulary: useVocabulary(),
            }),
            {wrapper: createWrapper()},
        )

        await waitFor(() => {
            expect(result.current.page.words.map((word) => word.id)).toEqual([
                'initial',
            ])
            expect(result.current.vocabulary[0].map((word) => word.id)).toEqual([
                'initial',
            ])
        }, WAIT_OPTIONS)

        await insertWords([
            makeWord('remote', {
                term: 'remote',
                tags: ['remote-tag'],
                createdAt: 300,
            }),
        ])
        publishRemoteRevision('remote-vocabulary-revision')

        await waitFor(() => {
            expect(result.current.page.words.map((word) => word.id)).toEqual([
                'remote',
            ])
            expect(result.current.page.total).toBe(2)
            expect(result.current.page.tags).toContain('remote-tag')
            expect(result.current.vocabulary[0].map((word) => word.id)).toContain(
                'remote',
            )
        }, WAIT_OPTIONS)
    })
})

describe('AppShell vocabulary error transition', () => {
    it('keeps hook order stable when an error appears and vocabulary loading is disabled', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const Wrapper = createWrapper()
        render(
            <Wrapper>
                <AppShell />
            </Wrapper>,
        )

        await screen.findByRole(
            'heading',
            {name: 'Your learning overview'},
            WAIT_OPTIONS,
        )

        // A remote revision forces the already-mounted full-query hook to
        // revalidate after IndexedDB becomes unavailable.
        vi.stubGlobal('indexedDB', undefined)
        publishRemoteRevision('remote-app-shell-revision')

        await screen.findByRole('alert', {}, WAIT_OPTIONS)
        expect(
            screen.getByText('Vocabulary could not be loaded'),
        ).toBeInTheDocument()

        act(() => {
            window.history.pushState({}, '', '/dashboard.html?page=settings')
            window.dispatchEvent(new PopStateEvent('popstate'))
        })

        await waitFor(() => {
            expect(screen.queryByRole('alert')).not.toBeInTheDocument()
            expect(
                screen.getByRole('navigation', {name: 'Dashboard'}),
            ).toBeInTheDocument()
        }, WAIT_OPTIONS)

        const user = userEvent.setup()
        await user.click(screen.getByRole('button', {name: 'Vocabulary'}))
        await screen.findByRole('heading', {name: 'Vocabulary'}, WAIT_OPTIONS)
    })
})

describe('null storage boundaries', () => {
    it('renders the dashboard with null settings and history caches', async () => {
        window.localStorage.setItem('vocabuild:settings', 'null')
        window.localStorage.setItem('vocabuild:review-logs', 'null')
        window.localStorage.setItem('vocabuild:exercise-attempts', 'null')
        const Wrapper = createWrapper()

        render(
            <Wrapper>
                <AppShell />
            </Wrapper>,
        )

        await screen.findByRole(
            'heading',
            {name: 'Your learning overview'},
            WAIT_OPTIONS,
        )
    })

    it('renders the story page with a null stories cache', async () => {
        window.localStorage.setItem(
            `vocabuild:${DAILY_STORIES_STORAGE_KEY}`,
            'null',
        )
        const Wrapper = createWrapper()

        render(
            <Wrapper>
                <StoryPage words={[]} targetLanguage="en" level="B2" />
            </Wrapper>,
        )

        await screen.findByText("Ready for today's story", {}, WAIT_OPTIONS)
    })
})
