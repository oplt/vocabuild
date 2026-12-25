import type { DailyReviewStats, ReviewHistorySummary } from '@/lib/review-history'
import type { ExerciseAttemptEntry, FSRSReviewLogEntry } from '@/lib/fsrs'
import { computeAnalytics, computeAnalyticsFromAggregate, DEFAULT_DAILY_GOAL } from '@/lib/stats'
import type { Word } from '@/lib/vocab-data'
import type { WordAggregate } from '@/lib/word-aggregate'
import { BarChart, LineChart } from '../charts'
import { MasteryBar, PageHeader, Panel, Stat } from '../primitives'

export function AnalyticsPage({
  words = [],
  aggregate,
  reviewLogs = [],
  exerciseAttempts = [],
  dailyGoal = DEFAULT_DAILY_GOAL,
  dailyStats = [],
  reviewSummary,
}: {
  words?: Word[]
  aggregate?: WordAggregate
  reviewLogs?: FSRSReviewLogEntry[]
  exerciseAttempts?: ExerciseAttemptEntry[]
  dailyGoal?: number
  dailyStats?: DailyReviewStats[]
  reviewSummary?: ReviewHistorySummary
}) {
  const analytics = aggregate
    ? computeAnalyticsFromAggregate(aggregate, reviewLogs, exerciseAttempts, dailyGoal, new Date(), dailyStats, reviewSummary)
    : computeAnalytics(words, reviewLogs, exerciseAttempts, dailyGoal, new Date(), dailyStats, reviewSummary)
  const { learning, dueForecast, peakDay, peakDueCount, retention30d, retentionByInterval, exerciseAccuracyOverall, exerciseAccuracyByType, weakVocabulary, efficiency } =
    analytics

  const sources = (analytics.sources ?? []).map(({source, count}) => [source, count] as [string, number])

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Analytics"
        description="Calculated from your saved vocabulary, FSRS schedule, review logs, and exercise attempts."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="30-day retention"
          value={retention30d === null ? '—' : `${retention30d}%`}
          hint={retention30d === null ? 'Complete reviews to measure' : 'Target: 85% or higher'}
        />
        <Stat
          label="Vocabulary growth (7d)"
          value={`+${learning.addedThisWeek}`}
          hint={`${learning.totalVocabulary.toLocaleString('en-US')} total saved`}
        />
        <Stat
          label="Peak load ahead"
          value={`${peakDueCount} cards`}
          hint={peakDueCount > 0 ? `Highest on ${peakDay}` : 'No reviews scheduled'}
        />
        <Stat
          label="Study streak"
          value={`${learning.streakDays} ${learning.streakDays === 1 ? 'day' : 'days'}`}
          hint={
            exerciseAccuracyOverall !== null
              ? `Exercise accuracy: ${exerciseAccuracyOverall}%`
              : 'No exercises attempted yet'
          }
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Vocabulary growth (7d)">
          <LineChart
            data={learning.growth}
            label={`Vocabulary size over the last 7 days, currently ${learning.totalVocabulary} words`}
          />
        </Panel>
        <Panel title="Due reviews — next 7 days">
          <BarChart
            data={dueForecast}
            highlightFirst
            label={`FSRS review forecast for the next 7 days, peaking at ${peakDueCount} on ${peakDay}`}
          />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Retention by interval">
          {retentionByInterval.length > 0 ? (
            <LineChart
              data={retentionByInterval}
              unit="%"
              label="Observed recall rate grouped by FSRS scheduled interval"
            />
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No review outcomes recorded yet. Complete a review session to track retention.
            </p>
          )}
        </Panel>

        <Panel title="Exercise accuracy">
          <ul className="flex flex-col gap-3">
            {exerciseAccuracyByType.map((a) => (
              <li key={a.label}>
                <div className="mb-1 flex justify-between text-sm">
                  <span>{a.label}</span>
                  <span className="font-mono text-muted-foreground">
                    {a.count === 0 ? '—' : `${a.value}% (${a.count})`}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-secondary">
                  <div
                    className={a.count > 0 && a.value < 75 ? 'h-full bg-learning' : 'h-full bg-primary'}
                    style={{ width: `${a.value}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Weak vocabulary (lapses & retrievability)">
          {weakVocabulary.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No reviewed cards with lapses or retrievability data yet.
            </p>
          ) : (
            <ul className="flex flex-col divide-y text-sm">
              {weakVocabulary.map(({ word, lapses, retrievabilityPercent }) => (
                <li key={word.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{word.term}</p>
                    <p className="truncate text-xs text-muted-foreground">{word.translation}</p>
                  </div>
                  <div className="shrink-0 text-right font-mono text-xs">
                    <span className="text-learning">{lapses} lapses</span>
                    <span className="mx-1.5 text-muted-foreground">·</span>
                    <span className="text-muted-foreground">{retrievabilityPercent}% recall</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Learning efficiency & mastery">
          <div className="mb-4 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-secondary p-2.5">
              <p className="font-mono text-base font-semibold">
                {efficiency.avgSecondsPerOutcome === null ? '—' : `${efficiency.avgSecondsPerOutcome}s`}
              </p>
              <p className="text-[11px] text-muted-foreground">Avg / item</p>
            </div>
            <div className="rounded-md bg-secondary p-2.5">
              <p className="font-mono text-base font-semibold">
                {efficiency.outcomesPerMinute === null ? '—' : efficiency.outcomesPerMinute}
              </p>
              <p className="text-[11px] text-muted-foreground">Items / min</p>
            </div>
            <div className="rounded-md bg-secondary p-2.5">
              <p className="font-mono text-base font-semibold">
                {efficiency.positiveOutcomeRate === null ? '—' : `${efficiency.positiveOutcomeRate}%`}
              </p>
              <p className="text-[11px] text-muted-foreground">Pass rate</p>
            </div>
          </div>

          <MasteryBar
            mastered={learning.mastery.mastered}
            learning={learning.mastery.learning}
            fresh={learning.mastery.new}
          />

          {sources.length > 0 && (
            <ul className="mt-4 flex flex-col divide-y border-t pt-2 text-sm">
              {sources.slice(0, 5).map(([source, count]) => (
                <li key={source} className="flex justify-between py-1.5">
                  <span className="truncate">{source}</span>
                  <span className="font-mono text-muted-foreground">{count}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  )
}
