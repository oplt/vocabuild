import { useId, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Dumbbell,
  Headphones,
  Languages,
  PenLine,
  Puzzle,
  RotateCcw,
  Shuffle,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import {
  EXERCISE_TYPES,
  answerMatches,
  collectEncounteredWords,
  findTermMatch,
  generateExercises,
  getLanguageDisplayName,
  normalizeAnswer,
  type Exercise,
  type ExerciseType,
  type FreeWritingExercise,
  type GrammaticalInflectionExercise,
  type ListeningSpellingExercise,
  type SentenceCompletionExercise,
  type SynonymMatchingExercise,
  type TranslationRecallExercise,
} from '@/lib/exercises'
import {
  EXERCISE_ATTEMPTS_STORAGE_KEY,
  MAX_EXERCISE_ATTEMPTS,
  type ExerciseAttemptEntry,
} from '@/lib/fsrs'
import { cn } from '@/lib/utils'
import type { Word } from '@/lib/vocab-data'
import { evaluateWriting, type WritingFeedback, type WritingVerdict } from '@/lib/writing-feedback'
import { PageHeader, Panel, ProgressRing } from '../primitives'

const fieldClass =
  'h-9 w-full rounded-md border bg-input/20 px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-70'

const TYPE_META: Record<
  ExerciseType,
  { title: string; description: string; emptyHint: string; icon: typeof Dumbbell }
> = {
  'translation-recall': {
    title: 'Translation Recall',
    description: 'Recall meanings in both directions.',
    emptyHint: 'Add words to unlock this exercise.',
    icon: Languages,
  },
  'sentence-completion': {
    title: 'Sentence Completion',
    description: 'Fill the missing word in real example sentences.',
    emptyHint: 'Needs words with example sentences.',
    icon: PenLine,
  },
  'listening-spelling': {
    title: 'Listening & Spelling',
    description: 'Hear a word and spell it correctly.',
    emptyHint: 'Add words to unlock this exercise.',
    icon: Headphones,
  },
  'synonym-matching': {
    title: 'Synonym Matching',
    description: 'Match each word to its meaning.',
    emptyHint: 'Needs at least 2 words with meanings.',
    icon: Shuffle,
  },
  'grammatical-inflection': {
    title: 'Grammatical Inflection',
    description: 'Choose the form that fits the sentence.',
    emptyHint: 'Needs example sentences with inflected forms.',
    icon: Puzzle,
  },
  'free-writing': {
    title: 'Free Writing',
    description: 'Write your own sentence and get feedback.',
    emptyHint: 'Add words to unlock this exercise.',
    icon: Sparkles,
  },
}

const VERDICT_LABELS: Record<WritingVerdict, string> = {
  correct: 'Correct',
  partial: 'Almost there',
  incorrect: 'Needs work',
}

const VERDICT_STYLES: Record<WritingVerdict, string> = {
  correct: 'text-mastered',
  partial: 'text-primary',
  incorrect: 'text-destructive',
}

interface ActiveSession {
  key: number
  type: ExerciseType
  items: Exercise[]
}

interface SessionResult {
  id: string
  correct: boolean
  label: string
  durationMs: number
}

function speakTerm(text: string, lang?: string) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    void chrome.runtime.sendMessage({ type: 'SPEAK', text, lang }).catch(() => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(text))
      }
    })
    return
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text))
  }
}

function HintToggle({ hint }: { hint: string }) {
  const [shown, setShown] = useState(false)
  if (!hint) return null
  if (shown) {
    return <p className="mt-3 text-xs text-muted-foreground">Hint: {hint}</p>
  }
  return (
    <div className="mt-3">
      <Button variant="ghost" size="sm" className="h-auto px-0 py-0 text-xs" onClick={() => setShown(true)}>
        Show hint
      </Button>
    </div>
  )
}

function AnswerFeedback({
  correct,
  correctText,
  detail,
}: {
  correct: boolean
  correctText?: string
  detail?: string
}) {
  return (
    <div
      role="status"
      className={cn(
        'mt-4 rounded-lg border px-3 py-2 text-sm',
        correct ? 'border-mastered bg-mastered/15' : 'border-destructive bg-destructive/15',
      )}
    >
      <p className="flex items-start gap-2">
        {correct ? (
          <Check className="mt-0.5 size-4 shrink-0 text-mastered" aria-hidden="true" />
        ) : (
          <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        )}
        <span>
          {correct ? 'Correct!' : 'Not quite.'}
          {!correct && correctText && (
            <>
              {' '}
              Correct answer: <strong>{correctText}</strong>.
            </>
          )}
          {detail && <span className="mt-1 block text-muted-foreground">{detail}</span>}
        </span>
      </p>
    </div>
  )
}

function TranslationRecallCard({
  exercise,
  onChecked,
}: {
  exercise: TranslationRecallExercise
  onChecked: (correct: boolean) => void
}) {
  const [answer, setAnswer] = useState('')
  const [checked, setChecked] = useState(false)
  const [correct, setCorrect] = useState(false)
  const inputId = useId()

  const check = () => {
    if (!answer.trim() || checked) return
    const isCorrect = answerMatches(exercise.answer, answer)
    setCorrect(isCorrect)
    setChecked(true)
    onChecked(isCorrect)
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <p className="text-base font-medium leading-relaxed">{exercise.prompt}</p>
        {exercise.direction === 'term-to-translation' && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            onClick={() => speakTerm(exercise.term, exercise.language)}
            aria-label="Play word pronunciation"
          >
            <Volume2 className="size-4" aria-hidden="true" />
          </Button>
        )}
      </div>
      <HintToggle hint={exercise.hint} />
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault()
          check()
        }}
      >
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium">
          Your answer
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={inputId}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            disabled={checked}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={exercise.direction === 'term-to-translation' ? 'Type the meaning…' : 'Type the word…'}
            className={cn(fieldClass, 'flex-1')}
          />
          <Button type="submit" disabled={checked || !answer.trim()}>
            {checked ? 'Checked' : 'Check'}
          </Button>
        </div>
      </form>
      {checked && <AnswerFeedback correct={correct} correctText={exercise.answer} />}
    </div>
  )
}

function SentenceCompletionCard({
  exercise,
  onChecked,
}: {
  exercise: SentenceCompletionExercise
  onChecked: (correct: boolean) => void
}) {
  const [answer, setAnswer] = useState('')
  const [checked, setChecked] = useState(false)
  const [correct, setCorrect] = useState(false)
  const inputId = useId()

  const check = () => {
    if (!answer.trim() || checked) return
    const isCorrect = answerMatches(exercise.answer, answer)
    setCorrect(isCorrect)
    setChecked(true)
    onChecked(isCorrect)
  }

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">Complete the sentence with the missing word.</p>
      <div className="rounded-lg border bg-secondary/40 p-4 text-base leading-relaxed">
        <p className="whitespace-pre-wrap">
          {exercise.before}
          <span
            className={cn(
              'mx-1 inline-block min-w-24 border-b-2 px-2 text-center align-baseline font-medium',
              checked
                ? correct
                  ? 'border-mastered text-mastered'
                  : 'border-destructive text-destructive'
                : 'border-primary text-primary',
            )}
          >
            {checked ? exercise.answer : '?'}
          </span>
          {exercise.after}
        </p>
      </div>
      <HintToggle hint={exercise.hint} />
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault()
          check()
        }}
      >
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium">
          Missing word
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={inputId}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            disabled={checked}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Type the missing word…"
            className={cn(fieldClass, 'flex-1')}
          />
          <Button type="submit" disabled={checked || !answer.trim()}>
            {checked ? 'Checked' : 'Check'}
          </Button>
        </div>
      </form>
      {checked && (
        <AnswerFeedback
          correct={correct}
          correctText={exercise.answer}
          detail={`Sentence: ${exercise.fullSentence}`}
        />
      )}
    </div>
  )
}

function ListeningSpellingCard({
  exercise,
  onChecked,
}: {
  exercise: ListeningSpellingExercise
  onChecked: (correct: boolean) => void
}) {
  const [answer, setAnswer] = useState('')
  const [checked, setChecked] = useState(false)
  const [correct, setCorrect] = useState(false)
  const inputId = useId()

  const check = () => {
    if (!answer.trim() || checked) return
    const isCorrect = normalizeAnswer(answer) === normalizeAnswer(exercise.answer)
    setCorrect(isCorrect)
    setChecked(true)
    onChecked(isCorrect)
  }

  return (
    <div>
      <div className="flex flex-col items-center gap-3 rounded-lg border bg-secondary/40 p-6 text-center">
        <Button
          variant="outline"
          size="lg"
          className="rounded-full"
          onClick={() => speakTerm(exercise.answer, exercise.language)}
          aria-label="Play word audio"
        >
          <Volume2 className="size-5" aria-hidden="true" />
          Play word
        </Button>
        <p className="text-sm text-muted-foreground">Listen and type the word you hear.</p>
      </div>
      <HintToggle hint={exercise.hint} />
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault()
          check()
        }}
      >
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium">
          Spelling
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id={inputId}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            disabled={checked}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Type the word you hear…"
            className={cn(fieldClass, 'flex-1')}
          />
          <Button type="submit" disabled={checked || !answer.trim()}>
            {checked ? 'Checked' : 'Check'}
          </Button>
        </div>
      </form>
      {checked && (
        <AnswerFeedback
          correct={correct}
          correctText={exercise.answer}
          detail={exercise.example ? `Example: ${exercise.example}` : undefined}
        />
      )}
    </div>
  )
}

function SynonymMatchingCard({
  exercise,
  onChecked,
}: {
  exercise: SynonymMatchingExercise
  onChecked: (correct: boolean) => void
}) {
  const [selectedLeft, setSelectedLeft] = useState<string | null>(null)
  const [selectedRight, setSelectedRight] = useState<string | null>(null)
  const [matched, setMatched] = useState<Set<string>>(() => new Set())
  const [mistakes, setMistakes] = useState(0)
  const [wrongPair, setWrongPair] = useState<{ left: string; right: string } | null>(null)
  const [completed, setCompleted] = useState(false)

  const attempt = (leftId: string | null, rightId: string | null) => {
    if (!leftId || !rightId) return
    if (leftId === rightId) {
      const nextMatched = new Set(matched)
      nextMatched.add(leftId)
      setMatched(nextMatched)
      setSelectedLeft(null)
      setSelectedRight(null)
      setWrongPair(null)
      if (nextMatched.size === exercise.pairs.length) {
        setCompleted(true)
        onChecked(mistakes === 0)
      }
    } else {
      setMistakes(mistakes + 1)
      setWrongPair({ left: leftId, right: rightId })
      setSelectedLeft(null)
      setSelectedRight(null)
    }
  }

  const selectLeft = (id: string) => {
    if (matched.has(id)) return
    setWrongPair(null)
    if (selectedRight) {
      attempt(id, selectedRight)
      return
    }
    setSelectedLeft(id === selectedLeft ? null : id)
  }

  const selectRight = (id: string) => {
    if (matched.has(id)) return
    setWrongPair(null)
    if (selectedLeft) {
      attempt(selectedLeft, id)
      return
    }
    setSelectedRight(id === selectedRight ? null : id)
  }

  const itemClass = (id: string, selected: boolean, side: 'left' | 'right') =>
    cn(
      'flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default',
      matched.has(id)
        ? 'border-mastered bg-mastered/15 text-foreground opacity-80'
        : (wrongPair?.left === id && side === 'left') || (wrongPair?.right === id && side === 'right')
          ? 'border-destructive bg-destructive/15'
          : selected
            ? 'border-primary bg-accent'
            : 'hover:bg-secondary',
    )

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">Select a word, then select its meaning.</p>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Words</p>
          <ul className="flex flex-col gap-2">
            {exercise.pairs.map((pair) => (
              <li key={pair.id}>
                <button
                  type="button"
                  disabled={matched.has(pair.id)}
                  aria-pressed={selectedLeft === pair.id || matched.has(pair.id)}
                  onClick={() => selectLeft(pair.id)}
                  className={itemClass(pair.id, selectedLeft === pair.id, 'left')}
                >
                  <span className="min-w-0 flex-1">{pair.term}</span>
                  {matched.has(pair.id) && <Check className="size-4 shrink-0 text-mastered" aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">Meanings</p>
          <ul className="flex flex-col gap-2">
            {exercise.rightColumn.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={matched.has(item.id)}
                  aria-pressed={selectedRight === item.id || matched.has(item.id)}
                  onClick={() => selectRight(item.id)}
                  className={itemClass(item.id, selectedRight === item.id, 'right')}
                >
                  <span className="min-w-0 flex-1">{item.meaning}</span>
                  {matched.has(item.id) && <Check className="size-4 shrink-0 text-mastered" aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div role="status" aria-live="polite" className="mt-4 text-sm">
        {wrongPair ? (
          <p className="text-destructive">Not a match — try again.</p>
        ) : completed ? (
          <p className={mistakes === 0 ? 'font-medium text-mastered' : 'text-foreground'}>
            {mistakes === 0
              ? 'Perfect match!'
              : `All pairs matched with ${mistakes} mistake${mistakes === 1 ? '' : 's'}.`}
          </p>
        ) : (
          <p className="text-muted-foreground">
            {selectedLeft || selectedRight ? 'Now choose its match.' : `${matched.size} of ${exercise.pairs.length} pairs matched.`}
          </p>
        )}
      </div>
    </div>
  )
}

function GrammaticalInflectionCard({
  exercise,
  onChecked,
}: {
  exercise: GrammaticalInflectionExercise
  onChecked: (correct: boolean) => void
}) {
  const [selected, setSelected] = useState<number | null>(null)
  const [checked, setChecked] = useState(false)
  const correct = checked && selected === exercise.correctIndex

  const check = () => {
    if (selected === null || checked) return
    const isCorrect = selected === exercise.correctIndex
    setChecked(true)
    onChecked(isCorrect)
  }

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">
        Choose the correct form of <strong>{exercise.lemma}</strong> for the sentence.
      </p>
      <div className="rounded-lg border bg-secondary/40 p-4 text-base leading-relaxed">
        <p className="whitespace-pre-wrap">
          {exercise.before}
          <span className="mx-1 inline-block min-w-24 border-b-2 border-primary px-2 text-center align-baseline font-medium text-primary">
            {checked ? exercise.answer : '____'}
          </span>
          {exercise.after}
        </p>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        {exercise.options.map((option, optionIndex) => {
          const isSelected = selected === optionIndex
          const isCorrectOption = optionIndex === exercise.correctIndex
          return (
            <button
              key={option}
              type="button"
              disabled={checked}
              aria-pressed={isSelected}
              onClick={() => setSelected(optionIndex)}
              className={cn(
                'rounded-md border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default',
                checked && isCorrectOption
                  ? 'border-mastered bg-mastered/15 text-foreground'
                  : checked && isSelected
                    ? 'border-destructive bg-destructive/15 text-foreground'
                    : isSelected
                      ? 'border-primary bg-accent'
                      : 'hover:bg-secondary',
              )}
            >
              {option}
            </button>
          )
        })}
      </div>
      <div className="mt-4">
        <Button onClick={check} disabled={selected === null || checked}>
          {checked ? 'Checked' : 'Check'}
        </Button>
      </div>
      {checked && (
        <AnswerFeedback
          correct={correct}
          correctText={exercise.answer}
          detail={`${exercise.explanation} Sentence: ${exercise.fullSentence}`}
        />
      )}
    </div>
  )
}

function FreeWritingCard({
  exercise,
  onChecked,
  onReset,
}: {
  exercise: FreeWritingExercise
  onChecked: (correct: boolean) => void
  onReset: () => void
}) {
  const [sentence, setSentence] = useState('')
  const [evaluating, setEvaluating] = useState(false)
  const [feedback, setFeedback] = useState<WritingFeedback | null>(null)
  const [error, setError] = useState<string | null>(null)
  const textareaId = useId()

  const handleChange = (value: string) => {
    setSentence(value)
    if (feedback) {
      setFeedback(null)
      onReset()
    }
  }

  const submit = async () => {
    const trimmed = sentence.trim()
    if (!trimmed || evaluating) return
    setEvaluating(true)
    setError(null)
    try {
      const result = await evaluateWriting({
        sentence: trimmed,
        term: exercise.term,
        meaning: exercise.meaning,
        language: exercise.language,
      })
      setFeedback(result)
      // Local checks are formatting heuristics only; do not award FSRS
      // success solely from them. AI-graded "correct" is the only signal
      // strong enough to count as a successful practice attempt.
      onChecked(result.source === 'ai' && result.verdict === 'correct')
    } catch {
      setError('Could not evaluate your sentence. Please try again.')
    } finally {
      setEvaluating(false)
    }
  }

  const VerdictIcon = feedback
    ? feedback.verdict === 'correct'
      ? Check
      : feedback.verdict === 'partial'
        ? Sparkles
        : X
    : Check

  return (
    <div>
      <p className="text-base font-medium leading-relaxed">{exercise.prompt}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded bg-primary/10 px-2 py-0.5 font-medium text-primary">{exercise.term}</span>
        <span className="text-muted-foreground">{exercise.meaning}</span>
      </div>
      <div className="mt-4">
        <label htmlFor={textareaId} className="mb-1.5 block text-sm font-medium">
          Your sentence in {getLanguageDisplayName(exercise.language)}
        </label>
        <textarea
          id={textareaId}
          value={sentence}
          onChange={(event) => handleChange(event.target.value)}
          disabled={evaluating}
          rows={4}
          placeholder={`Write your own sentence using "${exercise.term}"…`}
          className="min-h-28 w-full resize-y rounded-md border bg-input/20 p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-70"
        />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button onClick={submit} disabled={!sentence.trim() || evaluating}>
          <Sparkles className="size-4" aria-hidden="true" />
          {evaluating ? 'Checking…' : 'Get feedback'}
        </Button>
      </div>
      {error && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div className="mt-4 space-y-3 rounded-lg border bg-secondary/40 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={cn('inline-flex items-center gap-1.5 font-medium', VERDICT_STYLES[feedback.verdict])}>
              <VerdictIcon className="size-4" aria-hidden="true" />
              {VERDICT_LABELS[feedback.verdict]}
            </span>
            <span className="rounded bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
              {feedback.source === 'ai' ? 'AI feedback' : 'Local check'}
            </span>
          </div>
          <p>{feedback.feedback}</p>
          {feedback.correctedSentence.trim() !== sentence.trim() && (
            <p>
              <span className="font-medium">Suggested sentence:</span> {feedback.correctedSentence}
            </p>
          )}
          {feedback.suggestions.length > 0 && (
            <div>
              <p className="font-medium">Suggestions</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                {feedback.suggestions.map((suggestion) => (
                  <li key={suggestion}>{suggestion}</li>
                ))}
              </ul>
            </div>
          )}
          {feedback.note && <p className="text-xs text-muted-foreground">{feedback.note}</p>}
        </div>
      )}
    </div>
  )
}

function exerciseLabel(exercise: Exercise): string {
  if (exercise.type === 'synonym-matching') {
    return exercise.pairs.map((pair) => pair.term).join(', ')
  }
  if (exercise.type === 'grammatical-inflection') {
    return exercise.lemma
  }
  return exercise.term
}

function renderQuestion(
  item: Exercise,
  onChecked: (correct: boolean) => void,
  onReset: () => void,
) {
  switch (item.type) {
    case 'translation-recall':
      return <TranslationRecallCard exercise={item} onChecked={onChecked} />
    case 'sentence-completion':
      return <SentenceCompletionCard exercise={item} onChecked={onChecked} />
    case 'listening-spelling':
      return <ListeningSpellingCard exercise={item} onChecked={onChecked} />
    case 'synonym-matching':
      return <SynonymMatchingCard exercise={item} onChecked={onChecked} />
    case 'grammatical-inflection':
      return <GrammaticalInflectionCard exercise={item} onChecked={onChecked} />
    case 'free-writing':
      return <FreeWritingCard exercise={item} onChecked={onChecked} onReset={onReset} />
  }
}

function SessionRunner({
  type,
  items,
  onExit,
  onComplete,
}: {
  type: ExerciseType
  items: Exercise[]
  onExit: () => void
  onComplete: (results: SessionResult[]) => void
}) {
  const [index, setIndex] = useState(0)
  const [answerCorrect, setAnswerCorrect] = useState<boolean | null>(null)
  const [results, setResults] = useState<SessionResult[]>([])
  const questionShownAtRef = useRef(Date.now())
  const item = items[index]
  if (!item) return null

  const total = items.length
  const meta = TYPE_META[type]
  const Icon = meta.icon
  const isLast = index === total - 1

  const handleNext = () => {
    if (answerCorrect === null) return
    const durationMs = Math.min(300_000, Math.max(0, Date.now() - questionShownAtRef.current))
    const nextResults = [
      ...results,
      { id: item.id, correct: answerCorrect, label: exerciseLabel(item), durationMs },
    ]
    if (isLast) {
      onComplete(nextResults)
      return
    }
    setResults(nextResults)
    setIndex(index + 1)
    setAnswerCorrect(null)
    questionShownAtRef.current = Date.now()
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onExit}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          All exercises
        </Button>
        <p className="text-sm text-muted-foreground">
          Question <span className="font-medium text-foreground">{index + 1}</span> of {total}
        </p>
      </div>
      <div className="mb-6 flex items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{meta.title}</h1>
          <p className="text-sm text-muted-foreground">{meta.description}</p>
        </div>
      </div>
      <div
        className="mb-6 h-2 overflow-hidden rounded-full bg-secondary"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={index + 1}
        aria-label="Exercise progress"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${((index + (answerCorrect !== null ? 1 : 0)) / total) * 100}%` }}
        />
      </div>
      <Panel>
        <div key={`${index}-${item.id}`}>
          {renderQuestion(
            item,
            (correct) => setAnswerCorrect(correct),
            () => setAnswerCorrect(null),
          )}
        </div>
        <div className="mt-5 flex items-center justify-end border-t pt-4">
          <Button onClick={handleNext} disabled={answerCorrect === null}>
            {isLast ? 'Finish' : 'Next question'}
          </Button>
        </div>
      </Panel>
    </div>
  )
}

function SessionSummary({
  type,
  results,
  onRestart,
  onChooseAnother,
}: {
  type: ExerciseType
  results: SessionResult[]
  onRestart: () => void
  onChooseAnother: () => void
}) {
  const total = results.length
  const correct = results.filter((result) => result.correct).length
  const percent = total > 0 ? Math.round((correct / total) * 100) : 0
  const message =
    percent >= 80 ? 'Excellent work!' : percent >= 50 ? 'Good progress — keep practising.' : 'Keep going — review and try again.'

  return (
    <div>
      <PageHeader title="Session complete" description={TYPE_META[type].title} />
      <Panel>
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <ProgressRing value={percent} size={76} />
          <div>
            <p className="text-lg font-semibold">{message}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              You got {correct} of {total} {total === 1 ? 'exercise' : 'exercises'} right.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={onRestart}>
              <RotateCcw className="size-4" aria-hidden="true" />
              Try again
            </Button>
            <Button variant="outline" onClick={onChooseAnother}>
              Choose another exercise
            </Button>
          </div>
        </div>
      </Panel>
      <Panel className="mt-4" title="Your answers">
        <ul className="divide-y">
          {results.map((result) => (
            <li key={result.id} className="flex items-center gap-2 py-2 text-sm">
              {result.correct ? (
                <Check className="size-4 shrink-0 text-mastered" aria-hidden="true" />
              ) : (
                <X className="size-4 shrink-0 text-destructive" aria-hidden="true" />
              )}
              <span className={cn('min-w-0 flex-1 truncate', !result.correct && 'text-muted-foreground')}>
                {result.label}
              </span>
              <span className="text-xs text-muted-foreground">{result.correct ? 'Correct' : 'Review'}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  )
}

function normalizeLangBase(lang?: string): string {
  return (lang ?? '').trim().toLowerCase().split('-')[0] ?? ''
}

function selectUseThreeWordsPool(words: Word[], targetLanguage: string): Word[] {
  const targetBase = normalizeLangBase(targetLanguage)
  const matching = targetBase
    ? words.filter((word) => normalizeLangBase(word.language) === targetBase)
    : words
  const source = matching.length > 0 ? matching : words.filter((word) => !word.language)
  return [...source].sort((a, b) => {
    const aMastered = a.status === 'mastered' ? 1 : 0
    const bMastered = b.status === 'mastered' ? 1 : 0
    if (aMastered !== bMastered) return aMastered - bMastered
    const aDue = a.dueInDays <= 0 ? 0 : 1
    const bDue = b.dueInDays <= 0 ? 0 : 1
    if (aDue !== bDue) return aDue - bDue
    return a.strength - b.strength
  })
}

function UseThreeWordsCard({
  words,
  targetLanguage,
}: {
  words: Word[]
  targetLanguage: string
}) {
  const pool = useMemo(() => selectUseThreeWordsPool(words, targetLanguage), [words, targetLanguage])
  const [roundOffset, setRoundOffset] = useState(0)
  const targets = useMemo(() => {
    if (pool.length === 0) return []
    const count = Math.min(3, pool.length)
    const start = roundOffset % pool.length
    const selected: Word[] = []
    for (let i = 0; i < count; i += 1) {
      const candidate = pool[(start + i) % pool.length]
      if (candidate) selected.push(candidate)
    }
    return selected
  }, [pool, roundOffset])

  const [sentences, setSentences] = useState<Record<string, string>>({})
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({})
  const [feedbackById, setFeedbackById] = useState<Record<string, WritingFeedback>>({})
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [errorById, setErrorById] = useState<Record<string, string>>({})

  const languageLabel = getLanguageDisplayName(targetLanguage)
  const canRotate = pool.length > 3

  const resetRound = () => {
    setRoundOffset((prev) => (prev + 3) % Math.max(1, pool.length))
    setSentences({})
    setCheckedIds({})
    setFeedbackById({})
    setLoadingId(null)
    setErrorById({})
  }

  const checkAllLocal = () => {
    const nextChecked: Record<string, boolean> = {}
    for (const word of targets) {
      nextChecked[word.id] = true
    }
    setCheckedIds(nextChecked)
  }

  const requestFeedback = async (word: Word) => {
    const sentence = (sentences[word.id] ?? '').trim()
    if (!sentence || loadingId !== null) return
    setLoadingId(word.id)
    setErrorById((prev) => {
      const next = { ...prev }
      delete next[word.id]
      return next
    })
    setCheckedIds((prev) => ({ ...prev, [word.id]: true }))
    try {
      const result = await evaluateWriting({
        sentence,
        term: word.term,
        meaning: word.translation,
        language: word.language ?? targetLanguage,
        senseId: word.senseId,
      })
      setFeedbackById((prev) => ({ ...prev, [word.id]: result }))
    } catch {
      setErrorById((prev) => ({
        ...prev,
        [word.id]: 'Could not evaluate this sentence. Please try again.',
      }))
    } finally {
      setLoadingId(null)
    }
  }

  const matchedCount = targets.filter(
    (word) => findTermMatch(sentences[word.id] ?? '', word.term) !== null,
  ).length
  const anyChecked = targets.some((word) => checkedIds[word.id])

  return (
    <Panel
      title="Use 3 words"
      action={
        targets.length > 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={resetRound} disabled={loadingId !== null}>
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {canRotate ? 'New 3 words' : 'Reset'}
          </Button>
        ) : undefined
      }
      className="mb-6"
    >
      {targets.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Add words in {languageLabel} to practise writing short sentences here.
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Write one short sentence per target word in {languageLabel}. Word checks run locally.
            Select <strong>Get AI feedback</strong> on any sentence for an optional AI check (one request per click).
          </p>
          <div className="space-y-4">
            {targets.map((word) => {
              const sentence = sentences[word.id] ?? ''
              const trimmed = sentence.trim()
              const matched = findTermMatch(sentence, word.term) !== null
              const isChecked = Boolean(checkedIds[word.id])
              const feedback = feedbackById[word.id]
              const rowError = errorById[word.id]
              const inputId = `use-word-${word.id}`
              return (
                <div key={word.id} className="rounded-lg border bg-secondary/20 p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <label htmlFor={inputId} className="text-sm font-semibold">
                      {word.term}{' '}
                      <span className="font-normal text-muted-foreground">({word.translation})</span>
                    </label>
                    {isChecked && (
                      <span
                        className={cn(
                          'text-xs font-medium',
                          matched ? 'text-mastered' : 'text-destructive',
                        )}
                      >
                        {matched ? 'Target word found' : 'Target word missing'}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                    <input
                      id={inputId}
                      type="text"
                      value={sentence}
                      onChange={(event) => {
                        const value = event.target.value
                        setSentences((prev) => ({ ...prev, [word.id]: value }))
                        setFeedbackById((prev) => {
                          if (!(word.id in prev)) return prev
                          const next = { ...prev }
                          delete next[word.id]
                          return next
                        })
                        setErrorById((prev) => {
                          if (!(word.id in prev)) return prev
                          const next = { ...prev }
                          delete next[word.id]
                          return next
                        })
                      }}
                      placeholder={`Write a sentence using "${word.term}"…`}
                      className={cn(fieldClass, 'flex-1 bg-background')}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={!trimmed || loadingId !== null}
                      onClick={() => void requestFeedback(word)}
                    >
                      <Sparkles className="size-3.5" aria-hidden="true" />
                      {loadingId === word.id ? 'Checking…' : 'Get AI feedback'}
                    </Button>
                  </div>
                  {rowError && (
                    <p role="alert" className="mt-2 text-xs text-destructive">
                      {rowError}
                    </p>
                  )}
                  {feedback && (
                    <div className="mt-3 space-y-1.5 rounded-md border bg-background p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={cn('font-medium', VERDICT_STYLES[feedback.verdict])}>
                          {VERDICT_LABELS[feedback.verdict]}
                        </span>
                        <span className="rounded bg-secondary px-2 py-0.5 text-muted-foreground">
                          {feedback.source === 'ai' ? 'AI feedback' : 'Local check'}
                        </span>
                      </div>
                      <p className="text-sm">{feedback.feedback}</p>
                      {feedback.correctedSentence.trim() !== trimmed && (
                        <p>
                          <span className="font-medium">Suggested:</span> {feedback.correctedSentence}
                        </p>
                      )}
                      {feedback.suggestions.length > 0 && (
                        <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                          {feedback.suggestions.map((suggestion) => (
                            <li key={suggestion}>{suggestion}</li>
                          ))}
                        </ul>
                      )}
                      {feedback.note && <p className="text-muted-foreground">{feedback.note}</p>}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={checkAllLocal}>
              Check sentences
            </Button>
            {anyChecked && (
              <p role="status" className="text-xs text-muted-foreground">
                Local word check: {matchedCount} of {targets.length} target{' '}
                {targets.length === 1 ? 'word' : 'words'} found.
              </p>
            )}
          </div>
        </div>
      )}
    </Panel>
  )
}

export function ExercisesPage({
  words,
  targetLanguage,
  onRecordPractice,
}: {
  words: Word[]
  targetLanguage: string
  onRecordPractice?: (attempts: ExerciseAttemptEntry[]) => void
}) {
  const [history, , historyLoading] = useExtensionStorage<unknown>('history', [])
  const [storedAttempts, setStoredAttempts] = useExtensionStorage<ExerciseAttemptEntry[] | null>(
    EXERCISE_ATTEMPTS_STORAGE_KEY,
    [],
  )
  const attempts = useMemo(
    () => (Array.isArray(storedAttempts) ? storedAttempts : []),
    [storedAttempts],
  )
  const [session, setSession] = useState<ActiveSession | null>(null)
  const [summary, setSummary] = useState<SessionResult[] | null>(null)

  const encountered = useMemo(
    () => collectEncounteredWords(history, words, targetLanguage),
    [history, words, targetLanguage],
  )
  const exerciseMap = useMemo(() => generateExercises(encountered), [encountered])

  const handleSessionComplete = (results: SessionResult[]) => {
    setSummary(results)
    if (!session) return
    const now = new Date()
    const entries: ExerciseAttemptEntry[] = results.map((r, i) => ({
      id: `ex_${now.getTime()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      type: session.type,
      term: r.label,
      correct: r.correct,
      durationMs: r.durationMs,
      attemptedAt: now.toISOString(),
    }))
    if (onRecordPractice) {
      onRecordPractice(entries)
    } else {
      void setStoredAttempts((prev) =>
        [...entries, ...(Array.isArray(prev) ? prev : [])].slice(0, MAX_EXERCISE_ATTEMPTS),
      ).catch((error) => {
        console.warn('[Vocabuild] Could not save exercise attempts.', error)
      })
    }
  }

  const startSession = (type: ExerciseType) => {
    const items = exerciseMap[type]
    if (items.length === 0) return
    setSummary(null)
    setSession({ key: 1, type, items })
  }

  const exitSession = () => {
    setSummary(null)
    setSession(null)
  }

  const restartSession = () => {
    setSummary(null)
    setSession((prev) => (prev ? { ...prev, key: prev.key + 1 } : prev))
  }

  if (session && summary) {
    return (
      <SessionSummary
        type={session.type}
        results={summary}
        onRestart={restartSession}
        onChooseAnother={exitSession}
      />
    )
  }

  if (session) {
    return (
      <SessionRunner
        key={session.key}
        type={session.type}
        items={session.items}
        onExit={exitSession}
        onComplete={handleSessionComplete}
      />
    )
  }

  const source = encountered[0]?.source

  return (
    <div>
      <PageHeader title="Use words" description="Write short sentences with your target words or practise recent lookups." />
      <UseThreeWordsCard key={normalizeLangBase(targetLanguage)} words={words} targetLanguage={targetLanguage} />
      {historyLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading your exercise words…
        </p>
      ) : encountered.length === 0 ? (
        <Panel>
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <span className="flex size-11 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <Dumbbell className="size-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-medium">No words to practise yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Look up words while browsing or add them to your vocabulary, then come back for exercises.
              </p>
            </div>
          </div>
        </Panel>
      ) : (
        <>
          <div
            className={cn(
              'mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm',
              source === 'history' ? 'bg-secondary/40' : 'border-primary/30 bg-primary/5',
            )}
          >
            <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <p>
              {source === 'history'
                ? `Using ${encountered.length} word${encountered.length === 1 ? '' : 's'} from your browsing history.`
                : 'No browsing history yet — these exercises use your saved vocabulary instead. Look up words while browsing to practise your recent lookups here.'}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {EXERCISE_TYPES.map((type) => {
              const meta = TYPE_META[type]
              const Icon = meta.icon
              const count = exerciseMap[type].length
              const attemptsForType = attempts.filter((a) => a.type === type)
              const accuracyForType =
                attemptsForType.length > 0
                  ? Math.round(
                      (attemptsForType.filter((a) => a.correct).length / attemptsForType.length) *
                        100,
                    )
                  : null
              return (
                <article
                  key={type}
                  className="flex flex-col rounded-xl border bg-card p-4 shadow-[var(--shadow-subtle)]"
                >
                  <div className="flex items-start gap-3">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold">{meta.title}</h2>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{meta.description}</p>
                    </div>
                  </div>
                  <p className="mt-4 text-xs text-muted-foreground">
                    {count > 0 ? `${count} ${count === 1 ? 'exercise' : 'exercises'} ready` : meta.emptyHint}
                    {accuracyForType !== null ? ` · ${accuracyForType}% accuracy (${attemptsForType.length})` : ''}
                  </p>
                  <div className="mt-4 pt-1">
                    <Button
                      className="w-full"
                      disabled={count === 0}
                      onClick={() => startSession(type)}
                      aria-label={`Start ${meta.title}`}
                    >
                      Start
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
