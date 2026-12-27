import { cn } from '@/lib/utils'
import type { WordStatus } from '@/lib/vocab-data'

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight text-balance">{title}</h1>
        {description && <p className="text-sm leading-relaxed text-muted-foreground text-pretty">{description}</p>}
      </div>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  )
}

export function Panel({
  title,
  action,
  className,
  children,
  ...props
}: Omit<React.HTMLAttributes<HTMLElement>, 'title'> & {
  title?: string
  action?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <section {...props} className={cn('rounded-xl border bg-card p-4 shadow-[var(--shadow-subtle)]', className)}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-[var(--shadow-subtle)]">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

const statusStyles: Record<WordStatus, string> = {
  mastered: 'bg-mastered/15 text-mastered',
  learning: 'bg-learning/15 text-learning',
  new: 'bg-new/15 text-new',
}

export function StatusBadge({ status }: { status: WordStatus }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium capitalize', statusStyles[status])}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {status}
    </span>
  )
}

export function MasteryBar({ mastered, learning, fresh }: { mastered: number; learning: number; fresh: number }) {
  return (
    <div>
      <div
        className="flex h-2.5 overflow-hidden rounded-full"
        role="img"
        aria-label={`Mastered ${mastered}%, learning ${learning}%, new ${fresh}%`}
      >
        <div className="bg-mastered" style={{ width: `${mastered}%` }} />
        <div className="bg-learning" style={{ width: `${learning}%` }} />
        <div className="bg-new" style={{ width: `${fresh}%` }} />
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <li className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-mastered" />Mastered {mastered}%</li>
        <li className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-learning" />Learning {learning}%</li>
        <li className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-new" />New {fresh}%</li>
      </ul>
    </div>
  )
}

export function ProgressRing({ value, size = 56 }: { value: number; size?: number }) {
  const r = (size - 6) / 2
  const c = 2 * Math.PI * r
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${value}% complete`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--secondary)" strokeWidth="5" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--primary)"
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c - (c * Math.min(value, 100)) / 100}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="fill-foreground font-mono text-[11px]">
        {value}%
      </text>
    </svg>
  )
}
