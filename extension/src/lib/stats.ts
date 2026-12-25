import type { ExerciseAttemptEntry, FSRSReviewLogEntry } from './fsrs';
import type { DailyReviewStats, ReviewHistorySummary } from './review-history';
import { computeStudyStreak } from './review-stats';
import { getLocalDateKey } from './story-generator';
import {
  collectExerciseMisses,
  createWordAggregate,
  type GrowthPoint,
  type SourceCount,
  type WeakVocabularyEntry,
  type WordAggregate,
} from './word-aggregate';
import type { Word } from './vocab-data';

export type { GrowthPoint };

export const DEFAULT_DAILY_GOAL = 30;

export interface MasteryBreakdown {
  mastered: number;
  learning: number;
  new: number;
}

export interface LearningStats {
  totalVocabulary: number;
  masteredCount: number;
  learningCount: number;
  newCount: number;
  masteredPercent: number;
  dueCount: number;
  reviewedToday: number;
  dailyGoal: number;
  goalProgress: number;
  reviewMinutes: number;
  streakDays: number;
  addedThisWeek: number;
  growth: GrowthPoint[];
  mastery: MasteryBreakdown;
}

export interface PopupStats {
  goalDone: number;
  goalTarget: number;
  vocabularyCount: number;
  dueCount: number;
  reviewMinutes: number;
}

export function computeLearningStatsFromAggregate(
  aggregate: WordAggregate,
  reviewLogs: FSRSReviewLogEntry[],
  dailyGoal = DEFAULT_DAILY_GOAL,
  now = new Date(),
  dailyStats?: DailyReviewStats[],
  reviewSummary?: ReviewHistorySummary,
): LearningStats {
  const {
    totalVocabulary,
    masteredCount,
    learningCount,
    newCount,
    dueCount,
  } = aggregate;
  const masteredPercent =
    totalVocabulary === 0 ? 0 : Math.round((masteredCount / totalVocabulary) * 100);
  const learningPercent =
    totalVocabulary === 0 ? 0 : Math.round((learningCount / totalVocabulary) * 100);
  const newPercent =
    totalVocabulary === 0 ? 0 : Math.max(0, 100 - masteredPercent - learningPercent);
  const reviewMinutes = dueCount === 0 ? 0 : Math.max(1, Math.ceil(dueCount / 3));

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTomorrow = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
  ).getTime();
  const todayStats =
    dailyStats && dailyStats.length > 0
      ? dailyStats.find((day) => day.day === getLocalDateKey(now))
      : undefined;
  const reviewedToday = reviewSummary
    ? reviewSummary.reviewedToday
    : dailyStats && dailyStats.length > 0
      ? (todayStats?.reviews ?? 0)
      : reviewLogs.filter((log) => {
          if (!log.reviewedAt) return false;
          const timestamp = Date.parse(log.reviewedAt);
          return Number.isFinite(timestamp) && timestamp >= startOfToday && timestamp < startOfTomorrow;
        }).length;

  const safeGoal =
    typeof dailyGoal === 'number' && Number.isFinite(dailyGoal) && dailyGoal > 0
      ? Math.round(dailyGoal)
      : DEFAULT_DAILY_GOAL;
  const goalProgress = Math.min(100, Math.round((reviewedToday / safeGoal) * 100));
  const streakDays = reviewSummary
    ? reviewSummary.streakDays
    : computeStudyStreak(reviewLogs, now, dailyStats);

  return {
    totalVocabulary,
    masteredCount,
    learningCount,
    newCount,
    masteredPercent,
    dueCount,
    reviewedToday,
    dailyGoal: safeGoal,
    goalProgress,
    reviewMinutes,
    streakDays,
    addedThisWeek: aggregate.addedThisWeek,
    growth: aggregate.growth,
    mastery: {
      mastered: masteredPercent,
      learning: learningPercent,
      new: newPercent,
    },
  };
}

export function computeLearningStats(
  words: Word[],
  reviewLogs: FSRSReviewLogEntry[],
  dailyGoal = DEFAULT_DAILY_GOAL,
  now = new Date(),
  dailyStats?: DailyReviewStats[],
  reviewSummary?: ReviewHistorySummary,
): LearningStats {
  const aggregate = createWordAggregate(now);
  for (const word of words) aggregate.add(word);
  return computeLearningStatsFromAggregate(
    aggregate.finish(),
    reviewLogs,
    dailyGoal,
    now,
    dailyStats,
    reviewSummary,
  );
}

export function toPopupStats(stats: LearningStats): PopupStats {
  return {
    goalDone: stats.reviewedToday,
    goalTarget: stats.dailyGoal,
    vocabularyCount: stats.totalVocabulary,
    dueCount: stats.dueCount,
    reviewMinutes: stats.reviewMinutes,
  };
}

export interface AnalyticsMetrics {
  learning: LearningStats;
  dueForecast: GrowthPoint[];
  peakDay: string;
  peakDueCount: number;
  retention30d: number | null;
  retentionByInterval: GrowthPoint[];
  exerciseAccuracyOverall: number | null;
  exerciseAccuracyByType: Array<{ label: string; value: number; count: number }>;
  weakVocabulary: WeakVocabularyEntry[];
  sources?: SourceCount[];
  efficiency: {
    totalDurationMinutes: number;
    avgSecondsPerOutcome: number | null;
    outcomesPerMinute: number | null;
    positiveOutcomeRate: number | null;
  };
}

export function computeAnalyticsFromAggregate(
  aggregate: WordAggregate,
  reviewLogs: FSRSReviewLogEntry[],
  exerciseAttempts: ExerciseAttemptEntry[],
  dailyGoal = DEFAULT_DAILY_GOAL,
  now = new Date(),
  dailyStats?: DailyReviewStats[],
  reviewSummary?: ReviewHistorySummary,
): AnalyticsMetrics {
  const learning = computeLearningStatsFromAggregate(
    aggregate,
    reviewLogs,
    dailyGoal,
    now,
    dailyStats,
    reviewSummary,
  );
  const dueForecast = aggregate.dueForecast;

  let peakDay = dueForecast[0]?.day ?? '';
  let peakDueCount = dueForecast[0]?.value ?? 0;
  for (const point of dueForecast) {
    if (point.value > peakDueCount) {
      peakDueCount = point.value;
      peakDay = point.day;
    }
  }

  // 30-day retention from review outcomes
  const thirtyDaysAgo = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 29,
  ).getTime();

  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
  ).getTime();

  const recentLogs = reviewLogs.filter((l) => {
    const timestamp = Date.parse(l.reviewedAt);

    return (
      Number.isFinite(timestamp) &&
      timestamp >= thirtyDaysAgo &&
      timestamp < endOfToday
    );
  });
  const retention30d =
    recentLogs.length === 0
      ? null
      : Math.round(
          (recentLogs.filter((l) => l.rating !== 'again').length / recentLogs.length) * 100,
        );

  // Retention by scheduled interval bucket from reviewLogs
  const buckets: Array<{ label: string; min: number; max: number }> = [
    { label: '0d', min: 0, max: 0 },
    { label: '1-3d', min: 1, max: 3 },
    { label: '4-7d', min: 4, max: 7 },
    { label: '8-30d', min: 8, max: 30 },
    { label: '30d+', min: 31, max: Infinity },
  ];
  const retentionByInterval: GrowthPoint[] = buckets
    .map((b) => {
      const items = reviewLogs.filter(
        (l) => l.scheduledDays >= b.min && l.scheduledDays <= b.max,
      );
      if (items.length === 0) return null;
      const passed = items.filter((l) => l.rating !== 'again').length;
      return {
        day: b.label,
        value: Math.round((passed / items.length) * 100),
      };
    })
    .filter((x): x is GrowthPoint => x !== null);

  // Exercise accuracy from exerciseAttempts
  const exerciseTypes: Array<{ type: ExerciseAttemptEntry['type']; label: string }> = [
    { type: 'cloze', label: 'Fill the gap (Cloze)' },
    { type: 'comprehension', label: 'Reading comprehension' },
    { type: 'grammar', label: 'Grammar & usage' },
    { type: 'translation-recall', label: 'Translation recall' },
    { type: 'sentence-completion', label: 'Sentence completion' },
    { type: 'listening-spelling', label: 'Listening & spelling' },
    { type: 'synonym-matching', label: 'Synonym matching' },
    { type: 'grammatical-inflection', label: 'Grammatical inflection' },
    { type: 'free-writing', label: 'Free writing' },
  ];
  const exerciseAccuracyByType = exerciseTypes
    .map(({ type, label }) => {
      const items = exerciseAttempts.filter((a) => a.type === type);
      const correct = items.filter((a) => a.correct).length;
      return {
        label,
        value: items.length === 0 ? 0 : Math.round((correct / items.length) * 100),
        count: items.length,
      };
    })
    .filter((entry, idx) => idx < 3 || entry.count > 0);
  const totalExercises = exerciseAttempts.length;
  const exerciseAccuracyOverall =
    totalExercises === 0
      ? null
      : Math.round(
          (exerciseAttempts.filter((a) => a.correct).length / totalExercises) * 100,
        );

  const weakVocabulary = aggregate.weakVocabulary;

  // Learning efficiency from study duration and outcomes
  const timedReviews = reviewLogs.filter((l) => typeof l.durationMs === 'number' && l.durationMs > 0);
  const timedExercises = exerciseAttempts.filter(
    (a) => typeof a.durationMs === 'number' && a.durationMs > 0,
  );
  const totalDurationMs =
    timedReviews.reduce((sum, l) => sum + (l.durationMs ?? 0), 0) +
    timedExercises.reduce((sum, a) => sum + (a.durationMs ?? 0), 0);
  const totalTimedCount = timedReviews.length + timedExercises.length;
  const totalOutcomes = reviewLogs.length + exerciseAttempts.length;
  const positiveOutcomes =
    reviewLogs.filter((l) => l.rating !== 'again').length +
    exerciseAttempts.filter((a) => a.correct).length;

  const totalDurationMinutes = Math.round((totalDurationMs / 60_000) * 10) / 10;
  const avgSecondsPerOutcome =
    totalTimedCount === 0 ? null : Math.round(totalDurationMs / totalTimedCount / 1000);
  const outcomesPerMinute =
    totalDurationMs < 5000
      ? null
      : Math.round((totalTimedCount / (totalDurationMs / 60_000)) * 10) / 10;
  const positiveOutcomeRate =
    totalOutcomes === 0 ? null : Math.round((positiveOutcomes / totalOutcomes) * 100);

  return {
    learning,
    dueForecast,
    peakDay,
    peakDueCount,
    retention30d,
    retentionByInterval,
    exerciseAccuracyOverall,
    exerciseAccuracyByType,
    weakVocabulary,
    sources: aggregate.sources,
    efficiency: {
      totalDurationMinutes,
      avgSecondsPerOutcome,
      outcomesPerMinute,
      positiveOutcomeRate,
    },
  };
}

export function computeAnalytics(
  words: Word[],
  reviewLogs: FSRSReviewLogEntry[],
  exerciseAttempts: ExerciseAttemptEntry[],
  dailyGoal = DEFAULT_DAILY_GOAL,
  now = new Date(),
  dailyStats?: DailyReviewStats[],
  reviewSummary?: ReviewHistorySummary,
): AnalyticsMetrics {
  const missesByTerm = collectExerciseMisses(exerciseAttempts);
  const aggregate = createWordAggregate(now, {
    exerciseMisses: missesByTerm,
    includeWeak: true,
  });
  for (const word of words) aggregate.add(word);
  return computeAnalyticsFromAggregate(
    aggregate.finish(),
    reviewLogs,
    exerciseAttempts,
    dailyGoal,
    now,
    dailyStats,
    reviewSummary,
  );
}
