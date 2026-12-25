'use client'

import {useCallback, useEffect} from 'react'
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
    applyReview as applyStoredReview,
    clearVocabulary,
    listWords,
    removeWord as removeStoredWord,
    undoReview as undoStoredReview,
    updateWord as updateStoredWord,
} from '@/lib/vocab-storage'

export function useVocabulary() {
    const {data, error, isLoading, mutate} = useSWR<Word[]>(
        ['vocabulary'],
        listWords,
        {
            revalidateOnFocus: false,
            revalidateOnReconnect: false,
        },
    )

    useEffect(
        () =>
            extensionStorage.subscribe((changedKey) => {
                if (changedKey === VOCAB_REVISION_KEY) {
                    void mutate()
                }
            }),
        [mutate],
    )

    const addWord = useCallback(
        async (word: Word) => {
            try {
                const saved = await addStoredWord(word)
                await mutate()
                return saved
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not add vocabulary word.',
                    error,
                )
                throw error
            }
        },
        [mutate],
    )

    const updateWord = useCallback(
        async (word: Word) => {
            try {
                const saved = await updateStoredWord(word)
                await mutate()
                return saved
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not update vocabulary word.',
                    error,
                )
                throw error
            }
        },
        [mutate],
    )

    const applyReview = useCallback(
        async (update: {
            word: Word
            previousWord: Word
            log: FSRSReviewLogEntry
        }) => {
            try {
                const saved = await applyStoredReview(update)
                await mutate()
                return saved
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not save the review.',
                    error,
                )
                throw error
            }
        },
        [mutate],
    )

    const undoReview = useCallback(
        async (reviewId: string) => {
            try {
                const restored = await undoStoredReview(reviewId)
                await mutate()
                return restored
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not undo the review.',
                    error,
                )
                throw error
            }
        },
        [mutate],
    )

    const removeWord = useCallback(
        async (id: string) => {
            try {
                await removeStoredWord(id)
                await mutate()
            } catch (error) {
                console.error(
                    '[Vocabuild] Could not remove vocabulary word.',
                    error,
                )
                throw error
            }
        },
        [mutate],
    )

    const resetWords = useCallback(async () => {
        try {
            await clearVocabulary()
            await mutate()
        } catch (error) {
            console.error(
                '[Vocabuild] Could not clear vocabulary.',
                error,
            )
            throw error
        }
    }, [mutate])

    const loadDemoWords = useCallback(async () => {
        try {
            for (const word of demoWords) {
                await addStoredWord(word);
            }

            await mutate();
        } catch (error) {
            console.error(
                '[Vocabuild] Could not load demo vocabulary.',
                error,
            );
            throw error;
        }
    }, [mutate]);

    return [
        data ?? EMPTY_WORDS,
        {
            addWord,
            updateWord,
            removeWord,
            applyReview,
            undoReview,
            resetWords,
            loadDemoWords,
        },
        isLoading,
        error,
    ] as const
}
