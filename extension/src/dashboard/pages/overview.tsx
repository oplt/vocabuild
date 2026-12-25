import { ArrowRight, BookText, Bot, Layers, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { FSRSReviewLogEntry } from '@/lib/fsrs'
import type { DailyReviewStats, ReviewHistorySummary } from '@/lib/review-history'
import { computeLearningStats, computeLearningStatsFromAggregate, DEFAULT_DAILY_GOAL } from '@/lib/stats'
import type { Word } from '@/lib/vocab-data'
import type { WordAggregate } from '@/lib/word-aggregate'
import type { PageId } from '../app-shell'
import { LineChart } from '../charts'
import { MasteryBar, Panel, ProgressRing, Stat } from '../primitives'

export function OverviewPage({
  words = [],
  aggregate,
  reviewLogs = [],
  dailyStats,
  reviewSummary,
  dailyGoal = DEFAULT_DAILY_GOAL,
  onNavigate,
}: {
  words?: Word[]
  aggregate?: WordAggregate
  reviewLogs?: FSRSReviewLogEntry[]
  dailyStats?: DailyReviewStats[]
  reviewSummary?: ReviewHistorySummary
  dailyGoal?: number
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

  const tutorPreview =
    weakest.length > 0
      ? weakest
          .slice(0, 3)
          .map((w) => w.term)
          .join(', ') + (weakest.length > 3 ? ` +${weakest.length - 3}` : '')
      : 'Add or review words to practise in context'

  const remainingToGoal = Math.max(0, stats.dailyGoal - stats.reviewedToday)

  const tasks = [
    {
      icon: Layers,
      title: stats.dueCount > 0 ? `Review ${stats.dueCount} due cards` : 'All caught up on reviews',
      detail:
        stats.dueCount > 0
          ? `About ${stats.reviewMinutes} min · FSRS spaced repetition`
          : 'No cards due right now',
      page: 'review' as const,
      cta: 'Start review',
    },
    {
      icon: BookText,
      title: 'Read your daily AI story',
      detail: 'Practise due vocabulary in a graded context',
      page: 'story' as const,
      cta: 'Open story',
    },
    {
      icon: Bot,
      title: `Practise ${weakest.length} struggling words with the tutor`,
      detail: tutorPreview,
      page: 'tutor' as const,
      cta: 'Open tutor',
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold tracking-tight">Your learning overview</h1>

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

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Today's plan" className="lg:col-span-2">
          <ul className="flex flex-col divide-y">
            {tasks.map((task) => {
              const Icon = task.icon
              return (
                <li key={task.title} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-accent text-primary">
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-pretty">{task.title}</p>
                    <p className="text-xs leading-relaxed text-muted-foreground">{task.detail}</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => onNavigate(task.page)}>
                    {task.cta}
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </li>
              )
            })}
          </ul>
        </Panel>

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
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Vocabulary growth" className="lg:col-span-2">
          <LineChart
            data={stats.growth}
            label={`Vocabulary size over the last 7 days, currently ${stats.totalVocabulary} words`}
          />
        </Panel>

        <Panel
          title="Words at risk"
          action={<TriangleAlert className="size-4 text-learning" aria-label="Needs attention" />}
        >
          <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
            Repeatedly forgotten. Reviewing these first gives the biggest retention gain.
          </p>
          {atRisk.length === 0 ? (
            <p className="text-xs text-muted-foreground">No words with repeated lapses yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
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
