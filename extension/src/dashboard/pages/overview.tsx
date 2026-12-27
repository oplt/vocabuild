import { ArrowRight, BookOpen, Layers, PenLine, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { FSRSReviewLogEntry } from '@/lib/fsrs'
import type { DailyReviewStats, ReviewHistorySummary } from '@/lib/review-history'
import { computeLearningStats, computeLearningStatsFromAggregate, DEFAULT_DAILY_GOAL } from '@/lib/stats'
import type { Word } from '@/lib/vocab-data'
import type { WordAggregate } from '@/lib/word-aggregate'
import type { PageId } from '../app-shell'
import { AIUsageSummary } from '../ai-usage-summary'
import { LineChart } from '../charts'
import { MasteryBar, Panel, ProgressRing, Stat } from '../primitives'

export function OverviewPage({
  words = [],
  aggregate,
  reviewLogs = [],
  dailyStats,
  reviewSummary,
  dailyGoal = DEFAULT_DAILY_GOAL,
  hasTodayStory = false,
  aiDiagnosticsEnabled = false,
  onEnableAIMetrics,
  onNavigate,
}: {
  words?: Word[]
  aggregate?: WordAggregate
  reviewLogs?: FSRSReviewLogEntry[]
  dailyStats?: DailyReviewStats[]
  reviewSummary?: ReviewHistorySummary
  dailyGoal?: number
  hasTodayStory?: boolean
  aiDiagnosticsEnabled?: boolean
  onEnableAIMetrics?: () => Promise<void>
  onNavigate: (page: PageId) => void
}) {
  const stats = aggregate
    ? computeLearningStatsFromAggregate(aggregate, reviewLogs, dailyGoal, new Date(), dailyStats, reviewSummary)
    : computeLearningStats(words, reviewLogs, dailyGoal, new Date(), dailyStats, reviewSummary)
  const atRisk = aggregate?.atRisk ?? [...words]
    .filter((w) => w.lapses >= 2)
    .sort((a, b) => a.strength - b.strength)
    .slice(0, 4)
  const weakest = aggregate?.weakest ?? [...words]
    .filter((w) => w.status !== 'mastered')
    .sort((a, b) => a.strength - b.strength)
    .slice(0, 5)

  const useCount = Math.min(3, weakest.length)
  const usePreview =
    weakest.length > 0
      ? weakest
          .slice(0, 3)
          .map((w) => w.term)
          .join(', ')
      : 'Add words to write short sentences in context'

  const remainingToGoal = Math.max(0, stats.dailyGoal - stats.reviewedToday)

  const tasks = [
    {
      icon: Layers,
      label: 'Review',
      title: stats.dueCount > 0 ? `Review ${stats.dueCount} due ${stats.dueCount === 1 ? 'card' : 'cards'}` : 'All caught up on reviews',
      detail:
        stats.dueCount > 0
          ? `About ${stats.reviewMinutes} min · FSRS spaced repetition`
          : 'No cards due right now',
      page: 'review' as const,
      cta: 'Start review',
    },
    {
      icon: BookOpen,
      label: 'Read',
      title: hasTodayStory ? "Read today's story" : "Create today's story",
      detail: hasTodayStory
        ? 'Your daily story is ready to read'
        : 'No story generated yet for today',
      page: 'story' as const,
      cta: hasTodayStory ? 'Open story' : 'Go to story',
    },
    {
      icon: PenLine,
      label: 'Use',
      title: useCount > 0 ? `Use ${useCount} ${useCount === 1 ? 'word' : 'words'}` : 'Use 3 words',
      detail: usePreview,
      page: 'exercises' as const,
      cta: 'Use words',
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold tracking-tight">Your learning overview</h1>

      <section aria-label="Primary actions" className="grid gap-3 md:grid-cols-3">
        {tasks.map((task) => {
          const Icon = task.icon
          return (
            <div
              key={task.label}
              className="flex flex-col justify-between gap-3 rounded-xl border bg-card p-4 shadow-[var(--shadow-subtle)]"
            >
              <div className="flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-accent text-primary">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{task.label}</p>
                  <p className="text-sm font-semibold text-pretty">{task.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{task.detail}</p>
                </div>
              </div>
              <Button size="sm" variant="secondary" className="w-full" onClick={() => onNavigate(task.page)}>
                {task.cta}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          )
        })}
      </section>

      <section aria-label="Learning pilots" className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Try a pilot:</span>
        <Button size="sm" variant="outline" onClick={() => onNavigate('reader')}>Saved Reads</Button>
        <Button size="sm" variant="outline" onClick={() => onNavigate('tutor')}>Practice scenarios</Button>
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Total vocabulary"
          value={stats.totalVocabulary.toLocaleString('en-US')}
          hint={`+${stats.addedThisWeek} this week`}
        />
        <Stat
          label="Mastered"
          value={stats.masteredCount.toLocaleString('en-US')}
          hint={`${stats.masteredPercent}% of collection`}
        />
        <Stat
          label="Due today"
          value={String(stats.dueCount)}
          hint={`${stats.reviewedToday} reviewed so far`}
        />
        <Stat
          label="Study streak"
          value={`${stats.streakDays} ${stats.streakDays === 1 ? 'day' : 'days'}`}
          hint={stats.reviewedToday > 0 ? 'Active today' : 'Review today to keep it'}
        />
      </div>

      {onEnableAIMetrics && (
        <AIUsageSummary enabled={aiDiagnosticsEnabled} onEnable={onEnableAIMetrics} />
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Daily goal">
          <div className="flex items-center gap-4">
            <ProgressRing value={stats.goalProgress} size={72} />
            <div>
              <p className="text-sm">
                <span className="font-mono text-lg font-semibold">{stats.reviewedToday}</span>
                <span className="text-muted-foreground"> / {stats.dailyGoal} reviews</span>
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {remainingToGoal === 0
                  ? 'Daily goal reached!'
                  : `${remainingToGoal} more to hit your goal`}
              </p>
            </div>
          </div>
          <Button className="mt-4 w-full" onClick={() => onNavigate('review')}>
            Continue session
          </Button>
        </Panel>

        <Panel
          title="Words at risk"
          className="lg:col-span-2"
          action={<TriangleAlert className="size-4 text-learning" aria-label="Needs attention" />}
        >
          <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
            Repeatedly forgotten. Reviewing these first gives the biggest retention gain.
          </p>
          {atRisk.length === 0 ? (
            <p className="text-xs text-muted-foreground">No words with repeated lapses yet.</p>
          ) : (
            <ul className="flex flex-col gap-2 sm:grid sm:grid-cols-2">
              {atRisk.map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-2 rounded-md bg-secondary px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{w.term}</p>
                    <p className="truncate text-xs text-muted-foreground">{w.translation}</p>
                  </div>
                  <span className="shrink-0 font-mono text-xs text-learning">{w.lapses} lapses</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="Vocabulary growth">
        <LineChart
          data={stats.growth}
          label={`Vocabulary size over the last 7 days, currently ${stats.totalVocabulary} words`}
        />
      </Panel>

      <Panel title="Vocabulary mastery">
        <MasteryBar
          mastered={stats.mastery.mastered}
          learning={stats.mastery.learning}
          fresh={stats.mastery.new}
        />
      </Panel>
    </div>
  )
}
