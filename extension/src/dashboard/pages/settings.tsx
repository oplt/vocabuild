import { useEffect, useState } from 'react'
import { useAppTheme } from '@/components/AppThemeProvider'
import { Button } from '@/components/ui/button'
import { extensionStorage } from '@/lib/extension-storage'
import { TARGET_LANG_OPTIONS, isTargetLang } from '@/lib/settings'
import {
  normalizeExcludedDomains,
  type AIProviderId,
  type UnifiedSettings,
} from '@/lib/settings-repository'
import { cn } from '@/lib/utils'
import type { ThemeMode } from '@/theme'
import { PageHeader, Panel } from '../primitives'

const fieldClass =
  'h-9 w-full rounded-md border bg-input/20 px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring'

function Toggle({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div>
        <p id={`${id}-label`} className="text-sm font-medium">{label}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full transition-colors',
          checked ? 'bg-primary' : 'bg-secondary',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 left-0.5 size-4 rounded-full bg-foreground transition-transform',
            checked && 'translate-x-4',
          )}
        />
      </button>
    </div>
  )
}

export const languageLabels: Record<string, string> = {
  nl: 'Dutch',
  de: 'German',
  es: 'Spanish',
  fr: 'French',
  ar: 'Arabic',
}

export function SettingsPage({
  settings: storedSettings,
  onSave,
  onResetVocabulary,
  onResetAllLearningData,
  onLoadDemoVocabulary,
}: {
  settings: UnifiedSettings
  onSave: (next: UnifiedSettings) => Promise<unknown>
  onResetVocabulary: () => Promise<unknown>
  onResetAllLearningData: () => Promise<unknown>
  onLoadDemoVocabulary: () => Promise<unknown>
}) {
  const { mode: themeMode, setMode: setThemeMode } = useAppTheme()
  const [draft, setDraft] = useState<UnifiedSettings>(storedSettings)
  const [excludedText, setExcludedText] = useState(() => storedSettings.excludedDomains.join(', '))
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [resetOpen, setResetOpen] = useState(false)
  const [resetState, setResetState] = useState<'idle' | 'running' | 'done' | 'error'>('idle')

  useEffect(() => {
    setDraft(storedSettings)
    setExcludedText(storedSettings.excludedDomains.join(', '))
  }, [storedSettings])

  const set = <K extends keyof UnifiedSettings>(key: K, value: UnifiedSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }))
    setStatus('idle')
  }

  useEffect(() => {
    if (!resetOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && resetState !== 'running') setResetOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [resetOpen, resetState])

  const resetLearningData = async () => {
    setResetState('running')
    try {
      await onResetAllLearningData()
      setResetState('done')
    } catch {
      setResetState('error')
    }
  }

  const save = async () => {
    setStatus('saving')
    try {
      const excludedDomains = normalizeExcludedDomains(excludedText.split(/[\n,]+/))
      await onSave({
        ...draft,
        theme: themeMode,
        excludedDomains,
      })
      setStatus('saved')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Unified configuration for languages, AI providers, appearance, pronunciation, FSRS, and website exclusions."
      />

      <div className="flex max-w-3xl flex-col gap-4">
        <Panel title="Learning & appearance">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              Learning language
              <select
                className={fieldClass}
                value={draft.learningLanguage}
                onChange={(e) => set('learningLanguage', e.target.value)}
              >
                <option value="nl">Dutch</option>
                <option value="de">German</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="ar">Arabic (RTL)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Translation language
              <select
                className={fieldClass}
                value={draft.translationLanguage}
                onChange={(e) =>
                  isTargetLang(e.target.value) && set('translationLanguage', e.target.value)
                }
              >
                {TARGET_LANG_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Level (CEFR)
              <select
                className={fieldClass}
                value={draft.level}
                onChange={(e) => set('level', e.target.value)}
              >
                {['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Appearance
              <select
                className={fieldClass}
                value={themeMode}
                onChange={(e) => void setThemeMode(e.target.value as ThemeMode)}
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Daily review goal
              <input
                type="number"
                min={5}
                max={200}
                className={fieldClass}
                value={draft.dailyGoal}
                onChange={(e) => set('dailyGoal', Number(e.target.value))}
              />
            </label>
          </div>
        </Panel>

        <Panel title="AI providers & credentials">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              Provider
              <select
                className={fieldClass}
                value={draft.aiProvider}
                onChange={(e) => set('aiProvider', e.target.value as AIProviderId)}
              >
                <option value="groq">Groq</option>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="google">Google</option>
                <option value="local">Local model (Ollama)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Model
              <input
                className={fieldClass}
                value={draft.aiModel}
                onChange={(e) => set('aiModel', e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
              Groq API key (used by Lookup, Daily Story & Writing Feedback)
              <input
                type="password"
                autoComplete="off"
                placeholder="gsk_…"
                className={fieldClass}
                value={draft.groqApiKey}
                onChange={(e) => set('groqApiKey', e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
              Google Translate API key (optional)
              <input
                type="password"
                autoComplete="off"
                placeholder="AIza…"
                className={fieldClass}
                value={draft.googleApiKey}
                onChange={(e) => set('googleApiKey', e.target.value)}
              />
            </label>
            {draft.aiProvider !== 'groq' && draft.aiProvider !== 'local' && (
              <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
                {draft.aiProvider} API key
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="sk-…"
                  className={fieldClass}
                  value={draft.providerApiKey}
                  onChange={(e) => set('providerApiKey', e.target.value)}
                />
              </label>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Credentials are stored locally in this browser profile only and shared across Popup, Lookup, Story, and Writing Feedback.
          </p>
        </Panel>

        <Panel title="Pronunciation & FSRS scheduler">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              Speech rate ({draft.pronunciationRate.toFixed(1)}x)
              <input
                type="range"
                min={0.5}
                max={1.5}
                step={0.1}
                value={draft.pronunciationRate}
                onChange={(e) => set('pronunciationRate', Number(e.target.value))}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              FSRS target retention ({Math.round(draft.fsrsDesiredRetention * 100)}%)
              <input
                type="range"
                min={0.75}
                max={0.97}
                step={0.01}
                value={draft.fsrsDesiredRetention}
                onChange={(e) => set('fsrsDesiredRetention', Number(e.target.value))}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Maximum interval (days)
              <input
                type="number"
                min={30}
                max={36500}
                className={fieldClass}
                value={draft.fsrsMaximumInterval}
                onChange={(e) => set('fsrsMaximumInterval', Number(e.target.value))}
              />
            </label>
          </div>
          <div className="mt-2 divide-y">
            <Toggle
              id="autoplay"
              label="Auto-play pronunciation"
              description="Speak the word automatically when a flashcard or lookup opens."
              checked={draft.pronunciationAutoPlay}
              onChange={(v) => set('pronunciationAutoPlay', v)}
            />
            <Toggle
              id="fuzz"
              label="FSRS interval fuzzing"
              description="Slightly spread review intervals to avoid large card clusters on the same day."
              checked={draft.fsrsEnableFuzz}
              onChange={(v) => set('fsrsEnableFuzz', v)}
            />
          </div>
        </Panel>

        <Panel title="Website exclusions & privacy">
          <label className="mb-3 flex flex-col gap-1.5 text-sm">
            Excluded domains (comma or newline separated)
            <textarea
              rows={2}
              placeholder="docs.google.com, mail.google.com"
              className="w-full rounded-md border bg-input/20 p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              value={excludedText}
              onChange={(e) => {
                setExcludedText(e.target.value)
                setStatus('idle')
              }}
            />
          </label>
          <div className="divide-y">
            <Toggle
              id="enabled"
              label="Enable lookup on websites"
              description="Master toggle for the in-page selection popup."
              checked={draft.enabled}
              onChange={(v) => set('enabled', v)}
            />
            <Toggle
              id="local"
              label="Keep data on this device"
              description="Vocabulary and reading history stay in local extension storage."
              checked={draft.localOnly}
              onChange={(v) => set('localOnly', v)}
            />
            <Toggle
              id="context"
              label="Send page context to AI"
              description="Include the surrounding sentence when asking for definitions."
              checked={draft.sendContext}
              onChange={(v) => set('sendContext', v)}
            />
            <Toggle
              id="capture"
              label="Auto-capture highlighted words"
              description="Save words when you double-click them on any site."
              checked={draft.autoCapture}
              onChange={(v) => set('autoCapture', v)}
            />
            <Toggle
              id="analytics"
              label="Share anonymous usage stats"
              description="Helps improve scheduling. No words or text are included."
              checked={draft.analytics}
              onChange={(v) => set('analytics', v)}
            />
          </div>
        </Panel>

        <Panel title="Stored data">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm leading-relaxed text-muted-foreground">
              {extensionStorage.isExtension()
                ? 'Saved in chrome.storage.local for this browser profile.'
                : 'Running outside the extension — data is saved in this browser’s localStorage instead.'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm('Load the optional sample vocabulary into your deck?')) {
                    void onLoadDemoVocabulary()
                  }
                }}
              >
                Load demo data
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm('Clear all saved vocabulary? This cannot be undone.')) {
                    void onResetVocabulary()
                  }
                }}
              >
                Clear vocabulary
              </Button>
              <Button
                variant="outline"
                aria-haspopup="dialog"
                onClick={() => {
                  setResetState('idle')
                  setResetOpen(true)
                }}
              >
                Reset all learning data…
              </Button>
            </div>
          </div>
          <div className="mt-3 border-t pt-3 text-sm leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">Clear vocabulary</p>
            <p>Removes the saved words only. Review history and progress stay.</p>
            <p className="mt-2 font-medium text-foreground">Reset all learning data</p>
            <p>Also removes review history, daily statistics, recent review logs and exercise attempts.</p>
          </div>
        </Panel>

        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={status === 'saving'}>
            {status === 'saving' ? 'Saving…' : 'Save settings'}
          </Button>
          <p
            role="status"
            className={cn('text-sm', status === 'error' ? 'text-destructive' : 'text-mastered')}
          >
            {status === 'saved' && 'Settings saved'}
            {status === 'error' && 'Could not save settings'}
          </p>
        </div>
      </div>

      {resetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
          onClick={() => resetState !== 'running' && setResetOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-learning-title"
            aria-describedby="reset-learning-body"
            className="w-full max-w-md rounded-lg border bg-card p-5 shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="reset-learning-title" className="text-base font-medium">
              Reset all learning data?
            </h2>
            <p id="reset-learning-body" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              This removes the vocabulary, every review event, the daily statistics, the recent
              review logs and the exercise attempts. It cannot be undone.
            </p>
            <p role="status" className={cn('mt-3 text-sm', resetState === 'error' ? 'text-destructive' : 'text-mastered')}>
              {resetState === 'done' && 'All learning data was reset.'}
              {resetState === 'error' && 'Could not reset the learning data.'}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={resetState === 'running'}
                onClick={() => setResetOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={resetState === 'running'}
                onClick={() => void resetLearningData()}
              >
                {resetState === 'running' ? 'Resetting…' : 'Reset everything'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
