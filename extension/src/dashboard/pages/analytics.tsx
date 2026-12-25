import { accuracyByType, dueForecast, growth, mastery, retentionCurve, summary, type Word } from '@/lib/vocab-data'
import { BarChart, LineChart } from '../charts'
import { MasteryBar, PageHeader, Panel, Stat } from '../primitives'

export function AnalyticsPage({ words }: { words: Word[] }) {
  const weakest = [...accuracyByType].sort((a, b) => a.value - b.value)[0]
  const firstGrowth = growth[0]?.value ?? 0
  const lastGrowth = growth.at(-1)?.value ?? firstGrowth
  const sources = Object.entries(
    words.reduce<Record<string, number>>((acc, w) => ({ ...acc, [w.source]: (acc[w.source] ?? 0) + 1 }), {}),
  ).sort((a, b) => b[1] - a[1])

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Analytics" description="Retention and vocabulary development, with the next step each metric suggests." />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="30-day retention" value={`${summary.retention30d}%`} hint="Target: 85% or higher" />
        <Stat label="Words added (7d)" value={`+${lastGrowth - firstGrowth}`} hint="≈11 per day" />
        <Stat label="Peak load ahead" value={`${Math.max(0, ...dueForecast.map((d) => d.value))} cards`} hint="Thursday — review extra on Wed" />
        <Stat label="Weakest category" value={weakest ? `${weakest.value}%` : '—'} hint={weakest?.label} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Retention by interval">
          <LineChart data={retentionCurve} unit="%" label="Recall rate falls from 96% after one day to 76% after 90 days" />
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Recall drops fastest between day 30 and 60. Adding a context sentence to older cards slows decay.
          </p>
        </Panel>
        <Panel title="Due reviews — next 7 days">
          <BarChart data={dueForecast} highlightFirst label="Forecast of reviews due each day for the next week, peaking at 42 on Thursday" />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Accuracy by word type">
          <ul className="flex flex-col gap-3">
            {accuracyByType.map((a) => (
              <li key={a.label}>
                <div className="mb-1 flex justify-between text-sm">
                  <span>{a.label}</span>
                  <span className="font-mono text-muted-foreground">{a.value}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-secondary">
                  <div className={a.value < 75 ? 'h-full bg-learning' : 'h-full bg-primary'} style={{ width: `${a.value}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Where your words come from">
          <ul className="flex flex-col divide-y text-sm">
            {sources.map(([source, count]) => (
              <li key={source} className="flex justify-between py-2">
                <span>{source}</span>
                <span className="font-mono text-muted-foreground">{count}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <MasteryBar mastered={mastery.mastered} learning={mastery.learning} fresh={mastery.new} />
          </div>
        </Panel>
      </div>
    </div>
  )
}
