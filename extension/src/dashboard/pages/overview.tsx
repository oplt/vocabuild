import { ArrowRight, BookText, Bot, Layers, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { growth, mastery, summary, type Word } from '@/lib/vocab-data'
import type { PageId } from '../app-shell'
import { LineChart } from '../charts'
import { MasteryBar, Panel, ProgressRing, Stat } from '../primitives'

export function OverviewPage({ words, onNavigate }: { words: Word[]; onNavigate: (page: PageId) => void }) {
  const goalProgress = Math.round((summary.reviewedToday / summary.dailyGoal) * 100)
  const atRisk = [...words].filter((w) => w.lapses >= 2).sort((a, b) => a.strength - b.strength).slice(0, 4)

  const tasks = [
    { icon: Layers, title: `Review ${summary.dueToday} due cards`, detail: 'About 8 minutes · keeps retention above 85%', page: 'review' as const, cta: 'Start review' },
    { icon: BookText, title: 'Finish “Steeds meer Nederlanders kiezen voor de fiets”', detail: '6 new words to capture · 4 min left', page: 'reader' as const, cta: 'Continue reading' },
    { icon: Bot, title: 'Practise 5 struggling words with the tutor', detail: 'ondanks, inmiddels, nauwelijks +2', page: 'tutor' as const, cta: 'Open tutor' },
  ]

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold tracking-tight">Your learning overview</h1>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total vocabulary" value={summary.totalVocabulary.toLocaleString('en-US')} hint="+76 this week" />
        <Stat label="Mastered" value={summary.mastered.toLocaleString('en-US')} hint="55% of collection" />
        <Stat label="Due today" value={String(summary.dueToday)} hint={`${summary.reviewedToday} reviewed so far`} />
        <Stat label="Study streak" value={`${summary.streakDays} days`} hint="Review today to keep it" />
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
            <ProgressRing value={goalProgress} size={72} />
            <div>
              <p className="text-sm">
                <span className="font-mono text-lg font-semibold">{summary.reviewedToday}</span>
                <span className="text-muted-foreground"> / {summary.dailyGoal} reviews</span>
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {summary.dailyGoal - summary.reviewedToday} more to hit your goal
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
          <LineChart data={growth} label="Vocabulary size over the last 7 days, rising from 1,172 to 1,248 words" />
        </Panel>

        <Panel
          title="Words at risk"
          action={<TriangleAlert className="size-4 text-learning" aria-label="Needs attention" />}
        >
          <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
            Repeatedly forgotten. Reviewing these first gives the biggest retention gain.
          </p>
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
        </Panel>
      </div>

      <Panel title="Vocabulary mastery">
        <MasteryBar mastered={mastery.mastered} learning={mastery.learning} fresh={mastery.new} />
      </Panel>
    </div>
  )
}
