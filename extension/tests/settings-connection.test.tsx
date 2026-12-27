import '@testing-library/jest-dom/vitest'

import {cleanup, render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {afterEach, describe, expect, it, vi} from 'vitest'

import {SettingsPage} from '../src/dashboard/pages/settings'
import {DEFAULT_UNIFIED_SETTINGS} from '../src/lib/settings-repository'

function renderSettings(onSave: ReturnType<typeof vi.fn>) {
  render(
    <SettingsPage
      settings={{
        ...DEFAULT_UNIFIED_SETTINGS,
        aiProvider: 'local', aiModel: 'llama3.2', providerBaseUrl: 'http://127.0.0.1:11434/v1',
        providerApiKey: 'hosted-secret', localApiKey: '',
      }}
      onSave={onSave}
      onResetVocabulary={vi.fn()}
      onResetAllLearningData={vi.fn()}
      onLoadDemoVocabulary={vi.fn()}
    />,
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('settings provider connection test', () => {
  it('saves the local provider before testing its chat route', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn(async () => undefined)
    const sendMessage = vi.fn(async () => ({
      ok: true, generationValidated: true,
      message: 'Selected model answered a test prompt.',
    }))
    vi.stubGlobal('chrome', {runtime: {sendMessage}})
    renderSettings(onSave)

    await user.click(screen.getByRole('tab', {name: 'AI providers & credentials'}))
    expect(screen.getByLabelText('Local endpoint API key (optional)')).toHaveValue('')
    await user.clear(screen.getByRole('textbox', {name: 'Model identifier'}))
    await user.type(screen.getByRole('textbox', {name: 'Model identifier'}), 'llama3.2:latest')
    await user.click(screen.getByRole('button', {name: 'Save and test connection'}))

    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({type: 'TEST_CONNECTION'}))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      aiProvider: 'local', aiModel: 'llama3.2:latest', providerBaseUrl: 'http://127.0.0.1:11434/v1',
      providerApiKey: 'hosted-secret', localApiKey: '',
    }))
    expect(screen.getByText('Selected model answered a test prompt.')).toBeInTheDocument()
  })

  it('does not test an endpoint when saving settings fails', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn(async () => { throw new Error('storage unavailable') })
    const sendMessage = vi.fn()
    vi.stubGlobal('chrome', {runtime: {sendMessage}})
    renderSettings(onSave)

    await user.click(screen.getByRole('tab', {name: 'AI providers & credentials'}))
    await user.click(screen.getByRole('button', {name: 'Save and test connection'}))

    expect(await screen.findByRole('alert')).toHaveTextContent('Connection was not tested')
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('shows a provider error without exposing credentials', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('chrome', {runtime: {sendMessage: vi.fn(async () => ({
      ok: false, error: {code: 'provider_unreachable', message: 'Could not reach the provider.'},
    }))}})
    renderSettings(vi.fn(async () => undefined))

    await user.click(screen.getByRole('tab', {name: 'AI providers & credentials'}))
    await user.click(screen.getByRole('button', {name: 'Save and test connection'}))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the provider.')
  })
})
