import '@testing-library/jest-dom/vitest'

import {act, cleanup, render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {ReactNode} from 'react'
import {SWRConfig} from 'swr'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {StoryPage} from '../src/dashboard/pages/story'
import {providerCacheIdentity, resolveAIProviderConfig} from '../src/lib/ai-policy'
import {DEFAULT_UNIFIED_SETTINGS} from '../src/lib/settings-repository'
import {extensionStorage} from '../src/lib/extension-storage'
import {EXERCISE_ATTEMPTS_STORAGE_KEY} from '../src/lib/fsrs'
import {
  DAILY_STORIES_STORAGE_KEY,
  getLocalDateKey,
  getStorySelectionKey,
  getStoryStorageKey,
  type GeneratedStory,
} from '../src/lib/story-generator'
import type {Word} from '../src/lib/vocab-data'

const mocks = vi.hoisted(() => ({
  generateDailyStory: vi.fn(),
  selectDueVocabulary: vi.fn(),
}))

vi.mock('@/lib/story-generator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/story-generator')>()
  return {
    ...actual,
    generateDailyStory: mocks.generateDailyStory,
    selectDueVocabulary: mocks.selectDueVocabulary,
  }
})

function createWrapper() {
  const cache = new Map()
  return function Wrapper({children}: {children: ReactNode}) {
    return (
      <SWRConfig
        value={{
          provider: () => cache,
          dedupingInterval: 0,
          shouldRetryOnError: false,
        }}
      >
        {children}
      </SWRConfig>
    )
  }
}

function makeWord(id: string, overrides: Partial<Word> = {}): Word {
  return {
    id,
    term: id,
    translation: `${id} translation`,
    partOfSpeech: 'noun',
    example: '',
    status: 'learning',
    strength: 20,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['en'],
    language: 'en',
    ...overrides,
  }
}

function makeStory(overrides: Partial<GeneratedStory> = {}): GeneratedStory {
  return {
    id: 'story-test',
    dateKey: getLocalDateKey(),
    title: 'Test story',
    targetLanguage: 'en',
    level: 'B2',
    paragraphs: ['A coherent test story.'],
    targetWords: [],
    coveredWords: [],
    missingWords: [],
    coverageRate: 0,
    exercises: [],
    generatedAt: new Date().toISOString(),
    source: 'ai',
    ...overrides,
  }
}

function keyFor(
  dateKey: string,
  targetLanguage = 'en',
  level = 'B2',
  words = [makeWord('due')],
): string {
  return getStoryStorageKey(
    dateKey,
    targetLanguage,
    level,
    getStorySelectionKey(words),
    providerCacheIdentity(resolveAIProviderConfig(DEFAULT_UNIFIED_SETTINGS, {requireApiKey: false})),
  )
}

function storeStories(stories: Record<string, GeneratedStory>): void {
  window.localStorage.setItem(
    `vocabuild:${DAILY_STORIES_STORAGE_KEY}`,
    JSON.stringify(stories),
  )
}

function renderStory({
  words = [makeWord('due')],
  targetLanguage = 'en',
  level = 'B2',
}: {
  words?: Word[]
  targetLanguage?: string
  level?: string
} = {}) {
  const Wrapper = createWrapper()
  return render(
    <Wrapper>
      <StoryPage words={words} targetLanguage={targetLanguage} level={level} />
    </Wrapper>,
  )
}

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('chrome', undefined)
  mocks.generateDailyStory.mockReset()
  mocks.selectDueVocabulary.mockReset().mockImplementation((words: Word[]) => words)
  vi.useFakeTimers({toFake: ['Date']})
  vi.setSystemTime(new Date(2025, 0, 10, 12))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('StoryPage generation and cache identity', () => {
  it('labels offline stories as vocabulary practice rather than AI', async () => {
    const today = getLocalDateKey()
    storeStories({
      [keyFor(today)]: makeStory({source: 'offline', title: 'Offline story'}),
    })

    renderStory()

    expect(
      await screen.findByText('Offline vocabulary practice (not an AI story)'),
    ).toBeInTheDocument()
  })

  it('uses the date, language, and level key instead of a date-only story', async () => {
    const today = getLocalDateKey()
    storeStories({
      [today]: makeStory({id: 'legacy', title: 'Legacy story'}),
      [keyFor(today)]: makeStory({id: 'current', title: 'Current story'}),
    })

    renderStory()

    expect(await screen.findByText('Current story')).toBeInTheDocument()
    expect(screen.queryByText('Legacy story')).not.toBeInTheDocument()
  })

  it('disables both generation actions when the due pool is empty', async () => {
    mocks.selectDueVocabulary.mockReturnValue([])
    const user = userEvent.setup()
    renderStory({words: [makeWord('not-due')]})
    await screen.findByText("Ready for today's story")

    const buttons = screen.getAllByRole('button', {name: 'Generate daily story'})
    expect(buttons).toHaveLength(2)
    for (const button of buttons) expect(button).toBeDisabled()
    await user.click(buttons[0]!)
    expect(mocks.generateDailyStory).not.toHaveBeenCalled()
  })

  it('disables generation while stored stories are loading', async () => {
    const actualGet = extensionStorage.get.bind(extensionStorage)
    vi.spyOn(extensionStorage, 'get').mockImplementation((key, fallback) =>
      key === DAILY_STORIES_STORAGE_KEY
        ? new Promise(() => {})
        : actualGet(key, fallback),
    )

    renderStory()

    const button = await screen.findByRole('button', {name: 'Generate daily story'})
    expect(button).toBeDisabled()
  })

  it('requests AI-only generation and stores the composite story key', async () => {
    const word = makeWord('due')
    const today = getLocalDateKey()
    const next = makeStory({id: 'next', title: 'Generated story'})
    mocks.generateDailyStory.mockResolvedValue(next)
    const user = userEvent.setup()
    renderStory({words: [word]})
    await screen.findByText("Ready for today's story")

    await user.click(screen.getAllByRole('button', {name: 'Generate daily story'})[0]!)
    await screen.findByText('Generated story')

    expect(mocks.generateDailyStory).toHaveBeenCalledWith([word], {
      targetLanguage: 'en',
      preferredLevel: 'B2',
      allowOfflineFallback: false,
    })
    const stored = JSON.parse(
      window.localStorage.getItem(`vocabuild:${DAILY_STORIES_STORAGE_KEY}`) ?? '{}',
    ) as Record<string, GeneratedStory>
    expect(stored[keyFor(today)]).toEqual(next)
    expect(stored[today]).toBeUndefined()
  })

  it('auto-generates after the user opts in', async () => {
    const next = makeStory({id: 'auto', title: 'Automatically generated story'})
    mocks.generateDailyStory.mockResolvedValue(next)
    const user = userEvent.setup()
    renderStory()

    const checkbox = await screen.findByRole('checkbox', {
      name: 'Automatically generate a daily story when I open this page (uses AI credits)',
    })
    expect(mocks.generateDailyStory).not.toHaveBeenCalled()

    await user.click(checkbox)

    await screen.findByText('Automatically generated story')
    expect(mocks.generateDailyStory).toHaveBeenCalledTimes(1)
  })

  it('prunes stories older than 30 days when saving a new story', async () => {
    const today = getLocalDateKey()
    const expired = makeStory({
      id: 'expired-story',
      generatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
    })
    storeStories({[keyFor(today, 'en', 'B1')]: expired})
    const next = makeStory({id: 'next-story', title: 'Generated story'})
    mocks.generateDailyStory.mockResolvedValue(next)
    const user = userEvent.setup()
    renderStory()
    await screen.findByText("Ready for today's story")

    await user.click(screen.getAllByRole('button', {name: 'Generate daily story'})[0]!)
    await screen.findByText('Generated story')

    const stored = JSON.parse(
      window.localStorage.getItem(`vocabuild:${DAILY_STORIES_STORAGE_KEY}`) ?? '{}',
    ) as Record<string, GeneratedStory>
    expect(stored[keyFor(today, 'en', 'B1')]).toBeUndefined()
    expect(stored[keyFor(today)]).toEqual(next)
  })

  it('saves a new story when an existing story has a malformed timestamp', async () => {
    const today = getLocalDateKey()
    const malformed = makeStory({
      id: 'malformed-story',
      generatedAt: null as unknown as string,
    })
    storeStories({[keyFor(today, 'en', 'C1')]: malformed})
    const next = makeStory({id: 'next-story', title: 'Generated story'})
    mocks.generateDailyStory.mockResolvedValue(next)
    const user = userEvent.setup()
    renderStory()
    await screen.findByText("Ready for today's story")

    await user.click(screen.getAllByRole('button', {name: 'Generate daily story'})[0]!)
    await screen.findByText('Generated story')

    const stored = JSON.parse(
      window.localStorage.getItem(`vocabuild:${DAILY_STORIES_STORAGE_KEY}`) ?? '{}',
    ) as Record<string, GeneratedStory>
    expect(stored[keyFor(today)]).toEqual(next)
  })

  it('resets answers when the story identity changes', async () => {
    const today = getLocalDateKey()
    const exercise = {
      id: 'shared-exercise',
      type: 'comprehension' as const,
      question: 'Did the story happen?',
      options: ['Yes', 'No'],
      answerIndex: 0,
      explanation: 'Yes.',
    }
    storeStories({
      [keyFor(today)]: makeStory({
        id: 'english-story',
        title: 'English story',
        exercises: [exercise],
      }),
      [keyFor(today, 'de')]: makeStory({
        id: 'german-story',
        title: 'German story',
        targetLanguage: 'de',
        exercises: [exercise],
      }),
    })
    const Wrapper = createWrapper()
    const words = [makeWord('due')]
    const {rerender} = render(
      <Wrapper>
        <StoryPage words={words} targetLanguage="en" level="B2" />
      </Wrapper>,
    )
    const user = userEvent.setup()
    await screen.findByText('English story')
    await user.click(screen.getByRole('button', {name: 'Yes'}))
    expect(screen.getByRole('button', {name: 'Check answers'})).toBeEnabled()

    rerender(
      <Wrapper>
        <StoryPage words={words} targetLanguage="de" level="B2" />
      </Wrapper>,
    )

    await screen.findByText('German story')
    expect(screen.getByRole('button', {name: 'Check answers'})).toBeDisabled()
  })

  it('starts the exercise timer after generation finishes', async () => {
    const word = makeWord('due')
    const start = Date.now()
    let resolveGeneration: ((story: GeneratedStory) => void) | undefined
    const generation = new Promise<GeneratedStory>((resolve) => {
      resolveGeneration = resolve
    })
    mocks.generateDailyStory.mockReturnValue(generation)
    const next = makeStory({
      id: 'timed-story',
      title: 'Timed story',
      exercises: [
        {
          id: 'ex-1',
          type: 'comprehension',
          question: 'Did the story happen?',
          options: ['Yes', 'No'],
          answerIndex: 0,
          explanation: 'Yes.',
        },
      ],
    })
    const user = userEvent.setup()
    renderStory({words: [word]})
    await screen.findByText("Ready for today's story")
    await user.click(screen.getAllByRole('button', {name: 'Generate daily story'})[0]!)

    vi.setSystemTime(new Date(start + 5000))
    await act(async () => {
      resolveGeneration?.(next)
      await generation
    })
    await screen.findByText('Timed story')

    vi.setSystemTime(new Date(start + 8000))
    await user.click(screen.getByRole('button', {name: 'Yes'}))
    await user.click(screen.getByRole('button', {name: 'Check answers'}))

    await waitFor(() => {
      const entries = JSON.parse(
        window.localStorage.getItem(`vocabuild:${EXERCISE_ATTEMPTS_STORAGE_KEY}`) ?? '[]',
      ) as Array<{durationMs: number}>
      expect(entries[0]?.durationMs).toBe(3000)
    })
  })
})
