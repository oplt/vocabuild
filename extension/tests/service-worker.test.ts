import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const mocks = vi.hoisted(() => ({
    getVocabularyAggregate: vi.fn(),
    loadUnifiedSettings: vi.fn(),
    backfillReviewHistory: vi.fn(),
    getReviewHistorySummary: vi.fn(),
    storageGet: vi.fn(),
    storageSet: vi.fn(),
    checkHealth: vi.fn(),
    getKeys: vi.fn(),
    lookupDirect: vi.fn(),
    recordHistory: vi.fn(),
}))

const emptyAggregate = {
    totalVocabulary: 0,
    masteredCount: 0,
    learningCount: 0,
    newCount: 0,
    dueCount: 0,
    addedThisWeek: 0,
    growth: [],
    atRisk: [],
    weakest: [],
    sources: [],
    dueForecast: [],
    weakVocabulary: [],
}

const emptyReviewSummary = {
    totals: {
        reviews: 0,
        days: 0,
        byRating: {again: 0, hard: 0, good: 0, easy: 0},
    },
    reviewedToday: 0,
    streakDays: 0,
}

vi.mock('../src/lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/api')>()
    return {...actual, checkHealth: mocks.checkHealth}
})

vi.mock('../src/lib/direct', () => ({
    getKeys: mocks.getKeys,
    lookupDirect: mocks.lookupDirect,
}))

vi.mock('../src/lib/history', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/history')>()
    return {...actual, recordHistory: mocks.recordHistory}
})

vi.mock('../src/lib/settings-repository', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/settings-repository')>()
    return {...actual, loadUnifiedSettings: mocks.loadUnifiedSettings}
})

vi.mock('../src/lib/review-history', () => ({
    backfillReviewHistory: mocks.backfillReviewHistory,
    getReviewHistorySummary: mocks.getReviewHistorySummary,
}))

vi.mock('../src/lib/vocab-storage', () => ({
    getVocabularyAggregate: mocks.getVocabularyAggregate,
    isWordSaved: vi.fn(),
    parseWordPayload: vi.fn(),
    toggleWordSaved: vi.fn(),
}))

type MessageListener = (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
) => boolean | undefined

const messageListeners: MessageListener[] = []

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
    mocks.getVocabularyAggregate.mockReset().mockResolvedValue(emptyAggregate)
    mocks.loadUnifiedSettings.mockReset().mockResolvedValue({
        dailyGoal: 2,
        translationLanguage: 'en',
        apiBaseUrl: 'http://localhost:8000',
        enabled: true,
    })
    mocks.backfillReviewHistory.mockReset().mockResolvedValue(0)
    mocks.getReviewHistorySummary.mockReset().mockResolvedValue(emptyReviewSummary)
    mocks.storageGet.mockReset().mockResolvedValue({'vocabuild:review-logs': []})
    mocks.storageSet.mockReset()
    mocks.checkHealth.mockReset()
    mocks.getKeys.mockReset()
    mocks.lookupDirect.mockReset()
    mocks.recordHistory.mockReset().mockResolvedValue(undefined)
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
                set: mocks.storageSet,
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
    it('uses streaming aggregates for popup stats', async () => {
        mocks.getVocabularyAggregate.mockResolvedValue({
            ...emptyAggregate,
            totalVocabulary: 4,
            dueCount: 3,
        })
        mocks.getReviewHistorySummary.mockResolvedValue({
            ...emptyReviewSummary,
            reviewedToday: 2,
            streakDays: 1,
        })
        await import('../src/background/serviceWorker')

        const response = await sendMessage({type: 'GET_STATS'}) as {
            ok: boolean
            stats: {
                goalDone: number
                goalTarget: number
                vocabularyCount: number
                dueCount: number
                reviewMinutes: number
            }
        }

        expect(response).toMatchObject({
            ok: true,
            stats: {
                goalDone: 2,
                goalTarget: 2,
                vocabularyCount: 4,
                dueCount: 3,
                reviewMinutes: 1,
            },
        })
        expect(mocks.backfillReviewHistory).toHaveBeenCalledWith([])
        expect(mocks.getVocabularyAggregate).toHaveBeenCalledOnce()
        expect(mocks.getReviewHistorySummary).toHaveBeenCalledOnce()
    })

    it('returns an error instead of false zero stats when vocabulary cannot be read', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        mocks.getVocabularyAggregate.mockRejectedValue(new Error('IndexedDB unavailable'))
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'GET_STATS'})).resolves.toEqual({ok: false})
        expect(mocks.getReviewHistorySummary).not.toHaveBeenCalled()
    })

    it('returns an error instead of incomplete stats when daily history cannot be read', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        mocks.getReviewHistorySummary.mockRejectedValue(new Error('history unavailable'))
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

describe('lookup cache identity', () => {
    it('serializes trimmed lookup fields with context', async () => {
        const {buildCacheKey} = await import('../src/background/serviceWorker')

        expect(
            buildCacheKey('  bank  ', '  I deposited money.  ', 'en', '  financial  '),
        ).toBe('lookup:v2:["bank","I deposited money.","en","financial"]')
    })

    it('uses different keys for different surrounding contexts', async () => {
        const {buildCacheKey} = await import('../src/background/serviceWorker')

        expect(
            buildCacheKey('bank', 'I deposited money.', 'en', 'financial'),
        ).not.toBe(buildCacheKey('bank', 'I deposited money.', 'en', 'river'))
    })

    it('does not collide when fields contain delimiters', async () => {
        const {buildCacheKey} = await import('../src/background/serviceWorker')

        expect(buildCacheKey('a|b', 'c', 'en', 'ctx')).not.toBe(
            buildCacheKey('a', 'b|c', 'en', 'ctx'),
        )
    })

    it('does not reuse a cached sense for another context', async () => {
        const stored: Record<string, unknown> = {}
        mocks.storageGet.mockImplementation(async (key: string) => ({
            [key]: stored[key],
        }))
        mocks.storageSet.mockImplementation(async (items: Record<string, unknown>) => {
            Object.assign(stored, items)
        })
        const resultFor = (context: string) => ({
            word: 'bank',
            language: 'en',
            meanings: [{part_of_speech: 'noun', definition: context, source: 'test'}],
            examples: [
                {sentence: 'I deposited money.', translation: 'Ik deed een storting.'},
            ],
            sense_summary: context,
        })
        mocks.lookupDirect.mockImplementation(async ({context}: {context: string}) => ({
            ok: true,
            data: resultFor(context),
        }))
        await import('../src/background/serviceWorker')

        const message = {
            type: 'LOOKUP',
            word: 'bank',
            sentence: 'I deposited money.',
            targetLang: 'en',
        }
        const financial = await sendMessage({...message, context: 'financial'}) as {
            ok: boolean
            cached: boolean
            sense_summary: string
        }
        const river = await sendMessage({...message, context: 'river'}) as {
            ok: boolean
            cached: boolean
            sense_summary: string
        }

        expect(financial).toMatchObject({ok: true, cached: false, sense_summary: 'financial'})
        expect(river).toMatchObject({ok: true, cached: false, sense_summary: 'river'})
        expect(mocks.lookupDirect).toHaveBeenCalledTimes(2)
        expect(Object.keys(stored)).toContain(
            'lookup:v2:["bank","I deposited money.","en","financial"]',
        )
        expect(Object.keys(stored)).toContain(
            'lookup:v2:["bank","I deposited money.","en","river"]',
        )
        expect(stored['vocabuild:lookup-cache-index']).toBeDefined()
    })

    it('returns lookup result even when chrome.storage.local.set throws a quota error', async () => {
        mocks.storageGet.mockResolvedValue({})
        mocks.storageSet.mockRejectedValue(new Error('QUOTA_BYTES quota exceeded'))
        mocks.lookupDirect.mockResolvedValueOnce({
            ok: true,
            data: {
                word: 'quota',
                language: 'nl',
                meanings: [],
                examples: [{ sentence: 'Quota.', translation: 'Quota.' }],
                sense_summary: 'quota',
            },
        })

        await import('../src/background/serviceWorker')
        const response = await sendMessage({
            type: 'LOOKUP',
            word: 'quota',
            sentence: 'Quota.',
            context: 'Quota.',
            targetLang: 'en',
        })

        expect(response).toMatchObject({ ok: true, word: 'quota', cached: false })
    })

    it('prunes only expired cache keys via the index without deleting settings or vocabulary', async () => {
        const stored: Record<string, unknown> = {
            'vocabuild:lookup-cache-index': {
                'lookup:v2:expired': { expiresAt: Date.now() - 1000, lastAccessedAt: 1, bytes: 10 },
                'lookup:v2:fresh': { expiresAt: Date.now() + 60_000, lastAccessedAt: 2, bytes: 10 },
            },
            'vocabuild:settings': { targetLang: 'en' },
        }
        mocks.storageGet.mockImplementation(async (key: string | null) => {
            if (key === null) return stored
            return { [key]: stored[key] }
        })
        const removeSpy = vi.spyOn(chrome.storage.local, 'remove').mockResolvedValue(undefined)

        const { pruneExpiredCache } = await import('../src/background/serviceWorker')
        await pruneExpiredCache()

        expect(mocks.storageGet).not.toHaveBeenCalledWith(null)
        expect(removeSpy).toHaveBeenCalledWith(['lookup:v2:expired'])
        expect(stored['vocabuild:settings']).toEqual({ targetLang: 'en' })
    })
})
