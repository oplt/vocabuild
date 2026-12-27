import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, RefreshCw, Sparkles, Volume2, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import {
  EXERCISE_ATTEMPTS_STORAGE_KEY,
  MAX_EXERCISE_ATTEMPTS,
  type ExerciseAttemptEntry,
} from '@/lib/fsrs'
import {
  DAILY_STORIES_STORAGE_KEY,
  DEFAULT_STORY_TOPIC,
  STORY_TOPICS,
  generateDailyStory,
  generateStoryExercises,
  hasCurrentStoryExercises,
  getLocalDateKey,
  getStorySelectionKey,
  getStoryStorageKey,
  selectDueVocabulary,
  type GeneratedStory,
  type StoryTopic,
} from '@/lib/story-generator'
import { cn } from '@/lib/utils'
import type { Word } from '@/lib/vocab-data'
import { providerCacheIdentity, resolveAIProviderConfig } from '@/lib/ai-policy'
import { aiMetrics } from '@/lib/ai-metrics'
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from '@/lib/settings-repository'
import { PageHeader, Panel, StatusBadge } from '../primitives'

const normalizeToken = (token: string) => token.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '')

function speakLocally(text: string, lang?: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = lang || 'en'
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(utterance)
}

function speakText(text: string, lang?: string) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    void chrome.runtime
      .sendMessage({ type: 'SPEAK', text, lang })
      .then((res: { ok?: boolean } | undefined) => {
        if (!res?.ok) speakLocally(text, lang)
      })
      .catch(() => {
        speakLocally(text, lang)
      })
    return
  }
  speakLocally(text, lang)
}

const STORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const STORY_TOPIC_LABELS: Record<StoryTopic, string> = {
  surprise: 'Surprise me',
  everyday: 'Everyday life',
  interview: 'Job interview',
  sport: 'Sport',
  technology: 'Technology',
  travel: 'Travel',
};

function languageCode(value: string): string {
  return value.trim().toLowerCase().split('-')[0] ?? '';
}

function storyKeyMatches(key: string, story: GeneratedStory): boolean {
  const base = `${story.dateKey}:${languageCode(story.targetLanguage)}:${(story.level || 'B1').toUpperCase()}`
  return key === story.dateKey || key.includes(base)
}

function storyGeneratedAtTime(story: GeneratedStory): number {
  const value = typeof story.generatedAt === 'string'
    ? Date.parse(story.generatedAt)
    : Number.NaN;
  return Number.isFinite(value) ? value : 0;
}

function normalizeStories(value: unknown, now = new Date()): Record<string, GeneratedStory> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const cutoff = now.getTime() - STORY_RETENTION_MS
  const normalized: Record<string, GeneratedStory> = {}
  for (const [key, story] of Object.entries(
    value as Record<string, GeneratedStory | null | undefined>,
  )) {
    if (!story || typeof story !== 'object') continue
    const generatedAt = typeof story.generatedAt === 'string'
      ? Date.parse(story.generatedAt)
      : Number.NaN
    // Preserve malformed timestamps rather than deleting data. Legacy
    // date-only keys are not migrated or reused by this composite-key view.
    if (Number.isFinite(generatedAt) && generatedAt < cutoff) continue
    normalized[key] = story
  }
  return normalized
}

export function StoryPage({
  words,
  targetLanguage,
  level,
  settings,
}: {
  words: Word[]
  targetLanguage: string
  level: string
  settings?: UnifiedSettings
}) {
  const todayKey = getLocalDateKey()
  const [storedStories, setStories, storiesLoading] = useExtensionStorage<Record<string, GeneratedStory> | null>(
    DAILY_STORIES_STORAGE_KEY,
    {},
  )
  const stories = useMemo(() => normalizeStories(storedStories), [storedStories])
  const [, setExerciseAttempts] = useExtensionStorage<ExerciseAttemptEntry[]>(
    EXERCISE_ATTEMPTS_STORAGE_KEY,
    [],
  )
  const exerciseStartRef = useRef(Date.now())
  const [generating, setGenerating] = useState(false)
  const [practicing, setPracticing] = useState(false)
  const [autoGenerate, setAutoGenerate] = useExtensionStorage('story-auto-generate', false)
  const [storedTopic, setStoredTopic] = useExtensionStorage<StoryTopic>('story-topic', DEFAULT_STORY_TOPIC)
  const topic = STORY_TOPICS.includes(storedTopic) ? storedTopic : DEFAULT_STORY_TOPIC
  const requestedKey = useRef<string | null>(null)
  const generationLock = useRef(false)
  const practiceLock = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedWord, setSelectedWord] = useState<Word | null>(null)
  const [answers, setAnswers] = useState<Record<string, number>>({})
  const [submitted, setSubmitted] = useState(false)

  const duePool = selectDueVocabulary(words, 6, 10, targetLanguage)
  const extendedPool = selectDueVocabulary(words, 15, 30, targetLanguage)
  const hasExtendedPool = extendedPool.length > duePool.length
  const selectionKey = getStorySelectionKey(duePool)
  const activeSettings = settings ?? DEFAULT_UNIFIED_SETTINGS
  let providerIdentity: string
  try {
    providerIdentity = providerCacheIdentity(resolveAIProviderConfig(activeSettings, { requireApiKey: false }))
  } catch {
    providerIdentity = JSON.stringify(['unsupported', activeSettings.aiProvider, activeSettings.aiModel, activeSettings.providerBaseUrl])
  }
  const storageKey = getStoryStorageKey(todayKey, targetLanguage, level, selectionKey, providerIdentity, topic)
  const dailyEntry = useMemo(() => {
    const providerMatches = (candidate: GeneratedStory, key: string) => {
      if (candidate.providerIdentity) return candidate.providerIdentity === providerIdentity;
      if (candidate.source === 'offline') return true;
      // Date-only entries predate provider identities and remain compatible
      // daily artifacts. Composite keys carry the provider at index 3.
      if (key === todayKey) return true;
      try {
        const parsed: unknown = JSON.parse(key);
        return Array.isArray(parsed) && parsed[3] === providerIdentity;
      } catch {
        return false;
      }
    };
    const matches = (candidate: GeneratedStory, key: string) =>
      candidate.dateKey === todayKey &&
      languageCode(candidate.targetLanguage) === languageCode(targetLanguage) &&
      (candidate.level || 'B1').toUpperCase() === (level || 'B1').toUpperCase() &&
      (candidate.topic ?? DEFAULT_STORY_TOPIC) === topic &&
      providerMatches(candidate, key);
    const direct = stories[storageKey]
    if (direct && matches(direct, storageKey) && storyKeyMatches(storageKey, direct)) return [storageKey, direct] as const
    return Object.entries(stories)
      .filter(([key, candidate]) => matches(candidate, key) && storyKeyMatches(key, candidate))
      .sort((a, b) => storyGeneratedAtTime(b[1]) - storyGeneratedAtTime(a[1]))[0]
  }, [stories, storageKey, todayKey, targetLanguage, level, providerIdentity, topic])
  const story = dailyEntry?.[1]
  const activeStoryKey = dailyEntry?.[0] ?? storageKey

  useEffect(() => {
    setAnswers({})
    setSubmitted(false)
    setSelectedWord(null)
    exerciseStartRef.current = Date.now()
  }, [story?.id, activeStoryKey])

  const handleGenerate = async (extended = false) => {
    if (generationLock.current || storiesLoading || !duePool.length) return
    generationLock.current = true
    if (story) aiMetrics.recordStoryRegeneration()
    setGenerating(true)
    setError(null)
    setAnswers({})
    setSubmitted(false)
    setSelectedWord(null)
    try {
      const next = await generateDailyStory(words, {
        targetLanguage,
        preferredLevel: level,
        allowOfflineFallback: false,
        topic,
        includeMoreWords: extended,
      })
      await setStories((prev) => {
        const key = getStoryStorageKey(next.dateKey, next.targetLanguage, next.level, next.selectionKey ?? selectionKey, next.providerIdentity ?? providerIdentity, next.topic ?? topic)
        const entries = Object.entries({ ...normalizeStories(prev), [key]: next })
          .sort((a, b) => storyGeneratedAtTime(b[1]) - storyGeneratedAtTime(a[1]))
          .slice(0, 90)
        return Object.fromEntries(entries)
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate daily story.')
    } finally {
      generationLock.current = false
      setGenerating(false)
    }
  }

  useEffect(() => {
    if (!autoGenerate || storiesLoading || story || generating || !duePool.length || requestedKey.current === storageKey) return
    requestedKey.current = storageKey
    void handleGenerate()
  }, [autoGenerate, storiesLoading, story, generating, duePool.length, storageKey])

  const handlePractice = async () => {
    if (!story || practiceLock.current) return
    const storyId = story.id
    const storyKey = activeStoryKey
    practiceLock.current = storyId
    setPracticing(true)
    setError(null)
    setAnswers({})
    setSubmitted(false)
    try {
      const updated = await generateStoryExercises(story)
      await setStories((prev) => {
        const current = prev?.[storyKey]
        if (!current || current.id !== storyId) return prev
        return { ...prev, [storyKey]: updated }
      })
      exerciseStartRef.current = Date.now()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate story questions.')
    } finally {
      practiceLock.current = null
      setPracticing(false)
    }
  }

  const wordIndex = useMemo(() => {
    const index = new Map<string, Word>()
    const targets = new Set((story?.targetWords ?? []).map(t => t.trim().toLowerCase()))
    for (const word of words) {
      const lang = word.language?.toLowerCase().split('-')[0]
      if (lang !== story?.targetLanguage.toLowerCase().split('-')[0]) continue
      const term = word.term.trim().toLowerCase()
      if (targets.has(term) && !index.has(term)) index.set(term, word)
    }
    return index
  }, [words, story])
  const findWordForToken = (token: string) => wordIndex.get(normalizeToken(token))
  const hasCurrentExercises = story ? hasCurrentStoryExercises(story) : false

  const correctCount = story
    ? story.exercises.filter((ex) => answers[ex.id] === ex.answerIndex).length
    : 0

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Daily Story"
        description="A personalized graded story with a focused set of due words. Practice questions are generated on demand."
      >
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void handleGenerate()} disabled={generating || practicing || storiesLoading || duePool.length === 0}>
            {story ? <RefreshCw className={cn('size-4', generating && 'animate-spin')} aria-hidden="true" /> : <Sparkles className="size-4" aria-hidden="true" />}
            {generating ? 'Generating…' : story ? 'Regenerate story' : 'Generate daily story'}
          </Button>
          <Button variant="secondary" onClick={() => void handleGenerate(true)} disabled={generating || practicing || storiesLoading || duePool.length === 0 || !hasExtendedPool}>
            Include more words
          </Button>
        </div>
      </PageHeader>

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="story-topic" className="text-sm font-medium">Story setting</label>
          <select
            id="story-topic"
            value={topic}
            onChange={e => {
              setError(null)
              void setStoredTopic(e.target.value as StoryTopic)
            }}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            {STORY_TOPICS.map(value => (
              <option key={value} value={value}>{STORY_TOPIC_LABELS[value]}</option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={autoGenerate} onChange={e => void setAutoGenerate(e.target.checked)} />
          Automatically generate a daily story when I open this page (uses AI credits)
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        Approximate credit use: one story request, plus at most one repair. Practice questions are generated separately.
      </p>
      <p className="text-xs text-muted-foreground">
        {hasExtendedPool
          ? `Extended set (${extendedPool.length} words): ${extendedPool.map((word) => word.term).join(', ')}`
          : 'No additional words are available for a longer story.'}
      </p>

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {!storiesLoading && !story && (
        <Panel title="Ready for today's story">
          <p className="mb-3 text-sm leading-relaxed text-muted-foreground">
            Setting: <strong>{STORY_TOPIC_LABELS[topic]}</strong>. We selected <strong>{duePool.length}</strong> review words from your deck at CEFR level <strong>{level}</strong>.
            Generate a focused story; omitted words become your next practice set.
          </p>
          <div className="mb-4 flex flex-wrap gap-1.5">
            {duePool.map((w) => (
              <span key={w.id} className="rounded-md bg-secondary px-2 py-0.5 text-xs text-foreground">
                {w.term}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void handleGenerate()} disabled={generating || practicing || storiesLoading || duePool.length === 0}>
              <Sparkles className="size-4" aria-hidden="true" />
              {generating ? 'Generating…' : 'Generate daily story'}
            </Button>
            <Button variant="secondary" onClick={() => void handleGenerate(true)} disabled={generating || practicing || storiesLoading || duePool.length === 0 || !hasExtendedPool}>
              Include more words
            </Button>
          </div>
        </Panel>
      )}

      {story && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="rounded-md border bg-card px-2 py-1 font-medium text-foreground">
              {STORY_TOPIC_LABELS[story.topic ?? DEFAULT_STORY_TOPIC]}
            </span>
            <span className="rounded-md border bg-card px-2 py-1 font-medium text-foreground">
              Level {story.level}
            </span>
            <span className="rounded-md border bg-card px-2 py-1">
              Coverage: {story.coveredWords.length}/{story.targetWords.length} words ({story.coverageRate}%)
            </span>
            <span className="rounded-md border bg-card px-2 py-1">
              {story.source === 'ai' ? 'AI-generated' : 'Offline vocabulary practice (not an AI story)'}
            </span>
          </div>

          {story.missingWords.length > 0 && (
            <p role="status" className="text-sm text-muted-foreground">
              Next practice set: {story.missingWords.join(', ')}.
            </p>
          )}

          <div className="grid gap-4 xl:grid-cols-[1fr_17rem]">
            <article className="rounded-xl border bg-card p-6 shadow-[var(--shadow-subtle)] md:p-8">
              <div className="mb-4 flex items-start justify-between gap-3">
                <h2 className="text-2xl font-semibold tracking-tight text-balance">{story.title}</h2>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Listen to story"
                  onClick={() => speakText(story.paragraphs.join(' '), story.targetLanguage)}
                >
                  <Volume2 className="size-4" />
                </Button>
              </div>

              <div className="flex max-w-prose flex-col gap-4 text-base leading-loose">
                {story.paragraphs.map((para, i) => (
                  <p key={i}>
                    {para.split(' ').map((token, j) => {
                      const matched = findWordForToken(token)
                      if (!matched) return <span key={j}>{token}{' '}</span>
                      const isTarget = matched && story.targetWords.some((t) => t.toLowerCase() === matched.term.toLowerCase())
                      return (
                        <span key={j}>
                          <button
                            type="button"
                            onClick={() => matched && setSelectedWord(matched)}
                            className={cn(
                              'rounded-sm px-0.5 transition-colors',
                              matched && 'cursor-pointer hover:bg-accent',
                              isTarget && 'bg-accent/70 font-medium underline decoration-primary decoration-2 underline-offset-4',
                              selectedWord?.id === matched?.id && matched && 'bg-accent',
                            )}
                          >
                            {token}
                          </button>{' '}
                        </span>
                      )
                    })}
                  </p>
                ))}
              </div>
            </article>

            <aside className="flex flex-col gap-4">
              <Panel title="Word inspector">
                {selectedWord ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-lg font-semibold">{selectedWord.term}</p>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Pronounce ${selectedWord.term}`}
                        onClick={() => speakText(selectedWord.term, selectedWord.language ?? story.targetLanguage)}
                      >
                        <Volume2 className="size-4" />
                      </Button>
                    </div>
                    <StatusBadge status={selectedWord.status} />
                    <p className="text-sm font-medium text-primary">{selectedWord.translation}</p>
                    {selectedWord.definition && selectedWord.definition !== selectedWord.translation && (
                      <p className="text-xs text-muted-foreground">{selectedWord.definition}</p>
                    )}
                    {selectedWord.example && (
                      <p className="text-xs leading-relaxed text-muted-foreground italic">{selectedWord.example}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Click any highlighted target word in the story to inspect its meaning and FSRS status.
                  </p>
                )}
              </Panel>

              <Panel title="Target-word coverage">
                <div className="flex flex-wrap gap-1.5">
                  {story.coveredWords.map((term) => (
                    <span key={term} className="rounded bg-mastered/15 px-2 py-0.5 text-xs font-medium text-mastered">
                      {term}
                    </span>
                  ))}
                  {story.missingWords.map((term) => (
                    <span key={term} className="rounded bg-secondary px-2 py-0.5 text-xs text-muted-foreground line-through">
                      {term}
                    </span>
                  ))}
                </div>
              </Panel>
            </aside>
          </div>

          {!hasCurrentExercises && (
            <Panel title="Practice this story">
              <p className="mb-3 text-sm text-muted-foreground">
                Generate two comprehension questions for this exact story only when you are ready.
              </p>
              <Button onClick={() => void handlePractice()} disabled={practicing || generating}>
                {practicing ? 'Generating questions…' : 'Practice this story'}
              </Button>
            </Panel>
          )}

          {story.exercises.length > 0 && (
            <Panel
              title={hasCurrentExercises ? 'Comprehension practice' : 'Legacy practice'}
              action={
                submitted ? (
                  <span className="font-mono text-xs font-semibold text-primary">
                    Score: {correctCount}/{story.exercises.length}
                  </span>
                ) : null
              }
            >
              {!hasCurrentExercises && (
                <p className="mb-3 text-sm text-muted-foreground">
                  This older question set is retained for compatibility. Generate the new two-question set when ready.
                </p>
              )}
              <div className="flex flex-col gap-5">
                {story.exercises.map((ex, idx) => {
                  const chosen = answers[ex.id]
                  const isCorrect = chosen === ex.answerIndex
                  return (
                    <div key={ex.id} className="flex flex-col gap-2 border-b pb-4 last:border-b-0 last:pb-0">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium uppercase text-muted-foreground">
                          {ex.type}
                        </span>
                        <p className="text-sm font-medium">
                          {idx + 1}. {ex.question}
                        </p>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {ex.options.map((opt, optIdx) => {
                          const selected = chosen === optIdx
                          const showRight = submitted && optIdx === ex.answerIndex
                          const showWrong = submitted && selected && !isCorrect
                          return (
                            <button
                              key={optIdx}
                              type="button"
                              disabled={submitted}
                              onClick={() => setAnswers((prev) => ({ ...prev, [ex.id]: optIdx }))}
                              className={cn(
                                'flex items-center justify-between rounded-md border px-3 py-2 text-left text-sm transition-colors',
                                !submitted && selected && 'border-primary bg-accent',
                                !submitted && !selected && 'hover:bg-secondary',
                                showRight && 'border-mastered bg-mastered/15 text-foreground',
                                showWrong && 'border-destructive bg-destructive/15 text-foreground',
                              )}
                            >
                              <span>{opt}</span>
                              {showRight && <CheckCircle2 className="size-4 shrink-0 text-mastered" />}
                              {showWrong && <XCircle className="size-4 shrink-0 text-destructive" />}
                            </button>
                          )
                        })}
                      </div>
                      {submitted && ex.explanation && (
                        <p className="text-xs leading-relaxed text-muted-foreground">{ex.explanation}</p>
                      )}
                    </div>
                  )
                })}

                <div className="flex items-center gap-3">
                  {!submitted ? (
                    <Button
                      onClick={() => {
                        const now = new Date()
                        const totalMs = Math.min(600_000, Math.max(0, now.getTime() - exerciseStartRef.current))
                        const perExMs = Math.round(totalMs / Math.max(1, story.exercises.length))
                        const entries: ExerciseAttemptEntry[] = story.exercises.map((ex, i) => ({
                          id: `ex_${now.getTime()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
                          type: ex.type,
                          correct: answers[ex.id] === ex.answerIndex,
                          durationMs: perExMs,
                          attemptedAt: now.toISOString(),
                        }))
                        void setExerciseAttempts((prev) =>
                          [...entries, ...(Array.isArray(prev) ? prev : [])].slice(0, MAX_EXERCISE_ATTEMPTS),
                        ).catch((error) => {
                          console.warn('[Vocabuild] Could not save exercise attempts.', error)
                        })
                        setSubmitted(true)
                        aiMetrics.recordStoryExerciseSubmission()
                      }}
                      disabled={Object.keys(answers).length < story.exercises.length}
                    >
                      Check answers
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setAnswers({})
                        setSubmitted(false)
                        exerciseStartRef.current = Date.now()
                      }}
                    >
                      Try again
                    </Button>
                  )}
                </div>
              </div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}
