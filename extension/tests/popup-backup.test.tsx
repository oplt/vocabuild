import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Popup } from '../src/popup/Popup'

const mocks = vi.hoisted(() => ({ loadSettings: vi.fn() }))

vi.mock('../src/lib/settings', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/settings')>(),
  loadSettings: mocks.loadSettings,
}))

beforeEach(() => {
  mocks.loadSettings.mockResolvedValue({ targetLang: 'en', enabled: true })
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      sendMessage: vi.fn(async () => ({ ok: false })),
    },
    tabs: { create: vi.fn(async () => ({})) },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('popup local backup controls', () => {
  it('keeps backup controls off the popup', async () => {
    render(<Popup />)
    await screen.findByRole('button', { name: 'Settings' })

    expect(screen.queryByRole('button', { name: 'Download backup' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload backup' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Backup files')).not.toBeInTheDocument()
  })
})
