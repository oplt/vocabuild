import {useCallback, useEffect, useRef} from 'react'
import useSWR from 'swr'
import {extensionStorage} from '@/lib/extension-storage'
import type {FSRSReviewLogEntry} from '@/lib/fsrs'
import {
    demoWords,
    EMPTY_WORDS,
    type Word,
} from '@/lib/vocab-data'
import {VOCAB_REVISION_KEY} from '@/lib/revision'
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

export interface UseVocabularyOptions {
    enabled?: boolean
}

export function useVocabulary({enabled = true}: UseVocabularyOptions = {}) {
    const {data, error, isLoading, mutate} = useSWR<Word[]>(
        enabled ? ['vocabulary'] : null,
        listWords,
        {
            revalidateOnFocus: false,
            revalidateOnReconnect: false,
        },
    )

    // A targeted update can only merge into an existing list.
    const hasDataRef = useRef(false)
    const wasEnabledRef = useRef(enabled)
    useEffect(() => {
        if (enabled && data !== undefined) hasDataRef.current = true
    }, [enabled, data])

    useEffect(() => {
        if (enabled && !wasEnabledRef.current) void mutate()
        wasEnabledRef.current = enabled
        if (!enabled) hasDataRef.current = false
    }, [enabled, mutate])

    useEffect(() => {
        if (!enabled) return
        return extensionStorage.subscribe((changedKey, value) => {
            if (changedKey !== VOCAB_REVISION_KEY) return
            // Writes from this context already updated the cache, so only
            // other contexts need a full revalidation.
            if (isLocalVocabularyRevision(value)) return
            void mutate()
        })
    }, [enabled, mutate])

    const updateCache = useCallback(
        async (updater: (previous: Word[]) => Word[]) => {
            if (!enabled) return
            if (!hasDataRef.current) {
                await mutate()
                return
            }
            await mutate(
                (previous) => updater(previous ?? EMPTY_WORDS),
                {revalidate: false},
            )
        },
        [enabled, mutate],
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

    const addWords = useCallback(
        async (words: readonly Word[]) => {
            try {
                const saved = await addStoredWords(words)
                await updateCache((previous) => saved.reduce(upsertWord, previous))
                return saved
            } catch (error) {
                console.error('[Vocabuild] Could not add vocabulary words.', error)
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
        await addWords(demoWords)
    }, [addWords])

    return [
        data ?? EMPTY_WORDS,
        {
            addWord,
            addWords,
            updateWord,
            removeWord,
            applyReview,
            undoReview,
            resetWords,
            resetAllLearningData,
            loadDemoWords,
        },
        enabled && isLoading,
        enabled ? error : undefined,
    ] as const
}
