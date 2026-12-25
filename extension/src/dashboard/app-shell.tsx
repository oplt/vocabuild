'use client'

import { useEffect, useState } from 'react'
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
import { cn } from '@/lib/utils'
import { initialWords, type Word } from '@/lib/vocab-data'
import { isRtlLanguage } from '@/theme'
import { OverviewPage } from './pages/overview'
import { VocabularyPage } from './pages/vocabulary'
import { ReviewPage } from './pages/review'
import { ExercisesPage } from './pages/exercises'
import { ReaderPage } from './pages/reader'
import { StoryPage } from './pages/story'
import { TutorPage } from './pages/tutor'
import { AnalyticsPage } from './pages/analytics'
import { SettingsPage, defaultPreferences, languageLabels, type Preferences } from './pages/settings'
import { useExtensionStorage } from '@/hooks/use-extension-storage'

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
  const [page, setPage] = useState<PageId>(getInitialPage)
  const [words, setWords, wordsLoading] = useExtensionStorage<Word[]>('words', initialWords)
  const [prefs, setPrefs, prefsLoading] = useExtensionStorage<Preferences>('preferences', defaultPreferences)
  const loading = wordsLoading || prefsLoading
  const dir = isRtlLanguage(prefs.target) ? 'rtl' : 'ltr'

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('dir', dir)
    }
  }, [dir])

  const updateWord = (word: Word) => setWords((prev) => prev.map((w) => (w.id === word.id ? word : w)))
  const addWord = (word: Word) => setWords((prev) => [word, ...prev])
  const removeWord = (id: string) => setWords((prev) => prev.filter((w) => w.id !== id))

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
            <span className="flex h-3 w-4 flex-col overflow-hidden rounded-[2px]" aria-hidden="true">
              <span className="flex-1 bg-[#AE1C28]" />
              <span className="flex-1 bg-[#FFFFFF]" />
              <span className="flex-1 bg-[#21468B]" />
            </span>
            {languageLabels[prefs.target] ?? prefs.target} · {prefs.level}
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
          {loading && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading your vocabulary…
            </p>
          )}
          {!loading && page === 'overview' && <OverviewPage words={words} onNavigate={setPage} />}
          {!loading && page === 'vocabulary' && (
            <VocabularyPage words={words} onUpdate={updateWord} onAdd={addWord} onRemove={removeWord} />
          )}
          {!loading && page === 'review' && <ReviewPage words={words} onUpdate={updateWord} />}
          {!loading && page === 'exercises' && (
            <ExercisesPage words={words} targetLanguage={prefs.target} />
          )}
          {!loading && page === 'story' && (
            <StoryPage words={words} targetLanguage={prefs.target} level={prefs.level} />
          )}
          {!loading && page === 'reader' && <ReaderPage words={words} onAdd={addWord} />}
          {!loading && page === 'tutor' && <TutorPage words={words} />}
          {!loading && page === 'analytics' && <AnalyticsPage words={words} />}
          {!loading && page === 'settings' && (
            <SettingsPage
              prefs={prefs}
              onSave={setPrefs}
              onResetVocabulary={() => setWords(initialWords)}
            />
          )}
        </main>
      </div>
    </div>
  )
}
