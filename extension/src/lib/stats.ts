import {
  getWordRetrievability,
  isWordDue,
  type ExerciseAttemptEntry,
  type FSRSReviewLogEntry,
} from './fsrs';
import type { DailyReviewStats } from './review-history';
import { getLocalDateKey } from './story-generator';
import type { Word } from './vocab-data';

export const DEFAULT_DAILY_GOAL = 30;

export interface GrowthPoint {
  day: string;
  value: number;
}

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

function getWordCreatedAtMs(
  word: Word,
): number | null {
  if (
    typeof word.createdAt === 'number' &&
    Number.isFinite(word.createdAt)
  ) {
    return word.createdAt;
  }

  // Compatibility with older records.
  const match = word.id.match(
    /^w_?(\d{13})(?:_|$)/,
  );

  if (!match?.[1]) return null;

  const timestamp = Number(match[1]);

  return Number.isFinite(timestamp)
    ? timestamp
    : null;
}

function collectActiveDays(logs: FSRSReviewLogEntry[], dailyStats?: DailyReviewStats[]): Set<string> {
  const activeDays = new Set<string>();
  // Daily aggregates cover the full history; the capped log list is only a fallback.
  if (dailyStats && dailyStats.length > 0) {
    for (const day of dailyStats) {
      if (day.reviews > 0) activeDays.add(day.day);
    }
    return activeDays;
  }
  for (const log of logs) {
    if (!log.reviewedAt) continue;
    const ts = Date.parse(log.reviewedAt);
    if (!Number.isFinite(ts)) continue;
    activeDays.add(getLocalDateKey(new Date(ts)));
  }
  return activeDays;
}

function computeStudyStreak(
  logs: FSRSReviewLogEntry[],
  now: Date,
  dailyStats?: DailyReviewStats[],
): number {
  const activeDays = collectActiveDays(logs, dailyStats);
  if (activeDays.size === 0) return 0;

  const todayKey = getLocalDateKey(now);
  const startOffset = activeDays.has(todayKey) ? 0 : 1;
  if (startOffset === 1) {
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (!activeDays.has(getLocalDateKey(yesterday))) {
      return 0;
    }
  }

  let streak = 0;
  for (let offset = startOffset; ; offset += 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    if (!activeDays.has(getLocalDateKey(d))) break;
    streak += 1;
  }
  return streak;
}

const WEEKDAY_FORMAT = new Intl.DateTimeFormat('en-US', { weekday: 'short' });

export function computeLearningStats(
  words: Word[],
  reviewLogs: FSRSReviewLogEntry[],
  dailyGoal = DEFAULT_DAILY_GOAL,
  now = new Date(),
  dailyStats?: DailyReviewStats[],
): LearningStats {
  const totalVocabulary = words.length;
  const masteredCount = words.filter((w) => w.status === 'mastered').length;
  const learningCount = words.filter((w) => w.status === 'learning').length;
  const newCount = words.filter((w) => w.status === 'new').length;

  const masteredPercent =
    totalVocabulary === 0 ? 0 : Math.round((masteredCount / totalVocabulary) * 100);
  const learningPercent =
    totalVocabulary === 0 ? 0 : Math.round((learningCount / totalVocabulary) * 100);
  const newPercent =
    totalVocabulary === 0 ? 0 : Math.max(0, 100 - masteredPercent - learningPercent);

  const dueCount = words.filter((w) => isWordDue(w, now)).length;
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
  const reviewedToday =
    dailyStats && dailyStats.length > 0
      ? (todayStats?.reviews ?? 0)
      : reviewLogs.filter((l) => {
          if (!l.reviewedAt) return false;
          const ts = Date.parse(l.reviewedAt);
          return Number.isFinite(ts) && ts >= startOfToday && ts < startOfTomorrow;
        }).length;

  const safeGoal =
    typeof dailyGoal === 'number' && Number.isFinite(dailyGoal) && dailyGoal > 0
      ? Math.round(dailyGoal)
      : DEFAULT_DAILY_GOAL;
  const goalProgress = Math.min(100, Math.round((reviewedToday / safeGoal) * 100));

  const streakDays = computeStudyStreak(reviewLogs, now, dailyStats);

  const startOfWeekWindow = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 6,
  ).getTime();

  let addedThisWeek = 0;
  const createdTimestamps: number[] = [];
  let baselineCount = 0;

  for (const w of words) {
    const ts = getWordCreatedAtMs(w);
    if (ts === null) {
      baselineCount += 1;
    } else {
      createdTimestamps.push(ts);
      if (ts >= startOfWeekWindow && ts < startOfTomorrow) {
        addedThisWeek += 1;
      }
    }
  }

  const growth: GrowthPoint[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const endOfDay = new Date(
      dayDate.getFullYear(),
      dayDate.getMonth(),
      dayDate.getDate() + 1,
    ).getTime();
    const countOnDay =
      baselineCount + createdTimestamps.filter((ts) => ts < endOfDay).length;
    growth.push({
      day: WEEKDAY_FORMAT.format(dayDate),
      value: countOnDay,
    });
  }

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
    addedThisWeek,
    growth,
    mastery: {
      mastered: masteredPercent,
      learning: learningPercent,
      new: newPercent,
    },
  };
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
  weakVocabulary: Array<{ word: Word; lapses: number; retrievabilityPercent: number }>;
  efficiency: {
    totalDurationMinutes: number;
    avgSecondsPerOutcome: number | null;
    outcomesPerMinute: number | null;
    positiveOutcomeRate: number | null;
  };
}

export function computeAnalytics(
  words: Word[],
  reviewLogs: FSRSReviewLogEntry[],
  exerciseAttempts: ExerciseAttemptEntry[],
  dailyGoal = DEFAULT_DAILY_GOAL,
  now = new Date(),
  dailyStats?: DailyReviewStats[],
): AnalyticsMetrics {
  const learning = computeLearningStats(
    words,
    reviewLogs,
    dailyGoal,
    now,
    dailyStats,
  );

  // Review forecast: next 7 local days from FSRS due timestamps
  const dueForecast: GrowthPoint[] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const dayStart = dayDate.getTime();
    const dayEnd = new Date(
      dayDate.getFullYear(),
      dayDate.getMonth(),
      dayDate.getDate() + 1,
    ).getTime();

    const count = words.filter((w) => {
      if (w.fsrs?.due) {
        const dueMs = Date.parse(w.fsrs.due);
        if (!Number.isFinite(dueMs)) return false;
        if (offset === 0) return dueMs < dayEnd;
        return dueMs >= dayStart && dueMs < dayEnd;
      }
      if (offset === 0) return w.dueInDays <= 0;
      return w.dueInDays === offset;
    }).length;

    dueForecast.push({
      day: WEEKDAY_FORMAT.format(dayDate),
      value: count,
    });
  }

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

  // Weak vocabulary by lapses, exercise misses & FSRS retrievability
  const missesByTerm = new Map<string, number>();
  for (const attempt of exerciseAttempts) {
    if (!attempt.correct && attempt.term) {
      const key = attempt.term.trim().toLowerCase();
      missesByTerm.set(key, (missesByTerm.get(key) ?? 0) + 1);
    }
  }

  const weakVocabulary = words
    .filter((w) => {
      const misses = missesByTerm.get(w.term.trim().toLowerCase()) ?? 0;
      return w.lapses > 0 || misses > 0 || (w.fsrs && w.fsrs.reps > 0);
    })
    .map((word) => {
      const exerciseMisses = missesByTerm.get(word.term.trim().toLowerCase()) ?? 0;
      return {
        word,
        lapses: word.lapses + exerciseMisses,
        retrievabilityPercent: Math.round(getWordRetrievability(word, now) * 100),
      };
    })
    .sort((a, b) => b.lapses - a.lapses || a.retrievabilityPercent - b.retrievabilityPercent)
    .slice(0, 5);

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
    efficiency: {
      totalDurationMinutes,
      avgSecondsPerOutcome,
      outcomesPerMinute,
      positiveOutcomeRate,
    },
  };
}
