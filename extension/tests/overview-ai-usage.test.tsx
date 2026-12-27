import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AIUsageSummary } from '../src/dashboard/ai-usage-summary'
import { aiMetrics } from '../src/lib/ai-metrics'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  aiMetrics.reset()
})

describe('overview AI usage', () => {
  it('requires an explicit local metrics opt-in', async () => {
    const sendMessage = vi.fn()
    const onEnable = vi.fn(async () => undefined)
    vi.stubGlobal('chrome', { runtime: { sendMessage } })
    render(<AIUsageSummary enabled={false} onEnable={onEnable} />)

    expect(screen.getByText('AI token usage')).toBeInTheDocument()
    expect(sendMessage).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Enable local AI metrics' }))
    expect(onEnable).toHaveBeenCalledOnce()
  })

  it('shows provider reported counts and refreshes on demand', async () => {
    aiMetrics.recordProviderRequest('lookup')
    aiMetrics.recordRequest({ task: 'lookup', success: true, usageReported: true,
      usage: { promptTokens: 120, completionTokens: 35, cachedTokens: 40 } })
    const sendMessage = vi.fn(async () => ({ ok: true, metrics: aiMetrics.snapshot() }))
    vi.stubGlobal('chrome', { runtime: { sendMessage } })
    render(<AIUsageSummary enabled={true} onEnable={vi.fn()} />)

    expect(await screen.findByText('120')).toBeInTheDocument()
    expect(screen.getByText('35')).toBeInTheDocument()
    expect(screen.getByText('40')).toBeInTheDocument()
    expect(screen.getByText(/Since extension worker start/)).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh metrics' }))
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })
})
