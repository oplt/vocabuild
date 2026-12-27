import '@testing-library/jest-dom/vitest'

import {cleanup, render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {Popup} from '../src/popup/Popup'
import type {LocalBackup} from '../src/lib/vocab-storage'

const mocks = vi.hoisted(() => ({
    loadSettings: vi.fn(),
    createBackup: vi.fn(),
    downloadBackup: vi.fn(),
    mergeBackups: vi.fn(),
}))

vi.mock('../src/lib/settings', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/lib/settings')>(),
    loadSettings: mocks.loadSettings,
}))

vi.mock('../src/lib/vocab-storage', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/lib/vocab-storage')>(),
    createLocalBackup: mocks.createBackup,
    mergeLocalBackups: mocks.mergeBackups,
}))

vi.mock('../src/lib/backup', () => ({
    downloadLocalBackup: mocks.downloadBackup,
}))

const backup: LocalBackup = {
    format: 'vocabuild-backup',
    version: 1,
    createdAt: '2026-01-02T03:04:05.000Z',
    data: {words: [], reviews: [], daily: [], history: [], senses: [], meta: []},
}

beforeEach(() => {
    mocks.loadSettings.mockResolvedValue({targetLang: 'en', enabled: true})
    mocks.createBackup.mockReset().mockResolvedValue(backup)
    mocks.downloadBackup.mockReset()
    mocks.mergeBackups.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('chrome', {
        runtime: {
            getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
            sendMessage: vi.fn(async () => ({ok: false})),
        },
        tabs: {create: vi.fn(async () => ({}))},
    })
})

afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
})

describe('popup local backup', () => {
    it('creates and downloads a backup from the popup button', async () => {
        const user = userEvent.setup()
        render(<Popup />)

        await user.click(await screen.findByRole('button', {name: 'Download backup'}))

        await waitFor(() => expect(mocks.createBackup).toHaveBeenCalledOnce())
        expect(mocks.downloadBackup).toHaveBeenCalledWith(backup)
        expect(await screen.findByText('Backup download started.')).toBeInTheDocument()
    })

    it('shows an error when the backup cannot be created', async () => {
        const user = userEvent.setup()
        mocks.createBackup.mockRejectedValue(new Error('storage unavailable'))
        render(<Popup />)

        await user.click(await screen.findByRole('button', {name: 'Download backup'}))

        expect(await screen.findByText('Could not create backup. Try again.')).toBeInTheDocument()
        expect(mocks.downloadBackup).not.toHaveBeenCalled()
    })

    it('uploads and merges multiple selected backup files', async () => {
        const user = userEvent.setup()
        render(<Popup />)

        expect(await screen.findByRole('button', {name: 'Upload backup'})).toBeInTheDocument()
        const input = await screen.findByLabelText('Backup files') as HTMLInputElement
        expect(input).toHaveAttribute('multiple')
        const secondBackup = {...backup, createdAt: '2026-01-03T03:04:05.000Z'}
        await user.upload(input, [
            new File([JSON.stringify(backup)], 'first.json', {type: 'application/json'}),
            new File([JSON.stringify(secondBackup)], 'second.json', {type: 'application/json'}),
        ])

        await waitFor(() => expect(mocks.mergeBackups).toHaveBeenCalledWith([backup, secondBackup]))
        expect(await screen.findByText('Merged 2 backup files.')).toBeInTheDocument()
    })

    it('rejects malformed JSON without calling the merge', async () => {
        const user = userEvent.setup()
        render(<Popup />)

        const input = await screen.findByLabelText('Backup files') as HTMLInputElement
        await user.upload(input, [new File(['not json'], 'broken.json', {type: 'application/json'})])

        expect(await screen.findByText('Could not read broken.json as JSON.')).toBeInTheDocument()
        expect(mocks.mergeBackups).not.toHaveBeenCalled()
    })
})
