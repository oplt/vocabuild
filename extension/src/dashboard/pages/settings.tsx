import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useAppTheme } from '@/components/AppThemeProvider'
import { Button } from '@/components/ui/button'
import { BackupControls } from '@/components/BackupControls'
import { extensionStorage } from '@/lib/extension-storage'
import type { AIMetricsSnapshot, AITask } from '@/lib/ai-metrics'
import { TARGET_LANG_OPTIONS, isTargetLang } from '@/lib/settings'
import {
  normalizeExcludedDomains,
  type AIProviderId,
  type UnifiedSettings,
} from '@/lib/settings-repository'
import { cn } from '@/lib/utils'
import type { TestConnectionResponse } from '@/lib/types'
import { PageHeader, Panel } from '../primitives'

const fieldClass =
  'h-9 w-full rounded-md border bg-input/20 px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring'

const taskLabels: Array<[AITask, string]> = [
  ['lookup', 'Lookup'], ['lookup_examples', 'More examples'], ['story', 'Story'],
  ['story_revision', 'Story revision'], ['story_exercises', 'Story questions'],
  ['feedback', 'Writing feedback'], ['connection', 'Connection test'],
  ['roleplay', 'Roleplay'],
]

function percent(part: number, total: number): string {
  return total > 0 ? `${Math.round((part / total) * 100)}%` : '—'
}

const settingsTabs = [
  { id: 'learning', label: 'Learning' },
  { id: 'ai', label: 'AI providers & credentials' },
  { id: 'scheduler', label: 'Pronunciation & FSRS scheduler' },
  { id: 'privacy', label: 'Website exclusions & privacy' },
  { id: 'data', label: 'Stored data' },
] as const

type SettingsTabId = (typeof settingsTabs)[number]['id']

function Toggle({
  id,
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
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
        disabled={disabled}
        aria-disabled={disabled}
        onClick={() => !disabled && onChange(!checked)}
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50',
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
  const { mode: themeMode } = useAppTheme()
  const [draft, setDraft] = useState<UnifiedSettings>(storedSettings)
  const [excludedText, setExcludedText] = useState(() => storedSettings.excludedDomains.join(', '))
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle')
  const [connectionMessage, setConnectionMessage] = useState('')
  const [diagnostics, setDiagnostics] = useState<AIMetricsSnapshot | null>(null)
  const [diagnosticsStatus, setDiagnosticsStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [resetOpen, setResetOpen] = useState(false)
  const [resetState, setResetState] = useState<'idle' | 'running' | 'done' | 'error'>('idle')
  const [activeTab, setActiveTab] = useState<SettingsTabId>('learning')
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  useEffect(() => {
    setDraft(storedSettings)
    setExcludedText(storedSettings.excludedDomains.join(', '))
  }, [storedSettings])

  const set = <K extends keyof UnifiedSettings>(key: K, value: UnifiedSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }))
    setStatus('idle')
    setConnectionStatus('idle')
    setConnectionMessage('')
  }

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % settingsTabs.length
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + settingsTabs.length) % settingsTabs.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = settingsTabs.length - 1
    if (nextIndex === undefined) return

    const nextTab = settingsTabs[nextIndex]
    if (!nextTab) return
    event.preventDefault()
    setActiveTab(nextTab.id)
    tabRefs.current[nextIndex]?.focus()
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

  const save = async (): Promise<boolean> => {
    setStatus('saving')
    try {
      const excludedDomains = normalizeExcludedDomains(excludedText.split(/[\n,]+/))
      await onSave({
        ...draft,
        theme: themeMode,
        excludedDomains,
      })
      setStatus('saved')
      return true
    } catch {
      setStatus('error')
      return false
    }
  }

  const testConnection = async () => {
    setConnectionStatus('testing')
    setConnectionMessage('')
    if (!(await save())) {
      setConnectionStatus('error')
      setConnectionMessage('Could not save provider settings. Connection was not tested.')
      return
    }
    try {
      const response = await chrome.runtime.sendMessage({ type: 'TEST_CONNECTION' }) as TestConnectionResponse | undefined
      if (!response) throw new Error('No connection test response')
      setConnectionStatus(response.ok ? 'success' : 'error')
      setConnectionMessage(response.ok
        ? response.message ?? 'Selected model answered a test prompt.'
        : response.error.message)
    } catch {
      setConnectionStatus('error')
      setConnectionMessage('Could not test the provider connection. Please try again.')
    }
  }

  const loadDiagnostics = async () => {
    setDiagnosticsStatus('loading')
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_AI_METRICS' }) as
        | { ok: true; metrics: AIMetricsSnapshot }
        | { ok: false; error: string }
      if (!response?.ok) throw new Error('Diagnostics unavailable')
      setDiagnostics(response.metrics)
      setDiagnosticsStatus('idle')
    } catch {
      setDiagnosticsStatus('error')
    }
  }

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Unified configuration for languages, AI providers, appearance, pronunciation, FSRS, and website exclusions."
      />

      <div className="flex max-w-5xl flex-col gap-4">
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex flex-wrap gap-1 rounded-lg border bg-card p-1"
        >
          {settingsTabs.map((tab, index) => (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[index] = node
              }}
              type="button"
              role="tab"
              id={`settings-tab-${tab.id}`}
              aria-controls={`settings-panel-${tab.id}`}
              aria-selected={activeTab === tab.id}
              tabIndex={activeTab === tab.id ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={cn(
                'whitespace-nowrap rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                activeTab === tab.id
                  ? 'bg-sidebar-accent font-medium text-primary'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <Panel
          role="tabpanel"
          id="settings-panel-learning"
          aria-labelledby="settings-tab-learning"
          hidden={activeTab !== 'learning'}
        >
          <div className="grid gap-4 sm:grid-cols-5">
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

        <Panel
          role="tabpanel"
          id="settings-panel-ai"
          aria-labelledby="settings-tab-ai"
          hidden={activeTab !== 'ai'}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="flex flex-col gap-1.5 text-sm">
              Provider
              <select
                className={fieldClass}
                value={draft.aiProvider}
                onChange={(e) => {
                  const aiProvider = e.target.value as AIProviderId
                  setDraft((prev) => ({ ...prev, aiProvider, aiModel: aiProvider === prev.aiProvider ? prev.aiModel : '', providerBaseUrl: '' }))
                  setStatus('idle')
                  setConnectionStatus('idle')
                  setConnectionMessage('')
                }}
              >
                <option value="groq">Groq (OpenAI-compatible)</option>
                <option value="openai">OpenAI-compatible hosted</option>
                <option value="anthropic" disabled>Anthropic (not implemented)</option>
                <option value="google" disabled>Google (not implemented)</option>
                <option value="local">Local OpenAI-compatible endpoint</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Model identifier
              <input
                className={fieldClass}
                value={draft.aiModel}
                onChange={(e) => set('aiModel', e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Base URL (Leave blank for provider default)
              <input
                className={fieldClass}
                placeholder={draft.aiProvider === 'local' ? 'http://127.0.0.1:11434/v1' : draft.aiProvider === 'openai' ? 'https://api.openai.com/v1' : 'https://api.groq.com/openai/v1'}
                value={draft.providerBaseUrl}
                onChange={(e) => set('providerBaseUrl', e.target.value)}
              />
            </label>
            <div className="grid gap-4 sm:col-span-3 sm:grid-cols-2">
              {draft.aiProvider === 'groq' && (
              <label className="flex flex-col gap-1.5 text-sm">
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
              )}
              <label className={`flex flex-col gap-1.5 text-sm${draft.aiProvider === 'groq' ? '' : ' sm:col-span-2'}`}>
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
            </div>
            {(draft.aiProvider === 'openai' || draft.aiProvider === 'local') && (
              <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
                {draft.aiProvider === 'local' ? 'Local endpoint API key (optional)' : 'Provider API key'}
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="sk-…"
                  className={fieldClass}
                  value={draft.aiProvider === 'local' ? draft.localApiKey : draft.providerApiKey}
                  onChange={(e) => set(draft.aiProvider === 'local' ? 'localApiKey' : 'providerApiKey', e.target.value)}
                />
              </label>
            )}
          </div>
          {!['groq', 'openai', 'local'].includes(draft.aiProvider) ? (
            <p role="alert" className="mt-2 text-xs text-destructive">
              The selected provider is not implemented. Choose a supported provider before using Lookup, Story, or Writing Feedback.
            </p>
          ) : null}
          <Toggle
            id="fast-mode"
            label="Fast lookup (2 examples)"
            description="Opt in to a smaller initial response. “More examples” generates the remaining three only when requested."
            checked={draft.fastMode}
            onChange={(v) => set('fastMode', v)}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Credentials stay in local browser storage. Lookup, Story, and Writing Feedback use the selected endpoint and model exactly as configured. Local endpoints never fall back to a hosted provider.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              disabled={status === 'saving' || connectionStatus === 'testing' || !['groq', 'openai', 'local'].includes(draft.aiProvider)}
              onClick={() => void testConnection()}
            >
              {connectionStatus === 'testing' ? 'Testing connection…' : 'Save and test connection'}
            </Button>
            {connectionStatus !== 'idle' && connectionStatus !== 'testing' && (
              <p
                role={connectionStatus === 'error' ? 'alert' : 'status'}
                className={cn('text-sm', connectionStatus === 'error' ? 'text-destructive' : 'text-mastered')}
              >
                {connectionMessage}
              </p>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            This saves your settings and sends a short test prompt to the selected model. It does not verify vocabulary quality.
          </p>
          <div className="mt-6 border-t pt-4">
            <h2 className="text-sm font-semibold">Local AI diagnostics</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Aggregate counts since extension worker start; latency percentiles use the latest 200 samples. No prompts, page text, or credentials are shown.
            </p>
            <div className="mt-3">
              <Toggle
                id="analytics"
                label="Enable local AI diagnostics"
                description="Allow aggregate local AI diagnostics to be read by the extension. No page text, words, or API keys; no remote telemetry."
                checked={draft.analytics}
                onChange={(v) => set('analytics', v)}
              />
            </div>
            {storedSettings.analytics ? (
              <>
                <Button className="mt-3" variant="outline" disabled={diagnosticsStatus === 'loading'} onClick={() => void loadDiagnostics()}>
                  {diagnosticsStatus === 'loading' ? 'Loading…' : diagnostics ? 'Refresh diagnostics' : 'Load diagnostics'}
                </Button>
                {diagnosticsStatus === 'error' && <p role="alert" className="mt-2 text-sm text-destructive">Could not load diagnostics.</p>}
                {diagnostics && (
                  <div className="mt-4 space-y-3 text-sm">
                    <p>Provider calls: {diagnostics.providerRequestCount} · Reported input: {diagnostics.promptTokens} tokens · Reported output: {diagnostics.completionTokens} tokens · Cached input: {diagnostics.cachedTokens} ({percent(diagnostics.cachedTokens, diagnostics.promptTokens)})</p>
                    <p>Lookup cache access hits: {percent(diagnostics.cacheHits, diagnostics.cacheHits + diagnostics.cacheMisses)} · Retries: {diagnostics.retries} · Schema failures: {diagnostics.schemaFailures} · Median / p95 latency: {Math.round(diagnostics.totalLatency.medianMs)} / {Math.round(diagnostics.totalLatency.p95Ms)} ms</p>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <caption className="mb-2 text-left font-medium">Provider usage by task</caption>
                        <thead><tr className="border-b"><th scope="col" className="py-2 pr-3">Task</th><th scope="col" className="pr-3">Calls</th><th scope="col" className="pr-3">Token reports</th><th scope="col" className="pr-3">Input</th><th scope="col" className="pr-3">Output</th><th scope="col" className="pr-3">Cached</th><th scope="col" className="pr-3">Succeeded / failed</th><th scope="col">Median / p95</th></tr></thead>
                        <tbody>{taskLabels.map(([task, label]) => {
                          const usage = diagnostics.tasks[task]
                          return <tr key={task} className="border-b last:border-0"><th scope="row" className="py-2 pr-3 font-medium">{label}</th><td className="pr-3">{usage.providerRequests}</td><td className="pr-3">{usage.usageReports}</td><td className="pr-3">{usage.promptTokens}</td><td className="pr-3">{usage.completionTokens}</td><td className="pr-3">{usage.cachedTokens}</td><td className="pr-3">{usage.completed} / {usage.failed}</td><td>{Math.round(usage.latency.medianMs)} / {Math.round(usage.latency.p95Ms)} ms</td></tr>
                        })}</tbody>
                      </table>
                    </div>
                    <p>AI stories generated: {diagnostics.story.generated} · Target words covered: {diagnostics.story.coveredWords}/{diagnostics.story.targetWords} · Story questions validated / failed: {diagnostics.story.exerciseValidations}/{diagnostics.story.exerciseValidationFailures} · Question submissions: {diagnostics.story.exerciseSubmissions} · Regenerations: {diagnostics.story.regenerations}</p>
                  </div>
                )}
              </>
            ) : <p className="mt-2 text-xs text-muted-foreground">Enable diagnostics above and save settings to view counters.</p>}
          </div>
        </Panel>

        <Panel
          role="tabpanel"
          id="settings-panel-scheduler"
          aria-labelledby="settings-tab-scheduler"
          hidden={activeTab !== 'scheduler'}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-12">
              <label className="flex flex-col gap-3 text-sm">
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
              <label className="flex flex-col gap-3 text-sm">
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
            </div>
            <div className="flex flex-col gap-4">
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
              <div className="divide-y">
                <Toggle
                  id="autoplay"
                  label="Auto-play pronunciation"
                  description="Speak the word automatically when a lookup card opens."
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
            </div>
          </div>
        </Panel>

        <Panel
          role="tabpanel"
          id="settings-panel-privacy"
          aria-labelledby="settings-tab-privacy"
          hidden={activeTab !== 'privacy'}
        >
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
            <div className="flex items-start justify-between gap-4 py-3">
              <div>
                <p className="text-sm font-medium">Data stays on this device</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {extensionStorage.isExtension()
                    ? 'Vocabulary, settings, and reading history are always stored in local extension storage. AI lookup requests still go to your selected provider.'
                    : 'Vocabulary, settings, and reading history are always stored in this browser’s local storage. AI lookup requests still go to your selected provider.'}
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground">
                Always on
              </span>
            </div>
            <Toggle
              id="context"
              label="Send page context to AI"
              description="Include the surrounding sentence when asking for definitions."
              checked={draft.sendContext}
              onChange={(v) => set('sendContext', v)}
            />
            <Toggle
              id="capture"
              label="Auto-capture highlighted words (unavailable)"
              description="Automatic saving is not implemented. Use “Save word” on the lookup card instead."
              checked={draft.autoCapture}
              onChange={(v) => set('autoCapture', v)}
              disabled
            />
          </div>
        </Panel>

        <Panel
          role="tabpanel"
          id="settings-panel-data"
          aria-labelledby="settings-tab-data"
          hidden={activeTab !== 'data'}
        >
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
          <BackupControls />
          <div className="mt-3 border-t pt-3 text-sm leading-relaxed text-muted-foreground">
            <p className="font-medium text-foreground">Clear vocabulary</p>
            <p>Removes the saved words only. Review history and progress stay.</p>
            <p className="mt-2 font-medium text-foreground">Reset all learning data</p>
            <p>Also removes review history, daily statistics, recent review logs, exercise attempts, Saved Reads, and practice pilot counts.</p>
          </div>
        </Panel>

        <div className="flex items-center gap-3">
          <Button onClick={() => void save()} disabled={status === 'saving' || connectionStatus === 'testing'}>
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
