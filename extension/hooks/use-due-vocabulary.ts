import {useCallback, useEffect, useRef, useState} from 'react';
import {extensionStorage} from '@/lib/extension-storage';
import {VOCAB_REVISION_KEY} from '@/lib/revision';
import type {Word} from '@/lib/vocab-data';
import {
    isLocalVocabularyRevision,
    listDueWordsPage,
} from '@/lib/vocab-storage';
import type {DueWordCursor} from '@/lib/word-aggregate';

interface DueVocabularyOptions {
    enabled?: boolean;
    pageSize?: number;
}

interface DueVocabularyState {
    pages: Word[][];
    total: number;
    nextCursor?: DueWordCursor;
}

/** Loads due cards in bounded pages and reloads after local review writes. */
export function useDueVocabulary({
    enabled = true,
    pageSize = 100,
}: DueVocabularyOptions = {}) {
    const [revision, setRevision] = useState(0);
    const [refreshKey, setRefreshKey] = useState(0);
    const [state, setState] = useState<DueVocabularyState>({pages: [], total: 0});
    const [loading, setLoading] = useState(enabled);
    const [error, setError] = useState<unknown>(undefined);
    const requestRef = useRef(0);

    useEffect(() => {
        if (!enabled) return undefined;
        return extensionStorage.subscribe((key, value) => {
            if (key !== VOCAB_REVISION_KEY || isLocalVocabularyRevision(value)) return;
            setRevision((value) => value + 1);
        });
    }, [enabled]);

    const loadPage = useCallback(
        async (cursor: DueWordCursor | undefined, append: boolean) => {
            const request = ++requestRef.current;
            setLoading(true);
            setError(undefined);
            try {
                const result = await listDueWordsPage(pageSize, cursor);
                if (request !== requestRef.current) return;
                setState((previous) => ({
                    pages: append ? [...previous.pages, result.words] : [result.words],
                    total: result.total,
                    ...(result.nextCursor ? {nextCursor: result.nextCursor} : {}),
                }));
            } catch (cause) {
                if (request === requestRef.current) setError(cause);
            } finally {
                if (request === requestRef.current) setLoading(false);
            }
        },
        [pageSize],
    );

    useEffect(() => {
        if (!enabled) return undefined;
        requestRef.current += 1;
        setState({pages: [], total: 0});
        setError(undefined);
        void loadPage(undefined, false);
        return () => {
            requestRef.current += 1;
        };
    }, [enabled, revision, refreshKey, loadPage]);

    const reload = useCallback(() => setRefreshKey((value) => value + 1), []);
    const loadMore = useCallback(async () => {
        if (!state.nextCursor || loading) return;
        await loadPage(state.nextCursor, true);
    }, [state.nextCursor, loading, loadPage]);
    const removeWord = useCallback((wordId: string) => {
        setState((previous) => {
            let removed = false;
            const pages = previous.pages.map((page) =>
                page.filter((word) => {
                    if (!removed && word.id === wordId) {
                        removed = true;
                        return false;
                    }
                    return true;
                }),
            );
            if (!removed) return previous;
            // The cursor still marks the end of the previously loaded range.
            // Keeping it avoids re-reading or duplicating unloaded cards after
            // one of the loaded cards has been graded and removed.
            return {
                ...previous,
                pages,
                total: Math.max(0, previous.total - 1),
            };
        });
    }, []);

    return {
        words: state.pages.flat(),
        total: state.total,
        nextCursor: state.nextCursor,
        hasMore: Boolean(state.nextCursor),
        loading: enabled && loading,
        error: enabled ? error : undefined,
        reload,
        loadMore,
        removeWord,
        revision,
    };
}
