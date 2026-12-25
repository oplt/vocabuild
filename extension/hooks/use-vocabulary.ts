import {useCallback, useEffect, useRef} from 'react'
import useSWR from 'swr'
import {extensionStorage} from '@/lib/extension-storage'
import type {FSRSReviewLogEntry} from '@/lib/fsrs'
import {
    demoWords,
    EMPTY_WORDS,
    VOCAB_REVISION_KEY,
    type Word,
} from '@/lib/vocab-data'
import {
    addWord as addStoredWord,
    addWords as addStoredWords,
    applyReview as applyStoredReview,
    clearVocabulary,
    isLocalVocabularyRevision,
    listWords,
    removeWord as removeStoredWord,
    resetAllLearningData as resetStoredLearningData,
    undoReview as undoStoredReview,
    updateWord as updateStoredWord,
} from '@/lib/vocab-storage'

/** Replaces a word in place, or prepends it as the newest entry. */
function upsertWord(previous: Word[], saved: Word): Word[] {
    const exists = previous.some((item) => item.id === saved.id)
    return exists
        ? previous.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...previous]
}

export function useVocabulary() {
    const {data, error, isLoading, mutate} = useSWR<Word[]>(
        ['vocabulary'],
        listWords,
        {
            revalidateOnFocus: false,
            revalidateOnReconnect: false,
        },
    )

    // A targeted update can only merge into an existing list.
    const hasDataRef = useRef(false)
    useEffect(() => {
        if (data !== undefined) hasDataRef.current = true
    }, [data])

    useEffect(
        () =>
            extensionStorage.subscribe((changedKey, value) => {
                if (changedKey !== VOCAB_REVISION_KEY) return
                // Writes from this context already updated the cache, so only
                // other contexts need a full revalidation.
                if (isLocalVocabularyRevision(value)) return
                void mutate()
            }),
        [mutate],
    )

    const updateCache = useCallback(
        async (updater: (previous: Word[]) => Word[]) => {
            if (!hasDataRef.current) {
                await mutate()
                return
            }
            await mutate(
                (previous) => updater(previous ?? EMPTY_WORDS),
                {revalidate: false},
            )
        },
        [mutate],
    )

    const addWord = useCallback(
        async (word: Word) => {
            try {
                const saved = await addStoredWord(word)
                await updateCache((previous) => upsertWord(previous, saved))
                return saved
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not add vocabulary word.',
                    error,
                )
                throw error
            }
        },
        [updateCache],
    )

    const updateWord = useCallback(
        async (word: Word) => {
            try {
                const saved = await updateStoredWord(word)
                if (saved) {
                    await updateCache((previous) =>
                        upsertWord(previous, saved),
                    )
                }
                return saved
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not update vocabulary word.',
                    error,
                )
                throw error
            }
        },
        [updateCache],
    )

    const applyReview = useCallback(
        async (update: {
            word: Word
            previousWord: Word
            log: FSRSReviewLogEntry
        }) => {
            try {
                const saved = await applyStoredReview(update)
                if (saved) {
                    await updateCache((previous) =>
                        upsertWord(previous, saved),
                    )
                }
                return saved
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not save the review.',
                    error,
                )
                throw error
            }
        },
        [updateCache],
    )

    const undoReview = useCallback(
        async (reviewId: string) => {
            try {
                const restored = await undoStoredReview(reviewId)
                if (restored) {
                    await updateCache((previous) =>
                        upsertWord(previous, restored),
                    )
                }
                return restored
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not undo the review.',
                    error,
                )
                throw error
            }
        },
        [updateCache],
    )

    const removeWord = useCallback(
        async (id: string) => {
            try {
                await removeStoredWord(id)
                await updateCache((previous) =>
                    previous.filter((item) => item.id !== id),
                )
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not remove vocabulary word.',
                    error,
                )
                throw error
            }
        },
        [updateCache],
    )

    const resetWords = useCallback(async () => {
        try {
            await clearVocabulary()
            await updateCache(() => EMPTY_WORDS)
        } catch (error) {
            console.error(
                '[Vocabuild] Could not clear vocabulary.',
                error,
            )
            throw error
        }
    }, [updateCache])

    const resetAllLearningData = useCallback(async () => {
        try {
            await resetStoredLearningData()
            await updateCache(() => EMPTY_WORDS)
        } catch (error) {
            console.error(
                '[Vocabuild] Could not reset learning data.',
                error,
            )
            throw error
        }
    }, [updateCache])

    const loadDemoWords = useCallback(async () => {
        try {
            const savedWords = await addStoredWords(demoWords)
            await updateCache((previous) =>
                savedWords.reduce(upsertWord, previous),
            )
        } catch (error) {
            console.error(
                '[Vocabuild] Could not load demo vocabulary.',
                error,
            )
            throw error
        }
    }, [updateCache])

    return [
        data ?? EMPTY_WORDS,
        {
            addWord,
            updateWord,
            removeWord,
            applyReview,
            undoReview,
            resetWords,
            resetAllLearningData,
            loadDemoWords,
        },
        isLoading,
        error,
    ] as const
}
