'use client'

import { useEffect, useState } from 'react'
import { useAppTheme } from '@/components/AppThemeProvider'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useExtensionStorage } from '@/hooks/use-extension-storage'
import { extensionStorage } from '@/lib/extension-storage'
import type { ThemeMode } from '@/theme'
import { PageHeader, Panel } from '../primitives'

const fieldClass =
  'h-9 w-full rounded-md border bg-input/20 px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring'

function Toggle({ id, label, description, checked, onChange }: { id: string; label: string; description: string; checked: boolean; onChange: (v: boolean) => void }) {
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
        className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors', checked ? 'bg-primary' : 'bg-secondary')}
      >
        <span className={cn('absolute top-0.5 left-0.5 size-4 rounded-full bg-foreground transition-transform', checked && 'translate-x-4')} />
      </button>
    </div>
  )
}

export const defaultPreferences = {
  target: 'nl',
  native: 'en',
  level: 'B2',
  goal: 30,
  provider: 'openai',
  model: 'gpt-5-mini',
  localOnly: true,
  sendContext: false,
  autoCapture: true,
  analytics: false,
}

export type Preferences = typeof defaultPreferences

export const languageLabels: Record<string, string> = {
  nl: 'Dutch',
  de: 'German',
  es: 'Spanish',
  fr: 'French',
  ar: 'Arabic',
}

export function SettingsPage({
  prefs: storedPrefs,
  onSave,
  onResetVocabulary,
}: {
  prefs: Preferences
  onSave: (prefs: Preferences) => Promise<unknown>
  onResetVocabulary: () => Promise<unknown>
}) {
  const { mode: themeMode, setMode: setThemeMode } = useAppTheme()
  const [prefs, setPrefs] = useState<Preferences>(storedPrefs)
  const [storedApiKey, setStoredApiKey, apiKeyLoading] = useExtensionStorage('apiKey', '')
  const [apiKey, setApiKey] = useState<string | null>(null)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  useEffect(() => {
    setPrefs(storedPrefs)
  }, [storedPrefs])
  const set = <K extends keyof Preferences>(key: K, value: Preferences[K]) => {
    setPrefs((p) => ({ ...p, [key]: value }))
    setStatus('idle')
  }

  const save = async () => {
    setStatus('saving')
    try {
      await onSave({ ...prefs, goal: Math.min(200, Math.max(5, Math.round(prefs.goal) || 30)) })
      if (apiKey !== null) await setStoredApiKey(apiKey.trim())
      setStatus('saved')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div>
      <PageHeader title="Settings" description="Preferences, AI providers and privacy controls for this browser profile." />

      <div className="flex max-w-3xl flex-col gap-4">
        <Panel title="Learning preferences">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              Target language
              <select className={fieldClass} value={prefs.target} onChange={(e) => set('target', e.target.value)}>
                <option value="nl">Dutch</option>
                <option value="de">German</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="ar">Arabic (RTL)</option>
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
              Native language
              <select className={fieldClass} value={prefs.native} onChange={(e) => set('native', e.target.value)}>
                <option value="en">English</option>
                <option value="tr">Turkish</option>
                <option value="de">German</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Level
              <select className={fieldClass} value={prefs.level} onChange={(e) => set('level', e.target.value)}>
                {['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Daily review goal
              <input type="number" min={5} max={200} className={fieldClass} value={prefs.goal} onChange={(e) => set('goal', Number(e.target.value))} />
            </label>
          </div>
        </Panel>

        <Panel title="AI provider">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm">
              Provider
              <select className={fieldClass} value={prefs.provider} onChange={(e) => set('provider', e.target.value)}>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="google">Google</option>
                <option value="local">Local model (Ollama)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Model
              <input className={fieldClass} value={prefs.model} onChange={(e) => set('model', e.target.value)} />
            </label>
            {prefs.provider !== 'local' && (
              <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
                API key
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={apiKeyLoading ? 'Loading…' : 'sk-…'}
                  className={fieldClass}
                  value={apiKey ?? storedApiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value)
                    setStatus('idle')
                  }}
                />
                <span className="text-xs text-muted-foreground">Stored in chrome.storage.local on this device. Never synced or sent to Vocabuild.</span>
              </label>
            )}
          </div>
        </Panel>

        <Panel title="Privacy">
          <div className="divide-y">
            <Toggle id="local" label="Keep data on this device" description="Vocabulary and reading history stay in local extension storage." checked={prefs.localOnly} onChange={(v) => set('localOnly', v)} />
            <Toggle id="context" label="Send page context to AI" description="Include the surrounding sentence when asking for definitions." checked={prefs.sendContext} onChange={(v) => set('sendContext', v)} />
            <Toggle id="capture" label="Auto-capture highlighted words" description="Save words when you double-click them on any site." checked={prefs.autoCapture} onChange={(v) => set('autoCapture', v)} />
            <Toggle id="analytics" label="Share anonymous usage stats" description="Helps improve scheduling. No words or text are included." checked={prefs.analytics} onChange={(v) => set('analytics', v)} />
          </div>
        </Panel>

        <Panel title="Stored data">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm leading-relaxed text-muted-foreground">
              {extensionStorage.isExtension()
                ? 'Saved in chrome.storage.local for this browser profile.'
                : 'Running outside the extension — data is saved in this browser’s localStorage instead.'}
            </p>
            <Button
              variant="outline"
              onClick={() => {
                if (window.confirm('Replace your saved vocabulary with the sample set?')) onResetVocabulary()
              }}
            >
              Reset vocabulary
            </Button>
          </div>
        </Panel>

        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={status === 'saving'}>
            {status === 'saving' ? 'Saving…' : 'Save settings'}
          </Button>
          <p role="status" className={cn('text-sm', status === 'error' ? 'text-destructive' : 'text-mastered')}>
            {status === 'saved' && 'Settings saved'}
            {status === 'error' && 'Could not save settings'}
          </p>
        </div>
      </div>
    </div>
  )
}
