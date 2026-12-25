import { useEffect, useMemo, useRef, useState } from 'react'
import { RotateCcw, Undo2, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import { useDueVocabulary } from '@/hooks/use-due-vocabulary'
import {
  EXERCISE_ATTEMPTS_STORAGE_KEY,
  gradeWordWithFSRS,
  isWordDue,
  MAX_EXERCISE_ATTEMPTS,
  MAX_REVIEW_LOGS,
  previewSchedule,
  REVIEW_LOGS_STORAGE_KEY,
  type ExerciseAttemptEntry,
  type FSRSReviewLogEntry,
  type FSRSSchedulerOptions,
  type ReviewGrade,
} from '@/lib/fsrs'
import { cn } from '@/lib/utils'
import type { Word } from '@/lib/vocab-data'
import { compareDueWords } from '@/lib/word-aggregate'
import { PageHeader, Panel } from '../primitives'

type Mode = 'flashcards' | 'cloze'

/** Re-check due-ness often enough that short-term FSRS steps re-enter the queue. */
const DUE_REFRESH_MS = 30_000
/** Ignores a second tap that lands within this window of the previous grade. */
const GRADE_COOLDOWN_MS = 400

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

function normalizeAnswer(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function ReviewPage({
  words,
  duePageSize = 100,
  onApplyReview,
  onUndoReview,
  schedulerOptions,
}: {
  words?: Word[]
  duePageSize?: number
  onApplyReview: (update: {
    word: Word
    previousWord: Word
    log: FSRSReviewLogEntry
  }) => Promise<Word | null>
  onUndoReview: (reviewId: string) => Promise<Word | null>
  schedulerOptions?: FSRSSchedulerOptions
}) {
  const due = useDueVocabulary({enabled: words === undefined, pageSize: duePageSize})
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [, setReviewLogs] = useExtensionStorage<FSRSReviewLogEntry[] | null>(REVIEW_LOGS_STORAGE_KEY, [])
  const [, setExerciseAttempts] = useExtensionStorage<ExerciseAttemptEntry[] | null>(EXERCISE_ATTEMPTS_STORAGE_KEY, [])
  const cardShownAtRef = useRef(Date.now())
  const gradingRef = useRef(false)
  const lastGradeAtRef = useRef(0)
  // Synchronous lock keyed by word id: a second submit for the same card in
  // the same tick is ignored before React applies the checked state.
  const clozeLockRef = useRef<string | null>(null)
  const [mode, setMode] = useState<Mode>('flashcards')
  const [index, setIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [answer, setAnswer] = useState('')
  const [checked, setChecked] = useState<null | boolean>(null)
  const [results, setResults] = useState<ReviewGrade[]>([])
  const [undoIds, setUndoIds] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The queue follows the persisted words and the clock, so cards scheduled a
  // few minutes out by a short-term FSRS step come back without a reload.
  const paginated = words === undefined
  const sourceWords = words ?? due.words
  const queue = useMemo(() => {
    const now = new Date()
    const filtered = [...sourceWords].filter((word) => isWordDue(word, now))
    return words
      ? filtered.sort((a, b) => a.strength - b.strength)
      : filtered.sort(compareDueWords)
  }, [sourceWords, nowMs, words])
  const totalDue = words ? queue.length : due.total

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), DUE_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [])

  const current = queue[index]
  const currentId = current?.id ?? ''
  useEffect(() => {
    cardShownAtRef.current = Date.now()
    clozeLockRef.current = null
  }, [currentId])
  const done = !due.loading && index >= queue.length && (words !== undefined || !due.hasMore)
  const schedule = useMemo(
    () => (current ? previewSchedule(current, new Date(), schedulerOptions) : null),
    [current, nowMs, schedulerOptions],
  )

  useEffect(() => {
    if (words === undefined && !due.loading && !done && index >= queue.length && due.hasMore) {
      void due.loadMore()
    }
  }, [words, due.loading, due.hasMore, due.loadMore, index, queue.length, done])

  // A remote revision replaces the loaded pages. Start at the first remaining
  // card instead of leaving an index that referred to the old page boundary.
  useEffect(() => {
    if (paginated) setIndex(0)
  }, [due.revision, paginated])

  const reloadDue = () => {
    if (!paginated) return
    setIndex(0)
    due.reload()
  }

  const next = async (grade: ReviewGrade) => {
    if (!current || gradingRef.current) return
    if (Date.now() - lastGradeAtRef.current < GRADE_COOLDOWN_MS) return
    gradingRef.current = true
    setPending(true)
    setError(null)
    try {
      const now = new Date()
      const durationMs = Math.min(300_000, Math.max(0, now.getTime() - cardShownAtRef.current))
      const { updatedWord, reviewLog } = gradeWordWithFSRS(
        current,
        grade,
        now,
        durationMs,
        schedulerOptions,
      )
      const saved = await onApplyReview({
        word: updatedWord,
        previousWord: current,
        log: reviewLog,
      })
      if (!saved) {
        setError('Could not save this review. Nothing was recorded — try grading again.')
        return
      }
      lastGradeAtRef.current = Date.now()
      // The capped list is only a recent-history cache; the transactional event
      // and the daily aggregate live in IndexedDB.
      try {
        await setReviewLogs((prev) =>
          [reviewLog, ...(Array.isArray(prev) ? prev : [])].slice(0, MAX_REVIEW_LOGS),
        )
      } catch (cacheError) {
        console.warn('[Vocabuild] Could not update the recent review log cache.', cacheError)
      }
      setUndoIds((ids) => [...ids, reviewLog.id].slice(-20))
      setResults((r) => [...r, grade])
      if (paginated) {
        if (isWordDue(saved, new Date())) reloadDue()
        else due.removeWord(current.id)
      }
      // The graded card leaves the due set once the persisted words arrive, so
      // the index keeps pointing at the next card.
      setRevealed(false)
      setAnswer('')
      setChecked(null)
      cardShownAtRef.current = Date.now()
    } catch (saveError) {
      console.error('[Vocabuild] Review could not be applied.', saveError)
      setError('Could not save this review. Nothing was recorded — try grading again.')
    } finally {
      gradingRef.current = false
      setPending(false)
    }
  }

  const undoLast = async () => {
    const reviewId = undoIds[undoIds.length - 1]
    if (!reviewId || gradingRef.current) return
    gradingRef.current = true
    setPending(true)
    setError(null)
    try {
      const restored = await onUndoReview(reviewId)
      if (!restored) {
        setError('Could not undo the last review.')
        return
      }
      try {
        await setReviewLogs((prev) =>
          (Array.isArray(prev) ? prev : []).filter((entry) => entry.id !== reviewId),
        )
      } catch (cacheError) {
        console.warn('[Vocabuild] Could not update the recent review log cache.', cacheError)
      }
      setUndoIds((ids) => ids.slice(0, -1))
      setResults((r) => r.slice(0, -1))
      if (!paginated) setIndex((i) => Math.max(0, i - 1))
      setRevealed(false)
      setAnswer('')
      setChecked(null)
      cardShownAtRef.current = Date.now()
      if (paginated) reloadDue()
    } catch (undoError) {
      console.error('[Vocabuild] Review could not be undone.', undoError)
      setError('Could not undo the last review.')
    } finally {
      gradingRef.current = false
      setPending(false)
    }
  }

  const checkCloze = (e: React.FormEvent) => {
    e.preventDefault()

    if (
      !current ||
      checked !== null ||
      pending ||
      !answer.trim()
    ) {
      return
    }

    if (clozeLockRef.current === current.id) return
    clozeLockRef.current = current.id

    const now = new Date()
    const durationMs = Math.min(300_000, Math.max(0, now.getTime() - cardShownAtRef.current))
    const ok = normalizeAnswer(answer) === normalizeAnswer(current.term)
    const attempt: ExerciseAttemptEntry = {
      id: `ex_${now.getTime()}_${Math.random().toString(36).slice(2, 7)}`,
      type: 'cloze',
      correct: ok,
      wordType: current.partOfSpeech,
      durationMs,
      attemptedAt: now.toISOString(),
    }
    setExerciseAttempts((prev) =>
      [attempt, ...(Array.isArray(prev) ? prev : [])].slice(0, MAX_EXERCISE_ATTEMPTS),
    ).catch((attemptError) => {
      console.warn('[Vocabuild] Could not store the exercise attempt.', attemptError)
    })
    setChecked(ok)
    setRevealed(true)
  }

  const restart = () => {
    if (gradingRef.current) return;

    setIndex(0);
    setResults([]);
    setUndoIds([]);
    setRevealed(false);
    setChecked(null);
    setAnswer('');
    setError(null);
    if (paginated) reloadDue();

    cardShownAtRef.current = Date.now();
  }

  const clozeSentence = (() => {
    if (!current) return '';

    const term = current.term.trim();

    if (!current.example || !term) {
      return `_____ (${current.translation})`;
    }

    const escaped = term.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    );

    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{M}])(${escaped})(?=$|[^\\p{L}\\p{M}])`,
      'iu',
    );

    if (!pattern.test(current.example)) {
      return `_____ (${current.translation})`;
    }

    return current.example.replace(
      pattern,
      '$1_____',
    );
  })()

  if (words === undefined && due.error) {
    return (
      <div>
        <p role="alert">Could not load due cards.</p>
        <Button onClick={reloadDue}>Retry</Button>
      </div>
    )
  }
  if (!current && !done) {
    return <p role="status">Loading due cards…</p>
  }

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
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-valuemin={0} aria-valuemax={totalDue} aria-valuenow={Math.min(index, totalDue)} aria-label="Session progress">
          <div className="h-full bg-primary transition-all" style={{ width: `${(Math.min(index, totalDue) / Math.max(totalDue, 1)) * 100}%` }} />
        </div>
        <span className="font-mono text-xs text-muted-foreground">{Math.min(index, totalDue)}/{totalDue}</span>
        {undoIds.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => void undoLast()} disabled={pending}>
            <Undo2 className="size-4" aria-hidden="true" />
            Undo last
          </Button>
        )}
      </div>

      {pending && (
        <p role="status" className="mb-4 text-sm text-muted-foreground">
          Saving your review…
        </p>
      )}
      {error && (
        <p role="alert" className="mb-4 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {done || !current ? (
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
                  <Button type="submit" disabled={revealed || pending || !answer.trim()}>Check</Button>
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
                  disabled={pending}
                  onClick={() => void next(g.id)}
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
