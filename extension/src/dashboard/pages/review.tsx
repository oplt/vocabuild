'use client'

import { useState } from 'react'
import { RotateCcw, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import {
  gradeWordWithFSRS,
  isWordDue,
  MAX_REVIEW_LOGS,
  previewSchedule,
  REVIEW_LOGS_STORAGE_KEY,
  type FSRSReviewLogEntry,
  type ReviewGrade,
} from '@/lib/fsrs'
import { cn } from '@/lib/utils'
import type { Word } from '@/lib/vocab-data'
import { PageHeader, Panel } from '../primitives'

type Mode = 'flashcards' | 'cloze'

const gradeMeta: { id: ReviewGrade; label: string }[] = [
  { id: 'again', label: 'Again' },
  { id: 'hard', label: 'Hard' },
  { id: 'good', label: 'Good' },
  { id: 'easy', label: 'Easy' },
]

function speakTerm(term: string, lang?: string) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    void chrome.runtime.sendMessage({ type: 'SPEAK', text: term, lang }).catch(() => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(term))
      }
    })
    return
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(term))
  }
}

export function ReviewPage({ words, onUpdate }: { words: Word[]; onUpdate: (w: Word) => void }) {
  const [queue] = useState(() =>
    [...words]
      .filter((w) => isWordDue(w))
      .sort((a, b) => a.strength - b.strength),
  )
  const [, setReviewLogs] = useExtensionStorage<FSRSReviewLogEntry[]>(REVIEW_LOGS_STORAGE_KEY, [])
  const [mode, setMode] = useState<Mode>('flashcards')
  const [index, setIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [answer, setAnswer] = useState('')
  const [checked, setChecked] = useState<null | boolean>(null)
  const [results, setResults] = useState<ReviewGrade[]>([])

  const current = queue[index]
  const done = index >= queue.length || !current
  const schedule = current ? previewSchedule(current) : null

  const next = (grade: ReviewGrade) => {
    if (!current) return
    const { updatedWord, reviewLog } = gradeWordWithFSRS(current, grade)
    onUpdate(updatedWord)
    void setReviewLogs((prev) => [reviewLog, ...prev].slice(0, MAX_REVIEW_LOGS))
    setResults((r) => [...r, grade])
    setIndex((i) => i + 1)
    setRevealed(false)
    setAnswer('')
    setChecked(null)
  }

  const checkCloze = (e: React.FormEvent) => {
    e.preventDefault()
    if (!current) return
    const ok = answer.trim().toLowerCase() === current.term.toLowerCase()
    setChecked(ok)
    setRevealed(true)
  }

  const restart = () => {
    setIndex(0)
    setResults([])
    setRevealed(false)
    setChecked(null)
  }

  const clozeSentence = (() => {
    if (!current) return ''
    if (!current.example) return `_____ (${current.translation})`
    const firstToken = current.term.trim().split(/\s+/)[0] ?? ''
    const stem = firstToken.length > 2 ? firstToken.slice(0, -1) : firstToken
    if (!stem) return `_____ (${current.translation})`
    const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return current.example.replace(new RegExp(escaped + '\\w*', 'i'), '_____')
  })()

  return (
    <div>
      <PageHeader title="Review" description="FSRS local-first spaced repetition. Grades update stability and review history independently of the API cache.">
        <div className="flex rounded-md border p-0.5" role="group" aria-label="Exercise type">
          {(['flashcards', 'cloze'] as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => { setMode(m); setRevealed(false); setChecked(null); setAnswer('') }}
              className={cn('rounded px-3 py-1 text-xs capitalize', mode === m ? 'bg-accent text-foreground' : 'text-muted-foreground')}
            >
              {m === 'cloze' ? 'Fill the gap' : 'Flashcards'}
            </button>
          ))}
        </div>
      </PageHeader>

      <div className="mb-4 flex items-center gap-3">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-valuemin={0} aria-valuemax={queue.length} aria-valuenow={Math.min(index, queue.length)} aria-label="Session progress">
          <div className="h-full bg-primary transition-all" style={{ width: `${(Math.min(index, queue.length) / Math.max(queue.length, 1)) * 100}%` }} />
        </div>
        <span className="font-mono text-xs text-muted-foreground">{Math.min(index, queue.length)}/{queue.length}</span>
      </div>

      {done ? (
        <Panel title="Session complete">
          <p className="mb-4 text-sm leading-relaxed text-muted-foreground">
            {results.length > 0
              ? `You reviewed ${results.length} cards. ${results.filter((r) => r === 'again').length} will come back later today.`
              : 'All caught up! No cards are due right now.'}
          </p>
          {results.length > 0 && (
            <>
              <div className="mb-4 grid grid-cols-4 gap-2">
                {gradeMeta.map((g) => (
                  <div key={g.id} className="rounded-md bg-secondary p-3 text-center">
                    <p className="font-mono text-lg font-semibold">{results.filter((r) => r === g.id).length}</p>
                    <p className="text-xs text-muted-foreground">{g.label}</p>
                  </div>
                ))}
              </div>
              <Button onClick={restart} variant="secondary">
                <RotateCcw className="size-4" aria-hidden="true" />
                Review again
              </Button>
            </>
          )}
        </Panel>
      ) : (
        <div className="mx-auto max-w-2xl">
          <div className="flex min-h-72 flex-col items-center justify-center gap-4 rounded-xl border bg-card p-8 text-center shadow-[var(--shadow-subtle)]">
            <p className="text-xs tracking-wide text-muted-foreground uppercase">{current.partOfSpeech} · from {current.source}</p>

            {mode === 'flashcards' ? (
              <>
                <div className="flex items-center gap-2">
                  <p className="text-4xl font-semibold tracking-tight">{current.term}</p>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Pronounce ${current.term}`}
                    onClick={() => speakTerm(current.term, current.language)}
                  >
                    <Volume2 className="size-4" />
                  </Button>
                </div>
                {revealed ? (
                  <div className="flex flex-col gap-2">
                    <p className="text-lg font-medium text-primary">{current.translation}</p>
                    {current.definition && current.definition !== current.translation && (
                      <p className="text-sm text-foreground/90">{current.definition}</p>
                    )}
                    {current.example && (
                      <p className="text-sm leading-relaxed text-muted-foreground italic">{current.example}</p>
                    )}
                    {current.exampleTranslation && (
                      <p className="text-xs text-muted-foreground">{current.exampleTranslation}</p>
                    )}
                  </div>
                ) : (
                  <Button variant="secondary" onClick={() => setRevealed(true)}>Show answer</Button>
                )}
              </>
            ) : (
              <>
                <p className="text-lg leading-relaxed text-pretty">{clozeSentence}</p>
                <p className="text-sm text-muted-foreground">Hint: {current.translation}</p>
                <form onSubmit={checkCloze} className="flex w-full max-w-sm gap-2">
                  <label htmlFor="cloze" className="sr-only">Your answer</label>
                  <input
                    id="cloze"
                    autoComplete="off"
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    disabled={revealed}
                    className="h-9 flex-1 rounded-md border bg-input/20 px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                    placeholder="Type the target word"
                  />
                  <Button type="submit" disabled={revealed || !answer.trim()}>Check</Button>
                </form>
                {checked !== null && (
                  <p className={cn('text-sm', checked ? 'text-mastered' : 'text-destructive')} role="status">
                    {checked ? 'Correct!' : `Answer: ${current.term}`}
                  </p>
                )}
              </>
            )}
          </div>

          {revealed && schedule && (
            <div className="mt-4 grid grid-cols-4 gap-2">
              {gradeMeta.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => next(g.id)}
                  className={cn(
                    'flex flex-col items-center gap-0.5 rounded-md border bg-card py-2.5 text-sm transition-colors hover:bg-secondary',
                    g.id === 'again' && 'hover:border-destructive',
                    g.id === 'good' && 'border-primary/60',
                  )}
                >
                  <span className="font-medium">{g.label}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{schedule[g.id].intervalLabel}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
