import '@testing-library/jest-dom/vitest'

import {act, cleanup, renderHook, waitFor} from '@testing-library/react'
import type {ReactNode} from 'react'
import {SWRConfig} from 'swr'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {useExtensionStorage} from '../hooks/use-extension-storage'
import {extensionStorage} from '../src/lib/extension-storage'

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

beforeEach(() => {
    window.localStorage.clear()
    vi.stubGlobal('chrome', undefined)
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('useExtensionStorage', () => {
    it('preserves a stored null through reads and functional updates', async () => {
        window.localStorage.setItem('vocabuild:nullable', 'null')
        const {result} = renderHook(
            () => useExtensionStorage<string | null>('nullable', 'fallback'),
            {wrapper: createWrapper()},
        )

        await waitFor(() => expect(result.current[0]).toBeNull())

        await act(async () => {
            await result.current[1]((previous) => {
                expect(previous).toBeNull()
                return 'updated'
            })
        })

        expect(window.localStorage.getItem('vocabuild:nullable')).toBe('"updated"')
        expect(result.current[0]).toBe('updated')
    })

    it('applies functional updates to the latest persisted value', async () => {
        window.localStorage.setItem('vocabuild:latest', '"persisted"')
        const {result} = renderHook(
            () => useExtensionStorage('latest', 'fallback'),
            {wrapper: createWrapper()},
        )
        await waitFor(() => expect(result.current[0]).toBe('persisted'))

        // Simulate another tab writing without delivering a storage event to
        // this hook's SWR cache.
        window.localStorage.setItem('vocabuild:latest', '"other-tab"')
        await act(async () => {
            await result.current[1]((previous) => {
                expect(previous).toBe('other-tab')
                return 'next'
            })
        })

        expect(window.localStorage.getItem('vocabuild:latest')).toBe('"next"')
    })

    it('aborts a write when the latest read fails', async () => {
        window.localStorage.setItem('vocabuild:guarded', '"persisted"')
        const {result} = renderHook(
            () => useExtensionStorage('guarded', 'fallback'),
            {wrapper: createWrapper()},
        )
        await waitFor(() => expect(result.current[0]).toBe('persisted'))
        const failure = new Error('latest read failed')
        vi.spyOn(extensionStorage, 'get').mockRejectedValue(failure)
        const setSpy = vi.spyOn(extensionStorage, 'set')

        await act(async () => {
            await expect(result.current[1]('replacement')).rejects.toBe(failure)
        })

        expect(setSpy).not.toHaveBeenCalled()
        expect(window.localStorage.getItem('vocabuild:guarded')).toBe('"persisted"')
    })

    it('exposes storage read errors instead of silently returning only a fallback', async () => {
        const failure = new Error('storage unavailable')
        vi.spyOn(extensionStorage, 'get').mockRejectedValue(failure)
        const {result} = renderHook(
            () => useExtensionStorage('broken', 'fallback'),
            {wrapper: createWrapper()},
        )

        await waitFor(() => {
            expect((result.current as unknown as unknown[])[3]).toBe(failure)
        })
        expect(result.current[0]).toBe('fallback')
    })

    it('keeps an inline fallback reference stable across rerenders', async () => {
        const {result, rerender} = renderHook(
            () => useExtensionStorage<string[]>('stable-fallback', []),
            {wrapper: createWrapper()},
        )
        await waitFor(() => expect(result.current[2]).toBe(false))
        const initialFallback = result.current[0]

        await act(async () => {
            rerender()
            await Promise.resolve()
        })

        expect(result.current[0]).toBe(initialFallback)
    })
})
