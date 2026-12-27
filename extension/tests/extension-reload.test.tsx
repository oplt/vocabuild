import '@testing-library/jest-dom/vitest'

import {cleanup, render, screen} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {afterEach, describe, expect, it, vi} from 'vitest'

import {ErrorState} from '../src/components/ErrorState'
import {AppThemeProvider} from '../src/components/AppThemeProvider'
import {loadSettings} from '../src/lib/settings'

const mocks = vi.hoisted(() => ({loadUnifiedSettings: vi.fn()}))

vi.mock('../src/lib/settings-repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/settings-repository')>(),
  loadUnifiedSettings: mocks.loadUnifiedSettings,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  mocks.loadUnifiedSettings.mockReset()
})

describe('extension reload recovery', () => {
  it('offers a page refresh for an invalidated content script', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    render(<ErrorState
      error={{code: 'extension_reloaded', message: 'The extension was reloaded. Refresh this page and try again.'}}
      onRetry={onRetry}
    />)

    expect(screen.getByText('Extension reloaded')).toBeInTheDocument()
    await user.click(screen.getByRole('button', {name: 'Refresh page'}))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('handles invalidated settings reads without noisy logs or unhandled promises', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    mocks.loadUnifiedSettings.mockRejectedValue(new Error('Extension context invalidated.'))
    render(<AppThemeProvider><span>Card</span></AppThemeProvider>)

    expect(await loadSettings()).toMatchObject({targetLang: 'en'})
    expect(warn).not.toHaveBeenCalled()
  })
})
