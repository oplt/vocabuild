import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  ChartLine,
  CircleUserRound,
  Dumbbell,
  History,
  Layers,
  LayoutGrid,
  Monitor,
  Moon,
  NotebookTabs,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react'
import { useAppTheme } from '@/components/AppThemeProvider'
import {
  EXERCISE_ATTEMPTS_STORAGE_KEY,
  MAX_EXERCISE_ATTEMPTS,
  REVIEW_LOGS_STORAGE_KEY,
  type ExerciseAttemptEntry,
  type FSRSReviewLogEntry,
} from '@/lib/fsrs'
import { cn } from '@/lib/utils'
import type { ThemeMode } from '@/theme'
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

const ReaderPage = lazy(() =>
  import('./pages/reader').then((module) => ({ default: module.ReaderPage })),
);

const TutorPage = lazy(() =>
  import('./pages/tutor').then((module) => ({ default: module.TutorPage })),
);

const AnalyticsPage = lazy(() =>
  import('./pages/analytics').then((module) => ({
    default: module.AnalyticsPage,
  })),
);

const HistoryPage = lazy(() =>
  import('./pages/history').then((module) => ({
    default: module.HistoryPage,
  })),
);
import { SettingsPage, languageLabels } from './pages/settings'
import {
  DEFAULT_UNIFIED_SETTINGS,
  loadUnifiedSettings,
  normalizeUnifiedSettings,
  saveUnifiedSettings,
  SETTINGS_STORAGE_KEY,
  type UnifiedSettings,
} from '@/lib/settings-repository'
import {
  DAILY_STORIES_STORAGE_KEY,
  getLocalDateKey,
  type GeneratedStory,
} from '@/lib/story-generator'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import { useDashboardAggregate } from '@/hooks/use-dashboard-aggregate'
import { useVocabulary } from '@/hooks/use-vocabulary'

export type PageId =
  | 'overview'
  | 'history'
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
  { id: 'history', label: 'Lookup history', icon: History },
  { id: 'vocabulary', label: 'Vocabulary', icon: NotebookTabs },
  { id: 'review', label: 'Review', icon: Layers },
  { id: 'exercises', label: 'Use words', icon: Dumbbell },
  { id: 'story', label: 'Daily Story', icon: Sparkles },
  { id: 'analytics', label: 'Analytics', icon: ChartLine },
  { id: 'settings', label: 'Settings', icon: Settings },
]

function getInitialPage(): PageId {
  if (typeof window === 'undefined') return 'overview'
  const param = new URLSearchParams(window.location.search).get('page')
  if (param === 'reader' || param === 'tutor') return param
  if (param && nav.some((item) => item.id === param)) {
    return param as PageId
  }
  return 'overview'
}

const appearanceModes: { mode: ThemeMode; label: string; icon: typeof Sun }[] = [
  { mode: 'system', label: 'System', icon: Monitor },
  { mode: 'light', label: 'Light', icon: Sun },
  { mode: 'dark', label: 'Dark', icon: Moon },
]

export function AppShell() {
  const [page, setPageState] = useState<PageId>(getInitialPage)
  const { mode: themeMode, setMode: setThemeMode } = useAppTheme()
  const currentAppearance =
    appearanceModes.find((item) => item.mode === themeMode) ?? appearanceModes[0]
  const nextAppearance =
    appearanceModes[(appearanceModes.findIndex((item) => item.mode === themeMode) + 1) % appearanceModes.length] ??
    appearanceModes[0]
  const AppearanceIcon = currentAppearance?.icon ?? Monitor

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
  const shouldLoadVocabulary = page === 'exercises' || page === 'story' || page === 'reader' || page === 'tutor'
  const [words, vocabulary, wordsLoading, wordsError] = useVocabulary({
    enabled: shouldLoadVocabulary,
  })
  const [storedSettings, setSettings, settingsLoading, settingsError] = useExtensionStorage<UnifiedSettings | null>(
    SETTINGS_STORAGE_KEY,
    DEFAULT_UNIFIED_SETTINGS,
  )
  const settings = useMemo(() => normalizeUnifiedSettings(storedSettings), [storedSettings])
  const [storedReviewLogs, , logsLoading, logsError] = useExtensionStorage<FSRSReviewLogEntry[] | null>(
    REVIEW_LOGS_STORAGE_KEY,
    [],
  )
  const reviewLogs = useMemo(
    () => (Array.isArray(storedReviewLogs) ? storedReviewLogs : []),
    [storedReviewLogs],
  )
  const [storedExerciseAttempts, setExerciseAttempts, attemptsLoading, attemptsError] = useExtensionStorage<ExerciseAttemptEntry[] | null>(
    EXERCISE_ATTEMPTS_STORAGE_KEY,
    [],
  )
  const [storedStories] = useExtensionStorage<Record<string, GeneratedStory> | null>(
    DAILY_STORIES_STORAGE_KEY,
    {},
  )
  const exerciseAttempts = useMemo(
    () => (Array.isArray(storedExerciseAttempts) ? storedExerciseAttempts : []),
    [storedExerciseAttempts],
  )
  const hasTodayStory = useMemo(() => {
    if (!storedStories || typeof storedStories !== 'object') return false
    const todayKey = getLocalDateKey()
    const targetLang = settings.learningLanguage.toLowerCase().split('-')[0]
    return Object.values(storedStories).some(
      (story) =>
        story &&
        story.dateKey === todayKey &&
        (story.targetLanguage ?? '').toLowerCase().split('-')[0] === targetLang,
    )
  }, [storedStories, settings.learningLanguage])
  const aggregatePage = page === 'overview' || page === 'analytics' ? page : null
  const {
    aggregate,
    aggregateError,
    aggregateLoading,
    reviewSummary,
    reviewSummaryError,
    reviewSummaryLoading,
  } = useDashboardAggregate({
    page: aggregatePage ?? 'overview',
    reviewLogs,
    exerciseAttempts,
    enabled: aggregatePage !== null,
  })
  const schedulerOptions = useMemo(
    () => ({
      desiredRetention: settings.fsrsDesiredRetention,
      maximumInterval: settings.fsrsMaximumInterval,
      enableFuzz: settings.fsrsEnableFuzz,
    }),
    [settings.fsrsDesiredRetention, settings.fsrsMaximumInterval, settings.fsrsEnableFuzz],
  )
  const dashboardError = aggregatePage !== null ? aggregateError ?? reviewSummaryError : undefined
  const dashboardLoading = aggregatePage !== null && !dashboardError && (
    aggregateLoading || reviewSummaryLoading || !aggregate || !reviewSummary
  )
  const loading = (shouldLoadVocabulary && wordsLoading) || settingsLoading || logsLoading || attemptsLoading || dashboardLoading
  const storageError = settingsError ?? logsError ?? attemptsError ?? dashboardError
  const dir = isRtlLanguage(settings.learningLanguage) ? 'rtl' : 'ltr'
  const { addWord, addWords, updateWord, removeWord, applyReview, undoReview, resetWords, resetAllLearningData, loadDemoWords } = vocabulary

  useEffect(() => {
    void loadUnifiedSettings()
  }, [])

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('dir', dir)
    }
  }, [dir])

  if (shouldLoadVocabulary && wordsError) {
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
          <button
            type="button"
            onClick={() => {
              if (nextAppearance) void setThemeMode(nextAppearance.mode)
            }}
            className="flex items-center rounded-full text-foreground hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={`Appearance: ${currentAppearance?.label ?? 'System'}. Switch to ${nextAppearance?.label ?? 'System'}`}
            title={`Appearance: ${currentAppearance?.label ?? 'System'}`}
          >
            <AppearanceIcon className="size-5" aria-hidden="true" />
          </button>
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
          {storageError && !loading && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm"
            >
              <p>Some saved data could not be loaded. Your stored data has not been overwritten.</p>
              <button
                type="button"
                className="mt-2 font-medium text-primary underline"
                onClick={() => window.location.reload()}
              >
                Retry
              </button>
            </div>
          )}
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
            {!loading && !dashboardError && aggregate && reviewSummary && page === 'overview' && (
              <OverviewPage
                aggregate={aggregate}
                reviewSummary={reviewSummary}
                reviewLogs={reviewLogs}
                dailyGoal={settings.dailyGoal}
                hasTodayStory={hasTodayStory}
                aiDiagnosticsEnabled={settings.analytics}
                onEnableAIMetrics={async () => {
                  const saved = await saveUnifiedSettings({ ...settings, analytics: true })
                  await setSettings(saved)
                }}
                onNavigate={setPage}
              />
            )}
            {!loading && page === 'history' && <HistoryPage />}
            {!loading && page === 'vocabulary' && (
              <VocabularyPage onUpdate={updateWord} onAdd={addWord} onImport={addWords} onRemove={removeWord} />
            )}
            {!loading && page === 'review' && (
              <ReviewPage
                onApplyReview={applyReview}
                onUndoReview={undoReview}
                schedulerOptions={schedulerOptions}
              />
            )}
            {!loading && page === 'exercises' && (
              <ExercisesPage
                words={words}
                targetLanguage={settings.learningLanguage}
                onRecordPractice={(entries) =>
                  void setExerciseAttempts((prev) =>
                    [
                      ...entries,
                      ...(Array.isArray(prev) ? prev : []),
                    ].slice(0, MAX_EXERCISE_ATTEMPTS),
                  ).catch((error) => {
                    console.warn('[Vocabuild] Could not save exercise attempts.', error)
                  })
                }
              />
            )}
            {!loading && page === 'story' && (
              <StoryPage key={`${settings.learningLanguage}:${settings.level}`} words={words} targetLanguage={settings.learningLanguage} level={settings.level} settings={settings} />
            )}
            {!loading && page === 'reader' && <ReaderPage words={words} targetLang={settings.translationLanguage} onAdd={addWord} />}
            {!loading && page === 'tutor' && <TutorPage words={words} language={settings.learningLanguage} />}
            {!loading && !dashboardError && aggregate && reviewSummary && page === 'analytics' && (
              <AnalyticsPage
                aggregate={aggregate}
                reviewSummary={reviewSummary}
                reviewLogs={reviewLogs}
                exerciseAttempts={exerciseAttempts}
                dailyGoal={settings.dailyGoal}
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
