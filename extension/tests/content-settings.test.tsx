import {act, waitFor} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const mocks = vi.hoisted(() => ({
    loadUnifiedSettings: vi.fn(),
    captureSelection: vi.fn(),
}))

vi.mock('../src/lib/settings-repository', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/lib/settings-repository')>()
    return {
        ...actual,
        loadUnifiedSettings: mocks.loadUnifiedSettings,
        isHostExcluded: vi.fn(() => false),
    }
})

vi.mock('../src/content/selection', () => ({
    captureSelection: mocks.captureSelection,
    getAnchorFromRange: vi.fn(),
    isEditableTarget: vi.fn(() => false),
}))

type StorageListener = (
    changes: Record<string, {newValue?: unknown}>,
    areaName: string,
) => void

const storageListeners: StorageListener[] = []

function disabledSettings() {
    return {enabled: false, excludedDomains: []}
}

function mockSelection() {
    const range = {cloneRange: vi.fn(() => range)} as unknown as Range
    vi.spyOn(window, 'getSelection').mockReturnValue({
        rangeCount: 1,
        getRangeAt: vi.fn(() => range),
    } as unknown as Selection)
    mocks.captureSelection.mockReturnValue({
        word: 'word',
        sentence: 'A word in a sentence.',
        context: '',
        anchor: {top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10},
    })
}

beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
    storageListeners.length = 0
    mocks.loadUnifiedSettings.mockReset()
    mocks.captureSelection.mockReset()
    vi.stubGlobal('chrome', {
        storage: {
            onChanged: {
                addListener: vi.fn((listener: StorageListener) => storageListeners.push(listener)),
                removeListener: vi.fn(),
            },
        },
    })
    mockSelection()
})

afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__vocabuildContentScriptMounted__
    document.querySelectorAll('vocabuild-root, vocabuild-history-root').forEach((node) => node.remove())
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('content-script settings lifecycle', () => {
    it('retries a failed initial settings load on the next selection', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        mocks.loadUnifiedSettings
            .mockRejectedValueOnce(new Error('storage unavailable'))
            .mockResolvedValue(disabledSettings())
        const {mountContentScript, lookupSelection} = await import('../src/content/ContentScript')

        mountContentScript()
        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(1))

        lookupSelection()

        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(2))
    })

    it('queues a fresh read after an in-flight settings load', async () => {
        let resolveFirst: ((value: ReturnType<typeof disabledSettings>) => void) | undefined
        mocks.loadUnifiedSettings
            .mockImplementationOnce(
                () =>
                    new Promise<ReturnType<typeof disabledSettings>>((resolve) => {
                        resolveFirst = resolve
                    }),
            )
            .mockResolvedValue(disabledSettings())
        const {mountContentScript} = await import('../src/content/ContentScript')

        mountContentScript()
        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(1))
        act(() => {
            for (const listener of storageListeners) {
                listener({'vocabuild:settings': {newValue: disabledSettings()}}, 'local')
            }
        })
        expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(1)

        resolveFirst?.(disabledSettings())

        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(2))
    })

    it('invalidates cached settings when unified local settings change', async () => {
        mocks.loadUnifiedSettings.mockResolvedValue(disabledSettings())
        const {mountContentScript, lookupSelection} = await import('../src/content/ContentScript')

        mountContentScript()
        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(1))
        lookupSelection()
        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(2))

        act(() => {
            for (const listener of storageListeners) {
                listener({'vocabuild:settings': {newValue: disabledSettings()}}, 'local')
            }
        })

        await waitFor(() => expect(mocks.loadUnifiedSettings).toHaveBeenCalledTimes(3))
    })
})
