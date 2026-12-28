import '@testing-library/jest-dom/vitest'

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SettingsPage } from '../src/dashboard/pages/settings'
import { DEFAULT_UNIFIED_SETTINGS } from '../src/lib/settings-repository'

const tabLabels = [
  'Learning',
  'AI providers & credentials',
  'Pronunciation & FSRS scheduler',
  'Website exclusions & privacy',
  'Stored data',
] as const

function renderSettings() {
  return render(
    <SettingsPage
      settings={{ ...DEFAULT_UNIFIED_SETTINGS }}
      onSave={vi.fn()}
      onResetVocabulary={vi.fn()}
      onResetAllLearningData={vi.fn()}
      onLoadDemoVocabulary={vi.fn()}
    />,
  )
}

afterEach(() => {
  cleanup()
})

describe('SettingsPage tabs', () => {
  it('shows the five settings sections as tabs and switches between their panels', async () => {
    const user = userEvent.setup()
    renderSettings()

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(tabLabels)
    expect(screen.getByRole('tab', { name: tabLabels[0] })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('combobox', { name: /Learning language/ })).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: tabLabels[1] }))

    expect(screen.getByRole('tab', { name: tabLabels[1] })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('combobox', { name: /^Provider/ })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /Learning language/ })).not.toBeInTheDocument()
  })

  it('supports arrow-key navigation and keeps unsaved edits when switching tabs', async () => {
    const user = userEvent.setup()
    renderSettings()

    const learningTab = screen.getByRole('tab', { name: tabLabels[0] })
    learningTab.focus()
    await user.keyboard('{ArrowRight}')

    const providerTab = screen.getByRole('tab', { name: tabLabels[1] })
    expect(providerTab).toHaveFocus()
    expect(providerTab).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: tabLabels[0] }))
    await user.selectOptions(screen.getByRole('combobox', { name: /Learning language/ }), 'de')
    await user.click(providerTab)
    await user.click(learningTab)

    expect(screen.getByRole('combobox', { name: /Learning language/ })).toHaveValue('de')
  })

  it('shows local storage behavior as read-only info instead of an ineffective toggle', async () => {
    const user = userEvent.setup()
    renderSettings()

    await user.click(screen.getByRole('tab', { name: 'Website exclusions & privacy' }))

    expect(screen.getByText('Data stays on this device')).toBeInTheDocument()
    expect(screen.getByText('Always on')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /Keep data on this device/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Keep data on this device/i })).not.toBeInTheDocument()
  })
})
