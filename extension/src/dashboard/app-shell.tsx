import { lazy, Suspense, useEffect, useState } from 'react'
import {
  BookOpen,
  BookText,
  Bot,
  ChartLine,
  CircleUserRound,
  Dumbbell,
  Layers,
  LayoutGrid,
  NotebookTabs,
  Settings,
  Sparkles,
} from 'lucide-react'
import {
  EXERCISE_ATTEMPTS_STORAGE_KEY,
  MAX_EXERCISE_ATTEMPTS,
  REVIEW_LOGS_STORAGE_KEY,
  type ExerciseAttemptEntry,
  type FSRSReviewLogEntry,
} from '@/lib/fsrs'
import {
  backfillReviewHistoryFromStorage,
  getDailyReviewStats,
  type DailyReviewStats,
} from '@/lib/review-history'
import { cn } from '@/lib/utils'
import { isRtlLanguage } from '@/theme'
import { OverviewPage } from './pages/overview'
const VocabularyPage = lazy(() =>
  import('./pages/vocabulary').then((module) => ({
    default: module.VocabularyPage,
  })),
);

const ReviewPage = lazy(() =>
  import('./pages/review').then((module) => ({
    default: module.ReviewPage,
  })),
);

const ExercisesPage = lazy(() =>
  import('./pages/exercises').then((module) => ({
    default: module.ExercisesPage,
  })),
);

const StoryPage = lazy(() =>
  import('./pages/story').then((module) => ({
    default: module.StoryPage,
  })),
);

const TutorPage = lazy(() =>
  import('./pages/tutor').then((module) => ({
    default: module.TutorPage,
  })),
);

const AnalyticsPage = lazy(() =>
  import('./pages/analytics').then((module) => ({
    default: module.AnalyticsPage,
  })),
);

const ReaderPage = lazy(() =>
  import('./pages/reader').then((module) => ({
    default: module.ReaderPage,
  })),
);
import { SettingsPage, languageLabels } from './pages/settings'
import {
  DEFAULT_UNIFIED_SETTINGS,
  loadUnifiedSettings,
  saveUnifiedSettings,
  SETTINGS_STORAGE_KEY,
  type UnifiedSettings,
} from '@/lib/settings-repository'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import { useVocabulary } from '@/hooks/use-vocabulary'

export type PageId =
  | 'overview'
  | 'vocabulary'
  | 'review'
  | 'exercises'
  | 'story'
  | 'reader'
  | 'tutor'
  | 'analytics'
  | 'settings'

const nav: { id: PageId; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'vocabulary', label: 'Vocabulary', icon: NotebookTabs },
  { id: 'review', label: 'Review', icon: Layers },
  { id: 'exercises', label: 'Exercises', icon: Dumbbell },
  { id: 'story', label: 'Daily Story', icon: Sparkles },
  { id: 'reader', label: 'Reader', icon: BookText },
  { id: 'tutor', label: 'AI Tutor', icon: Bot },
  { id: 'analytics', label: 'Analytics', icon: ChartLine },
  { id: 'settings', label: 'Settings', icon: Settings },
]

function getInitialPage(): PageId {
  if (typeof window === 'undefined') return 'overview'
  const param = new URLSearchParams(window.location.search).get('page')
  if (param && nav.some((item) => item.id === param)) {
    return param as PageId
  }
  return 'overview'
}

export function AppShell() {
  const [page, setPageState] = useState<PageId>(getInitialPage)

  function setPage(nextPage: PageId) {
    const url = new URL(window.location.href)

    url.searchParams.set('page', nextPage)

    if (url.href !== window.location.href) {
      window.history.pushState({}, '', url)
    }

    setPageState(nextPage)
  }

  useEffect(() => {
    const handlePopState = () => {
      setPageState(getInitialPage())
    }

    window.addEventListener('popstate', handlePopState)

    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [])
  const [words, vocabulary, wordsLoading, wordsError] = useVocabulary()
  const [settings, setSettings, settingsLoading] = useExtensionStorage<UnifiedSettings>(
    SETTINGS_STORAGE_KEY,
    DEFAULT_UNIFIED_SETTINGS,
  )
  const [reviewLogs, , logsLoading] = useExtensionStorage<FSRSReviewLogEntry[]>(REVIEW_LOGS_STORAGE_KEY, [])
  const [dailyStats, setDailyStats] = useState<DailyReviewStats[]>([])
  const [exerciseAttempts, setExerciseAttempts, attemptsLoading] = useExtensionStorage<ExerciseAttemptEntry[]>(
    EXERCISE_ATTEMPTS_STORAGE_KEY,
    [],
  )
  const loading = wordsLoading || settingsLoading || logsLoading || attemptsLoading
  const dir = isRtlLanguage(settings.learningLanguage) ? 'rtl' : 'ltr'
  const { addWord, updateWord, removeWord, applyReview, undoReview, resetWords, resetAllLearningData, loadDemoWords } = vocabulary

  if (wordsError) {
    return (
      <main className="mx-auto max-w-xl p-8">
        <div
          role="alert"
          className="rounded-lg border border-destructive/50 p-6"
        >
          <h1 className="text-xl font-semibold">
            Vocabulary could not be loaded
          </h1>

          <p className="mt-2 text-sm text-muted-foreground">
            Your vocabulary database is currently unavailable.
            Your saved words have not been intentionally deleted.
          </p>

          <button
            type="button"
            className="mt-4 rounded-md bg-primary px-4 py-2 text-primary-foreground"
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </div>
      </main>
    )
  }

  useEffect(() => {
    void loadUnifiedSettings()
  }, [])

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('dir', dir)
    }
  }, [dir])

  // Backfill the capped chrome.storage log list once, then read the daily
  // aggregates. Re-reads after each review so the overview stays current.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        await backfillReviewHistoryFromStorage()
        const rows = await getDailyReviewStats()
        if (!cancelled) setDailyStats(rows)
      } catch (error) {
        console.warn('[Vocabuild] Could not load review history.', error)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reviewLogs])

  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b bg-background/90 px-4 backdrop-blur md:px-6">
        <div className="flex items-center gap-2">
          <BookOpen className="size-5 text-primary" aria-hidden="true" />
          <span className="text-lg font-semibold tracking-tight">vocabuild</span>
          <span className="ml-2 hidden rounded border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline">
            workspace
          </span>
        </div>
        <div className="flex items-center gap-4 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase"
            >
              {settings.learningLanguage}
            </span>
            {languageLabels[settings.learningLanguage] ?? settings.learningLanguage} · {settings.level}
          </span>
          <button
            type="button"
            onClick={() => setPage('settings')}
            className="rounded-full text-foreground hover:text-primary focus-visible:outline-2"
            aria-label="Account and settings"
          >
            <CircleUserRound className="size-5" />
          </button>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col md:flex-row">
        <nav
          aria-label="Dashboard"
          className="sticky top-14 z-10 border-b bg-background md:h-[calc(100dvh-3.5rem)] md:w-52 md:shrink-0 md:border-r md:border-b-0"
        >
          <ul className="flex gap-1 overflow-x-auto p-2 md:flex-col md:p-4">
            {nav.map((item) => {
              const Icon = item.icon
              const active = page === item.id
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => setPage(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex w-full items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2 text-sm transition-colors',
                      active
                        ? 'bg-sidebar-accent font-medium text-primary'
                        : 'text-sidebar-foreground hover:bg-secondary hover:text-foreground',
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    {item.label}
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>

        <main className="min-w-0 flex-1 p-4 md:p-8">
          <Suspense
            fallback={
              <p role="status">
                Loading workspace…
              </p>
            }
          >
            {loading && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading your vocabulary…
              </p>
            )}
            {!loading && page === 'overview' && (
              <OverviewPage
                words={words}
                reviewLogs={reviewLogs}
                dailyStats={dailyStats}
                dailyGoal={settings.dailyGoal}
                onNavigate={setPage}
              />
            )}
            {!loading && page === 'vocabulary' && (
              <VocabularyPage words={words} onUpdate={updateWord} onAdd={addWord} onRemove={removeWord} />
            )}
            {!loading && page === 'review' && (
              <ReviewPage words={words} onApplyReview={applyReview} onUndoReview={undoReview} />
            )}
            {!loading && page === 'exercises' && (
              <ExercisesPage
                words={words}
                targetLanguage={settings.learningLanguage}
                onRecordPractice={(entries) =>
                  void setExerciseAttempts((prev) =>
                    [...entries, ...prev].slice(0, MAX_EXERCISE_ATTEMPTS),
                  )
                }
              />
            )}
            {!loading && page === 'story' && (
              <StoryPage words={words} targetLanguage={settings.learningLanguage} level={settings.level} />
            )}
            {!loading && page === 'reader' && <ReaderPage words={words} onAdd={addWord} />}
            {!loading && page === 'tutor' && <TutorPage words={words} />}
            {!loading && page === 'analytics' && (
              <AnalyticsPage
                words={words}
                reviewLogs={reviewLogs}
                exerciseAttempts={exerciseAttempts}
                dailyGoal={settings.dailyGoal}
                dailyStats={dailyStats}
              />
            )}
            {!loading && page === 'settings' && (
              <SettingsPage
                settings={settings}
                onSave={async (next) => {
                  const saved = await saveUnifiedSettings(next)
                  await setSettings(saved)
                }}
                onResetVocabulary={resetWords}
                onResetAllLearningData={resetAllLearningData}
                onLoadDemoVocabulary={loadDemoWords}
              />
            )}
          </Suspense>
        </main>
      </div>
    </div>
  )
}
