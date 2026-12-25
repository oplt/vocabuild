import {useEffect, useMemo, useState} from 'react';
import useSWR from 'swr';

import {extensionStorage} from '@/lib/extension-storage';
import type {ExerciseAttemptEntry, FSRSReviewLogEntry} from '@/lib/fsrs';
import {
    backfillReviewHistoryFromStorage,
    getReviewHistorySummary,
    type ReviewHistorySummary,
} from '@/lib/review-history';
import {VOCAB_REVISION_KEY} from '@/lib/revision';
import {collectExerciseMisses} from '@/lib/word-aggregate';
import type {WordAggregate} from '@/lib/word-aggregate';
import {getVocabularyAggregate} from '@/lib/vocab-storage';

export type AggregateDashboardPage = 'overview' | 'analytics';

interface DashboardAggregateOptions {
    page: AggregateDashboardPage;
    reviewLogs: FSRSReviewLogEntry[];
    exerciseAttempts: ExerciseAttemptEntry[];
    enabled?: boolean;
}

/** Loads only the aggregate data required by overview or analytics. */
export function useDashboardAggregate({
    page,
    reviewLogs,
    exerciseAttempts,
    enabled = true,
}: DashboardAggregateOptions) {
    const [revision, setRevision] = useState(0);
    const exerciseMisses = useMemo(
        () => collectExerciseMisses(exerciseAttempts),
        [exerciseAttempts],
    );

    useEffect(() => {
        if (!enabled) return undefined;
        return extensionStorage.subscribe((key) => {
            if (key === VOCAB_REVISION_KEY) setRevision((value) => value + 1);
        });
    }, [enabled]);

    const aggregateQuery = useSWR<WordAggregate>(
        enabled
            ? ['vocabulary-aggregate', page, revision, page === 'analytics' ? exerciseAttempts : null]
            : null,
        () =>
            getVocabularyAggregate({
                includeWeak: page === 'analytics',
                exerciseMisses,
            }),
        {revalidateOnFocus: false, revalidateOnReconnect: false},
    );
    const summaryQuery = useSWR<ReviewHistorySummary>(
        enabled ? ['review-history-summary', revision, reviewLogs] : null,
        async () => {
            await backfillReviewHistoryFromStorage();
            return getReviewHistorySummary();
        },
        {revalidateOnFocus: false, revalidateOnReconnect: false},
    );

    return {
        aggregate: aggregateQuery.data,
        aggregateError: aggregateQuery.error,
        aggregateLoading: aggregateQuery.isLoading,
        reviewSummary: summaryQuery.data,
        reviewSummaryError: summaryQuery.error,
        reviewSummaryLoading: summaryQuery.isLoading,
        revision,
    };
}
