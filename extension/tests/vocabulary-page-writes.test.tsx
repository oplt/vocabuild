import '@testing-library/jest-dom/vitest'

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VocabularyPage } from '../src/dashboard/pages/vocabulary'
import type { LookupResult } from '../src/lib/types'
import type { Word } from '../src/lib/vocab-data'

const mocks = vi.hoisted(() => ({
  useVocabularyPage: vi.fn(),
  loadHistory: vi.fn(),
}))

vi.mock('../hooks/use-vocabulary-page', () => ({ useVocabularyPage: mocks.useVocabularyPage }))
vi.mock('../src/lib/history', () => ({ loadHistory: mocks.loadHistory }))

const word: Word = {
  id: 'word-1', term: 'lopen', translation: 'walk', partOfSpeech: 'verb',
  example: '', status: 'new', strength: 0, dueInDays: 0, lapses: 0,
  source: 'Test', tags: [],
}

function renderPage(overrides: {
  onAdd?: (value: Word) => Promise<Word>
  onImport?: (values: readonly Word[]) => Promise<Word[]>
  onUpdate?: (value: Word) => Promise<Word | null>
  onRemove?: (id: string) => Promise<void>
} = {}) {
  const onAdd = overrides.onAdd ?? vi.fn(async (value: Word) => value)
  const onImport = overrides.onImport ?? vi.fn(async (values: readonly Word[]) => [...values])
  const onUpdate = overrides.onUpdate ?? vi.fn(async (value: Word) => value)
  const onRemove = overrides.onRemove ?? vi.fn(async () => undefined)
  render(<VocabularyPage onAdd={onAdd} onImport={onImport} onUpdate={onUpdate} onRemove={onRemove} />)
  return { onAdd, onImport, onUpdate, onRemove }
}

beforeEach(() => {
  vi.stubGlobal('chrome', { storage: { local: {} } })
  mocks.useVocabularyPage.mockReturnValue({
    words: [word], total: 1, tags: [], identityKeys: [], isLoading: false,
    error: null, refresh: vi.fn(async () => undefined),
  })
  mocks.loadHistory.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('coalesces rapid search input and applies the final query once', () => {
  vi.useFakeTimers()
  renderPage()
  const search = screen.getByRole('searchbox', { name: 'Search vocabulary' })

  fireEvent.change(search, { target: { value: 'h' } })
  fireEvent.change(search, { target: { value: 'ho' } })
  fireEvent.change(search, { target: { value: 'house' } })
  expect(screen.getByText('Searching...')).toBeInTheDocument()
  expect(mocks.useVocabularyPage.mock.calls.every(([options]) => options.query === '')).toBe(true)

  act(() => vi.advanceTimersByTime(250))
  expect(mocks.useVocabularyPage.mock.lastCall?.[0].query).toBe('house')
  expect(mocks.useVocabularyPage.mock.calls.filter(([options]) => options.query !== '')).toHaveLength(1)

  fireEvent.change(search, { target: { value: 'huis' } })
  fireEvent.click(screen.getByRole('button', { name: 'learning' }))
  expect(mocks.useVocabularyPage.mock.lastCall?.[0]).toMatchObject({ query: 'huis', status: 'learning' })
})

describe('VocabularyPage writes', () => {
  it('keeps a manual entry on failure and prevents a duplicate pending submit', async () => {
    let rejectSave!: (reason: Error) => void
    const pending = new Promise<Word>((_resolve, reject) => { rejectSave = reject })
    const onAdd = vi.fn().mockReturnValueOnce(pending).mockImplementation(async (value: Word) => value)
    renderPage({ onAdd })

    fireEvent.change(screen.getByLabelText('New Dutch word'), { target: { value: 'huis' } })
    fireEvent.change(screen.getByLabelText('Translation'), { target: { value: 'house' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add word' }))
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled()
    fireEvent.submit(screen.getByRole('button', { name: 'Adding…' }).closest('form')!)
    expect(onAdd).toHaveBeenCalledTimes(1)

    rejectSave(new Error('storage unavailable'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not add this word')
    expect(screen.getByLabelText('New Dutch word')).toHaveValue('huis')
    expect(screen.getByLabelText('Translation')).toHaveValue('house')

    fireEvent.click(screen.getByRole('button', { name: 'Add word' }))
    await waitFor(() => expect(screen.getByLabelText('New Dutch word')).toHaveValue(''))
    expect(onAdd).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('retains edited fields when persistence rejects, then closes after success', async () => {
    const onUpdate = vi.fn().mockRejectedValueOnce(new Error('storage unavailable'))
      .mockImplementation(async (value: Word) => value)
    renderPage({ onUpdate })

    fireEvent.click(screen.getByRole('button', { name: 'Edit lopen' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Word' }), { target: { value: 'wandelen' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save lopen' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save this word')
    expect(screen.getByRole('textbox', { name: 'Word' })).toHaveValue('wandelen')

    fireEvent.click(screen.getByRole('button', { name: 'Save lopen' }))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Word' })).not.toBeInTheDocument())
    expect(onUpdate).toHaveBeenCalledTimes(2)
  })

  it('shows a delete failure instead of silently swallowing it', async () => {
    const onRemove = vi.fn().mockRejectedValue(new Error('storage unavailable'))
    renderPage({ onRemove })

    fireEvent.click(screen.getByRole('button', { name: 'Delete lopen' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete this word')
    expect(onRemove).toHaveBeenCalledWith('word-1')
  })

  it('does not report success when the batch import fails', async () => {
    const first: LookupResult = {
      word: 'lopen', language: 'nl', meanings: [{ part_of_speech: 'verb', definition: 'walk', source: 'AI' }],
      examples: [{ sentence: 'Ik loop.', translation: 'I walk.' }],
    }
    const second: LookupResult = { ...first, word: 'huis', meanings: [{ part_of_speech: 'noun', definition: 'house', source: 'AI' }] }
    mocks.loadHistory.mockResolvedValue([
      { result: first, targetLang: 'en' },
      { result: first, targetLang: 'en' },
      { result: second, targetLang: 'en' },
    ])
    const onImport = vi.fn().mockRejectedValue(new Error('storage unavailable'))
    renderPage({ onImport })

    fireEvent.click(screen.getByRole('button', { name: 'Import from lookups' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not complete the import')
    expect(onImport).toHaveBeenCalledOnce()
    expect(onImport.mock.calls[0][0]).toHaveLength(2)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('counts each saved history identity once after its write completes', async () => {
    const result: LookupResult = {
      word: 'huis', language: 'nl', meanings: [{ part_of_speech: 'noun', definition: 'house', source: 'AI' }],
      examples: [{ sentence: 'Dit is een huis.', translation: 'This is a house.' }],
    }
    mocks.loadHistory.mockResolvedValue([
      { result, targetLang: 'en' },
      { result, targetLang: 'en' },
    ])
    let finishSave!: (value: Word) => void
    const pending = new Promise<Word>((resolve) => { finishSave = resolve })
    const onImport = vi.fn().mockReturnValue(pending.then((value) => [value]))
    renderPage({ onImport })

    fireEvent.click(screen.getByRole('button', { name: 'Import from lookups' }))
    await waitFor(() => expect(onImport).toHaveBeenCalledOnce())
    expect(screen.getByRole('button', { name: 'Importing…' })).toBeDisabled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    finishSave(onImport.mock.calls[0][0][0] as Word)
    expect(await screen.findByRole('status')).toHaveTextContent('Imported 1 flashcard')
    expect(onImport).toHaveBeenCalledOnce()
  })
})
