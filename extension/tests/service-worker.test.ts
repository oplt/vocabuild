import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const mocks = vi.hoisted(() => ({
    listWords: vi.fn(),
    loadUnifiedSettings: vi.fn(),
    backfillReviewHistory: vi.fn(),
    getDailyReviewStats: vi.fn(),
    storageGet: vi.fn(),
    checkHealth: vi.fn(),
    getKeys: vi.fn(),
}))

vi.mock('../src/lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/api')>()
    return {...actual, checkHealth: mocks.checkHealth}
})

vi.mock('../src/lib/direct', () => ({
    getKeys: mocks.getKeys,
    lookupDirect: vi.fn(),
}))

vi.mock('../src/lib/settings-repository', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/settings-repository')>()
    return {...actual, loadUnifiedSettings: mocks.loadUnifiedSettings}
})

vi.mock('../src/lib/review-history', () => ({
    backfillReviewHistory: mocks.backfillReviewHistory,
    getDailyReviewStats: mocks.getDailyReviewStats,
}))

vi.mock('../src/lib/vocab-storage', () => ({
    isWordSaved: vi.fn(),
    listWords: mocks.listWords,
    parseWordPayload: vi.fn(),
    toggleWordSaved: vi.fn(),
}))

type MessageListener = (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
) => boolean | undefined

const messageListeners: MessageListener[] = []

function localDay(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

async function sendMessage(message: unknown): Promise<unknown> {
    expect(messageListeners).toHaveLength(1)
    return new Promise((resolve) => {
        const result = messageListeners[0](message, {}, resolve)
        expect(result).toBe(true)
    })
}

beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
    messageListeners.length = 0
    mocks.listWords.mockReset().mockResolvedValue([])
    mocks.loadUnifiedSettings.mockReset().mockResolvedValue({
        dailyGoal: 2,
        translationLanguage: 'en',
        apiBaseUrl: 'http://localhost:8000',
        enabled: true,
    })
    mocks.backfillReviewHistory.mockReset().mockResolvedValue(0)
    mocks.getDailyReviewStats.mockReset().mockResolvedValue([])
    mocks.storageGet.mockReset().mockResolvedValue({'vocabuild:review-logs': []})
    mocks.checkHealth.mockReset()
    mocks.getKeys.mockReset()
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2025, 0, 10, 12, 0, 0))
    vi.stubGlobal('chrome', {
        runtime: {
            onMessage: {addListener: vi.fn((listener: MessageListener) => messageListeners.push(listener))},
            onInstalled: {addListener: vi.fn()},
            onStartup: {addListener: vi.fn()},
        },
        storage: {
            local: {
                get: mocks.storageGet,
                set: vi.fn(),
                remove: vi.fn(),
            },
            sync: {get: vi.fn()},
            onChanged: {addListener: vi.fn(), removeListener: vi.fn()},
        },
    })
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('service-worker messages', () => {
    it('uses long-term daily aggregates for popup stats', async () => {
        const today = localDay(new Date())
        mocks.getDailyReviewStats.mockResolvedValue([
            {day: today, reviews: 2, again: 0, hard: 0, good: 2, easy: 0},
        ])
        await import('../src/background/serviceWorker')

        const response = await sendMessage({type: 'GET_STATS'}) as {
            ok: boolean
            stats: {goalDone: number; goalTarget: number}
        }

        expect(response).toMatchObject({
            ok: true,
            stats: {goalDone: 2, goalTarget: 2},
        })
        expect(mocks.backfillReviewHistory).toHaveBeenCalledWith([])
        expect(mocks.getDailyReviewStats).toHaveBeenCalledWith(
            Number.POSITIVE_INFINITY,
            true,
        )
    })

    it('returns an error instead of false zero stats when vocabulary cannot be read', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        mocks.listWords.mockRejectedValue(new Error('IndexedDB unavailable'))
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'GET_STATS'})).resolves.toEqual({ok: false})
        expect(mocks.getDailyReviewStats).not.toHaveBeenCalled()
    })

    it('returns an error instead of incomplete stats when daily history cannot be read', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        mocks.getDailyReviewStats.mockRejectedValue(new Error('history unavailable'))
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'GET_STATS'})).resolves.toEqual({ok: false})
    })

    it('tests the configured backend health endpoint', async () => {
        const health = {ok: true as const, status: 'ok', model: 'test-model'}
        mocks.loadUnifiedSettings.mockResolvedValue({
            dailyGoal: 2,
            translationLanguage: 'en',
            apiBaseUrl: 'https://backend.example/api',
            enabled: true,
        })
        mocks.checkHealth.mockResolvedValue(health)
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'TEST_CONNECTION'})).resolves.toEqual(health)
        expect(mocks.checkHealth).toHaveBeenCalledWith('https://backend.example/api')
        expect(mocks.getKeys).not.toHaveBeenCalled()
    })

    it('forwards backend health errors without trying Groq', async () => {
        const healthError = {
            ok: false as const,
            error: {code: 'backend_offline' as const, message: 'Backend is offline'},
        }
        mocks.checkHealth.mockResolvedValue(healthError)
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'TEST_CONNECTION'})).resolves.toEqual(healthError)
        expect(mocks.getKeys).not.toHaveBeenCalled()
    })
})
