import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const mocks = vi.hoisted(() => ({
    getVocabularyAggregate: vi.fn(),
    loadUnifiedSettings: vi.fn(),
    backfillReviewHistory: vi.fn(),
    getReviewHistorySummary: vi.fn(),
    storageGet: vi.fn(),
    storageSet: vi.fn(),
    checkHealth: vi.fn(),
    lookupWord: vi.fn(),
    getKeys: vi.fn(),
    lookupDirect: vi.fn(),
    lookupMoreExamplesDirect: vi.fn(),
    testGroqConnection: vi.fn(),
    recordHistory: vi.fn(),
    loadHistoryWindow: vi.fn(),
    loadHistoryPage: vi.fn(),
    clearHistory: vi.fn(),
    removeHistoryEntry: vi.fn(),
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
    return {...actual, checkHealth: mocks.checkHealth, lookupWord: mocks.lookupWord}
})

vi.mock('../src/lib/direct', () => ({
    getKeys: mocks.getKeys,
    lookupDirect: mocks.lookupDirect,
    lookupMoreExamplesDirect: mocks.lookupMoreExamplesDirect,
    testGroqConnection: mocks.testGroqConnection,
}))

vi.mock('../src/lib/history', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/history')>()
    return {
        ...actual,
        recordHistory: mocks.recordHistory,
        loadHistoryWindow: mocks.loadHistoryWindow,
        loadHistoryPage: mocks.loadHistoryPage,
        clearHistory: mocks.clearHistory,
        removeHistoryEntry: mocks.removeHistoryEntry,
    }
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
        sendContext: true,
        learningLanguage: 'nl',
    })
    mocks.backfillReviewHistory.mockReset().mockResolvedValue(0)
    mocks.getReviewHistorySummary.mockReset().mockResolvedValue(emptyReviewSummary)
    mocks.storageGet.mockReset().mockResolvedValue({'vocabuild:review-logs': []})
    mocks.storageSet.mockReset()
    mocks.checkHealth.mockReset()
    mocks.lookupWord.mockReset()
    mocks.getKeys.mockReset()
    mocks.lookupDirect.mockReset()
    mocks.lookupMoreExamplesDirect.mockReset()
    mocks.recordHistory.mockReset().mockResolvedValue(undefined)
    mocks.loadHistoryWindow.mockReset().mockResolvedValue([])
    mocks.loadHistoryPage.mockReset().mockResolvedValue([])
    mocks.clearHistory.mockReset().mockResolvedValue(undefined)
    mocks.removeHistoryEntry.mockReset().mockResolvedValue(undefined)
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2025, 0, 10, 12, 0, 0))
    vi.stubGlobal('chrome', {
        runtime: {
            getURL: (path: string) => `chrome-extension://test/${path}`,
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
        alarms: {
            get: vi.fn().mockResolvedValue(undefined),
            create: vi.fn(),
            onAlarm: {addListener: vi.fn(), removeListener: vi.fn()},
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

    it('tests the Groq API key directly', async () => {
        const result = {ok: true as const, status: 'ok', groq_configured: true}
        mocks.testGroqConnection.mockResolvedValue(result)
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'TEST_CONNECTION'})).resolves.toEqual(result)
        expect(mocks.testGroqConnection).toHaveBeenCalled()
        expect(mocks.checkHealth).not.toHaveBeenCalled()
    })

    it('forwards Groq connection errors', async () => {
        const errorResult = {
            ok: false as const,
            error: {code: 'groq_auth_failed' as const, message: 'Groq rejected the API key'},
        }
        mocks.testGroqConnection.mockResolvedValue(errorResult)
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'TEST_CONNECTION'})).resolves.toEqual(errorResult)
        expect(mocks.testGroqConnection).toHaveBeenCalled()
        expect(mocks.checkHealth).not.toHaveBeenCalled()
    })

    it('loads history through the service-worker boundary', async () => {
        const entries = [{word: 'fortuinlijke'}]
        mocks.loadHistoryWindow.mockResolvedValue(entries)
        mocks.loadHistoryPage.mockResolvedValue(entries)
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'HISTORY_LIST', mode: 'window', count: 50}))
            .resolves.toEqual({ok: true, entries})
        await expect(sendMessage({type: 'HISTORY_LIST', mode: 'page', limit: 50, offset: 50}))
            .resolves.toEqual({ok: true, entries})
        expect(mocks.loadHistoryWindow).toHaveBeenCalledWith(50)
        expect(mocks.loadHistoryPage).toHaveBeenCalledWith(50, 50)
    })

    it('removes and clears history through the service-worker boundary', async () => {
        await import('../src/background/serviceWorker')

        await expect(sendMessage({type: 'HISTORY_REMOVE', identityKey: 'history-v4-test'}))
            .resolves.toEqual({ok: true})
        await expect(sendMessage({type: 'HISTORY_CLEAR'})).resolves.toEqual({ok: true})
        expect(mocks.removeHistoryEntry).toHaveBeenCalledWith('history-v4-test')
        expect(mocks.clearHistory).toHaveBeenCalledOnce()
    })

    it('ignores the removed in-page history drawer message', async () => {
        await import('../src/background/serviceWorker')
        const sendResponse = vi.fn()

        const result = messageListeners[0](
            {type: 'OPEN_HISTORY_DRAWER'},
            {},
            sendResponse,
        )

        expect(result).toBeUndefined()
        expect(sendResponse).not.toHaveBeenCalled()
    })

    it('reports analytics as enabled when local AI diagnostics are requested', async () => {
        mocks.loadUnifiedSettings.mockResolvedValue({analytics: true})
        await import('../src/background/serviceWorker')

        const response = await sendMessage({type: 'GET_AI_METRICS'}) as {
            ok: boolean
            metrics: {analyticsEnabled: boolean}
        }
        expect(response).toMatchObject({ok: true, metrics: {analyticsEnabled: true}})
    })

    it('accepts aggregate dashboard metrics and rejects another sender', async () => {
        mocks.loadUnifiedSettings.mockResolvedValue({analytics: true})
        await import('../src/background/serviceWorker')
        const event = {kind: 'providerRequest', task: 'story'}
        const sendResponse = vi.fn()

        messageListeners[0]({type: 'RECORD_AI_METRIC', event}, {url: 'https://example.com/'}, sendResponse)
        expect(sendResponse).toHaveBeenLastCalledWith({ok: false})
        messageListeners[0]({type: 'RECORD_AI_METRIC', event}, {url: 'chrome-extension://test/dashboard.html'}, sendResponse)
        expect(sendResponse).toHaveBeenLastCalledWith({ok: true})
        const response = await sendMessage({type: 'GET_AI_METRICS'}) as {
            ok: boolean
            metrics: {tasks: {story: {providerRequests: number}}}
        }
        expect(response.metrics.tasks.story.providerRequests).toBe(1)
    })
})

describe('lookup cache identity', () => {
    it('produces different keys for different surrounding contexts', async () => {
        const {lookupCacheKey} = await import('../src/lib/lookup-cache')

        const base = {
            word: 'bank',
            sentence: 'I deposited money.',
            context: '',
            targetLang: 'en',
            sourceHint: '',
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            contextShared: true,
            task: 'full' as const,
        }
        const financial = await lookupCacheKey({...base, context: 'financial'})
        const river = await lookupCacheKey({...base, context: 'river'})

        expect(financial).not.toBe(river)
        expect(financial).toMatch(/^lookup:v3:[0-9a-f]{64}$/)
    })

    it('does not collide when fields contain delimiters', async () => {
        const {lookupCacheKey} = await import('../src/lib/lookup-cache')

        const base = {
            targetLang: 'en',
            sourceHint: '',
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            contextShared: true,
            task: 'full' as const,
        }
        const a = await lookupCacheKey({...base, word: 'a|b', sentence: 'c', context: 'ctx'})
        const b = await lookupCacheKey({...base, word: 'a', sentence: 'b|c', context: 'ctx'})

        expect(a).not.toBe(b)
    })

    it('produces different keys when privacy setting changes', async () => {
        const {lookupCacheKey} = await import('../src/lib/lookup-cache')

        const base = {
            word: 'bank',
            sentence: 'I deposited money.',
            context: 'financial',
            targetLang: 'en',
            sourceHint: '',
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            task: 'full' as const,
        }
        const shared = await lookupCacheKey({...base, contextShared: true})
        const private_ = await lookupCacheKey({...base, contextShared: false, sentence: '', context: ''})

        expect(shared).not.toBe(private_)
    })

    it('invalidates lookup entries from before provider text bounding', async () => {
        const stored: Record<string, unknown> = {}
        mocks.storageGet.mockImplementation(async (key: string) => ({ [key]: stored[key] }))
        mocks.storageSet.mockImplementation(async (items: Record<string, unknown>) => {
            Object.assign(stored, items)
        })
        const settings = {
            dailyGoal: 2,
            translationLanguage: 'en',
            apiBaseUrl: 'http://localhost:8000',
            enabled: true,
            sendContext: true,
            learningLanguage: 'nl',
            fastMode: false,
            aiProvider: 'groq',
            aiModel: 'openai/gpt-oss-120b',
            groqApiKey: 'gsk_test',
            providerApiKey: '',
        }
        mocks.loadUnifiedSettings.mockResolvedValue(settings)
        const [{ lookupCacheKey }, { providerCacheIdentity, resolveAIProviderConfig }, { normalizeUnifiedSettings }, versions] = await Promise.all([
            import('../src/lib/lookup-cache'),
            import('../src/lib/ai-policy'),
            import('../src/lib/settings-repository'),
            import('../src/lib/lookup-contract'),
        ])
        const unified = normalizeUnifiedSettings(settings)
        const config = resolveAIProviderConfig(unified, { requireApiKey: false })
        const oldKey = await lookupCacheKey({
            word: 'bank',
            sentence: 'I deposited money.',
            context: '',
            targetLang: 'en',
            sourceHint: '',
            provider: config.provider,
            model: config.model,
            endpointIdentity: providerCacheIdentity(config),
            generationSettings: 'lookup:2048-3072:low',
            contextShared: true,
            task: 'full',
            exampleCount: 5,
        })
        const cachedResult = {
            word: 'bank',
            language: 'en',
            meanings: [{ part_of_speech: 'noun', definition: 'old', source: 'test' }],
            examples: [{ sentence: 'Bank.', translation: 'Bank.' }],
            sense_summary: 'old',
        }
        stored[oldKey] = {
            data: cachedResult,
            cachedAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            targetLang: 'en',
            contractVersion: versions.LOOKUP_CONTRACT_VERSION,
            promptVersion: versions.LOOKUP_PROMPT_VERSION,
        }
        mocks.lookupDirect.mockResolvedValue({ ok: true, data: cachedResult })
        await import('../src/background/serviceWorker')

        const response = await sendMessage({
            type: 'LOOKUP',
            word: 'bank',
            sentence: 'I deposited money.',
            targetLang: 'en',
        }) as { cached: boolean }

        expect(response.cached).toBe(false)
        expect(mocks.lookupDirect).toHaveBeenCalledTimes(1)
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
        // Different contexts produce different cache entries (hashed keys).
        const cacheKeys = Object.keys(stored).filter((k) => k.startsWith('lookup:v3:'))
        expect(cacheKeys).toHaveLength(2)
        expect(stored['vocabuild:lookup-cache-index']).toBeDefined()
    })

    it('isolates more-example cache entries by base lexical sense', async () => {
        const stored: Record<string, unknown> = {}
        mocks.storageGet.mockImplementation(async (key: string) => ({ [key]: stored[key] }))
        mocks.storageSet.mockImplementation(async (items: Record<string, unknown>) => {
            Object.assign(stored, items)
        })
        const baseFor = (definition: string) => ({
            word: 'bank',
            language: 'en',
            senseId: definition,
            lexical: {
                lemma: 'bank', unit: 'bank', unitKind: 'word', partOfSpeech: 'noun',
                definition, equivalents: [definition], candidateId: null,
                provenance: 'ai-generated',
            },
            meanings: [{ part_of_speech: 'noun', definition, source: 'Groq' }],
            examples: [
                { sentence: `${definition} first`, translation: `${definition} first translation` },
                { sentence: `${definition} second`, translation: `${definition} second translation` },
            ],
            sense_summary: definition,
        })
        mocks.lookupMoreExamplesDirect.mockImplementation(async (_payload, base) => ({
            ok: true as const,
            data: Array.from({ length: 3 }, (_, index) => ({
                sentence: `${base.lexical?.definition} extra ${index}`,
                translation: `extra ${index}`,
            })),
        }))
        await import('../src/background/serviceWorker')

        const message = {
            type: 'MORE_EXAMPLES', word: 'bank', sentence: '', context: '', targetLang: 'en',
            sourceLanguage: 'de',
        }
        const sofa = await sendMessage({ ...message, result: baseFor('sofa') }) as {
            ok: boolean
            lexical: { definition: string }
            examples: Array<{ sentence: string }>
        }
        const financial = await sendMessage({ ...message, result: baseFor('financial') }) as {
            ok: boolean
            lexical: { definition: string }
            examples: Array<{ sentence: string }>
        }

        expect(sofa.lexical.definition).toBe('sofa')
        expect(financial.lexical.definition).toBe('financial')
        expect(financial.examples[0]?.sentence).toContain('financial')
        expect(mocks.lookupMoreExamplesDirect).toHaveBeenCalledTimes(2)
        expect(mocks.lookupMoreExamplesDirect.mock.calls[0]?.[0]).toMatchObject({
            sourceLanguageHint: 'de',
        })
    })

    it('strips sentence and context from provider payload when sendContext is false', async () => {
        mocks.loadUnifiedSettings.mockResolvedValue({
            dailyGoal: 2,
            translationLanguage: 'en',
            apiBaseUrl: 'http://localhost:8000',
            enabled: true,
            sendContext: false,
            learningLanguage: 'nl',
        })
        mocks.storageGet.mockResolvedValue({})
        mocks.lookupDirect.mockResolvedValue({
            ok: true,
            data: {
                word: 'bank',
                language: 'en',
                meanings: [],
                examples: [{ sentence: 'Bank.', translation: 'Bank.' }],
                sense_summary: 'test',
            },
        })
        await import('../src/background/serviceWorker')

        await sendMessage({
            type: 'LOOKUP',
            word: 'bank',
            sentence: 'I deposited money.',
            context: 'financial district',
            targetLang: 'en',
        })

        expect(mocks.lookupDirect).toHaveBeenCalledWith({
            word: 'bank',
            sentence: '',
            context: '',
            target_lang: 'en',
            sourceLanguageHint: 'nl',
        })
    })

    it('preserves sentence and context in provider payload when sendContext is true', async () => {
        mocks.loadUnifiedSettings.mockResolvedValue({
            dailyGoal: 2,
            translationLanguage: 'en',
            apiBaseUrl: 'http://localhost:8000',
            enabled: true,
            sendContext: true,
            learningLanguage: 'nl',
        })
        mocks.storageGet.mockResolvedValue({})
        mocks.lookupDirect.mockResolvedValue({
            ok: true,
            data: {
                word: 'bank',
                language: 'en',
                meanings: [],
                examples: [{ sentence: 'Bank.', translation: 'Bank.' }],
                sense_summary: 'test',
            },
        })
        await import('../src/background/serviceWorker')

        await sendMessage({
            type: 'LOOKUP',
            word: 'bank',
            sentence: 'I deposited money.',
            context: 'financial district',
            targetLang: 'en',
        })

        expect(mocks.lookupDirect).toHaveBeenCalledWith({
            word: 'bank',
            sentence: 'I deposited money.',
            context: 'financial district',
            target_lang: 'en',
        })
    })

    it('bounds long lookup text before provider generation', async () => {
        mocks.loadUnifiedSettings.mockResolvedValue({
            dailyGoal: 2,
            translationLanguage: 'en',
            apiBaseUrl: 'http://localhost:8000',
            enabled: true,
            sendContext: true,
            learningLanguage: 'nl',
        })
        mocks.storageGet.mockResolvedValue({})
        mocks.lookupDirect.mockResolvedValue({
            ok: true,
            data: {
                word: 'bank',
                language: 'en',
                meanings: [],
                examples: [{ sentence: 'Bank.', translation: 'Bank.' }],
                sense_summary: 'test',
            },
        })
        await import('../src/background/serviceWorker')
        const sentence = 'This is not a river bank.'
        const context = 'The river bank is not a financial institution.'
        const longSentence = `${'Filler. '.repeat(400)}${sentence} More detail.`
        const longContext = `${'Context filler. '.repeat(400)}${context} Extra detail.`

        await sendMessage({
            type: 'LOOKUP',
            word: 'bank',
            sentence: longSentence,
            context: longContext,
            targetLang: 'en',
        })

        expect(mocks.lookupDirect).toHaveBeenCalledWith(expect.objectContaining({
            sentence,
            context,
        }))
    })

    it('allows word-only lookup messages', async () => {
        mocks.storageGet.mockResolvedValue({})
        mocks.lookupDirect.mockResolvedValue({
            ok: true,
            data: {
                word: 'bank',
                language: 'en',
                meanings: [],
                examples: [{ sentence: 'Bank.', translation: 'Bank.' }],
                sense_summary: 'test',
            },
        })
        await import('../src/background/serviceWorker')

        const response = await sendMessage({
            type: 'LOOKUP',
            word: 'bank',
            targetLang: 'en',
        })

        expect(response).toMatchObject({ ok: true })
        expect(mocks.lookupDirect).toHaveBeenCalled()
    })

    it('routes lookups directly without backend activity', async () => {
        const data = {
            word: 'bank', language: 'en', meanings: [],
            examples: [{sentence: 'Bank.', translation: 'Bank.'}],
            sense_summary: 'test',
        }
        mocks.lookupDirect.mockResolvedValue({ok: true, data})
        // Keep the old path successful so this test fails on the missing
        // direct-provider assertion rather than on an unrelated error.
        mocks.lookupWord.mockResolvedValue({ok: true, data})
        await import('../src/background/serviceWorker')

        await sendMessage({type: 'LOOKUP', word: 'bank', sentence: '', context: '', targetLang: 'en'})

        expect(mocks.lookupDirect).toHaveBeenCalledWith(
            expect.objectContaining({word: 'bank', target_lang: 'en'}),
        )
        expect(mocks.lookupWord).not.toHaveBeenCalled()
        expect(mocks.checkHealth).not.toHaveBeenCalled()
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
                'lookup:v3:expired': { expiresAt: Date.now() - 1000, lastAccessedAt: 1, bytes: 10 },
                'lookup:v3:fresh': { expiresAt: Date.now() + 60_000, lastAccessedAt: 2, bytes: 10 },
            },
            'vocabuild:settings': { targetLang: 'en' },
        }
        mocks.storageGet.mockImplementation(async (key: string | null) => {
            if (key === null) return stored
            return { [key]: stored[key] }
        })
        const removeSpy = vi.spyOn(chrome.storage.local, 'remove').mockResolvedValue(undefined)

        const { pruneExpiredLookupCache } = await import('../src/lib/lookup-cache')
        await pruneExpiredLookupCache()

        expect(removeSpy).toHaveBeenCalledWith(['lookup:v3:expired'])
        expect(stored['vocabuild:settings']).toEqual({ targetLang: 'en' })
    })
})
