import '@testing-library/jest-dom/vitest'

import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {Popup} from '../src/popup/Popup'

const mocks = vi.hoisted(() => ({loadSettings: vi.fn()}))

vi.mock('../src/lib/settings', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/settings')>(),
  loadSettings: mocks.loadSettings,
}))

beforeEach(() => {
  window.localStorage.clear()
  mocks.loadSettings.mockResolvedValue({targetLang: 'en', enabled: true})
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      sendMessage: vi.fn(async () => ({ok: false})),
    },
    tabs: {
      create: vi.fn(async () => ({})),
      query: vi.fn(async () => [{id: 42}]),
      sendMessage: vi.fn(async () => ({ok: true, draft: {
        title: 'Captured article', url: 'https://example.com/read',
        text: 'A useful article paragraph for language learning. '.repeat(5),
      }})),
    },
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

  it('opens the learning dashboard from the header icon without the more menu', async () => {
    render(<Popup />)
    expect(screen.queryByRole('button', {name: 'More actions'})).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', {name: 'Learning dashboard'}))

    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://test/dashboard.html',
    })
  })

  it('opens recent lookups in the in-page word drawer', async () => {
    render(<Popup />)
    fireEvent.click(await screen.findByRole('button', {name: 'Recent lookups'}))

    await waitFor(() => expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      42,
      {type: 'OPEN_WORD_DRAWER'},
    ))
    expect(chrome.tabs.create).not.toHaveBeenCalled()
    expect(window.close).toHaveBeenCalledOnce()
  })

  it('places page actions below the stats as icon-only buttons', async () => {
    render(<Popup />)
    const header = await screen.findByRole('banner')
    const navigation = await screen.findByRole('navigation', {name: 'Vocabuild pages'})

    for (const name of ['Save page to read later', 'Learning dashboard', 'Recent lookups', 'Settings']) {
      const button = await screen.findByRole('button', {name})
      expect(header).not.toContainElement(button)
      expect(navigation).toContainElement(button)
      expect(button).toHaveAttribute('aria-label', name)
      expect(button).not.toHaveTextContent(name)
    }
  })

  it('captures the active page and opens an editable Saved Reads preview', async () => {
    render(<Popup />)
    fireEvent.click(await screen.findByRole('button', {name: 'Save page to read later'}))

    await waitFor(() => expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(42, {type: 'CAPTURE_READABLE_PAGE'}))
    await waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledWith({url: 'chrome-extension://test/dashboard.html?page=reader'}))
    expect(JSON.parse(window.localStorage.getItem('vocabuild:saved-read-draft') ?? '{}').title).toBe('Captured article')
  })
})
