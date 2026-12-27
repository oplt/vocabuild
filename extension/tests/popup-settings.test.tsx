import '@testing-library/jest-dom/vitest'

import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {Popup} from '../src/popup/Popup'

const mocks = vi.hoisted(() => ({loadSettings: vi.fn()}))

vi.mock('../src/lib/settings', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/settings')>(),
  loadSettings: mocks.loadSettings,
}))

beforeEach(() => {
  mocks.loadSettings.mockResolvedValue({targetLang: 'en', enabled: true})
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      sendMessage: vi.fn(async () => ({ok: false})),
    },
    tabs: {create: vi.fn(async () => ({}))},
  })
  vi.spyOn(window, 'close').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('popup settings navigation', () => {
  it('opens persistent dashboard settings from the toolbar gear', async () => {
    render(<Popup />)
    fireEvent.click(await screen.findByRole('button', {name: 'Settings'}))

    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://test/dashboard.html?page=settings',
    })
    expect(window.close).toHaveBeenCalledOnce()
    expect(screen.queryByLabelText('Groq API key')).not.toBeInTheDocument()
  })
})
