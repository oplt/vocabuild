import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { AIMetricsSnapshot } from '@/lib/ai-metrics'
import { Panel } from './primitives'

export function AIUsageSummary({
  enabled,
  onEnable,
}: {
  enabled: boolean
  onEnable: () => Promise<void>
}) {
  const [metrics, setMetrics] = useState<AIMetricsSnapshot | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'error' | 'enabling'>('idle')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let active = true
    setStatus('loading')
    void (async () => {
      try {
        const response = await chrome.runtime.sendMessage({ type: 'GET_AI_METRICS' }) as
          | { ok: true; metrics: AIMetricsSnapshot }
          | { ok: false; error: string }
        if (!active) return
        if (!response?.ok) throw new Error('AI metrics unavailable')
        setMetrics(response.metrics)
        setStatus('idle')
      } catch {
        if (active) setStatus('error')
      }
    })()
    return () => { active = false }
  }, [enabled, reload])

  const enable = async () => {
    setStatus('enabling')
    try {
      await onEnable()
      setStatus('idle')
    } catch {
      setStatus('error')
    }
  }

  return (
    <Panel title="AI token usage">
      {!enabled ? (
        <>
          <p className="text-sm text-muted-foreground">
            View aggregate token counts locally. No prompts, page text, or API keys are included.
          </p>
          <Button className="mt-3" variant="outline" disabled={status === 'enabling'} onClick={() => void enable()}>
            {status === 'enabling' ? 'Enabling…' : 'Enable local AI metrics'}
          </Button>
        </>
      ) : (
        <>
          {metrics && (
            <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <p>Provider calls<br /><strong>{metrics.providerRequestCount.toLocaleString()}</strong></p>
              <p>Reported input<br /><strong>{metrics.promptTokens.toLocaleString()}</strong></p>
              <p>Reported output<br /><strong>{metrics.completionTokens.toLocaleString()}</strong></p>
              <p>Cached input<br /><strong>{metrics.cachedTokens.toLocaleString()}</strong></p>
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Since extension worker start. Token counts depend on provider usage reports.
          </p>
          <Button className="mt-3" size="sm" variant="outline" disabled={status === 'loading'} onClick={() => setReload((value) => value + 1)}>
            {status === 'loading' ? 'Loading…' : 'Refresh metrics'}
          </Button>
        </>
      )}
      {status === 'error' && <p role="alert" className="mt-2 text-sm text-destructive">Could not load AI metrics. Try again.</p>}
    </Panel>
  )
}
