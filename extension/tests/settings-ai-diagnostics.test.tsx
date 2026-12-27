import '@testing-library/jest-dom/vitest';

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingsPage } from '../src/dashboard/pages/settings';
import { aiMetrics } from '../src/lib/ai-metrics';
import { DEFAULT_UNIFIED_SETTINGS } from '../src/lib/settings-repository';

function renderSettings(analytics: boolean) {
  const onSave = vi.fn(async () => undefined);
  render(<SettingsPage
    settings={{ ...DEFAULT_UNIFIED_SETTINGS, analytics }}
    onSave={onSave}
    onResetVocabulary={vi.fn(async () => undefined)}
    onResetAllLearningData={vi.fn(async () => undefined)}
    onLoadDemoVocabulary={vi.fn(async () => undefined)}
  />);
  return onSave;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  aiMetrics.reset();
});

describe('Settings AI diagnostics', () => {
  it('requires the saved opt-in before exposing diagnostics', async () => {
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const onSave = renderSettings(false);
    await userEvent.setup().click(screen.getByRole('tab', { name: 'AI providers & credentials' }));

    expect(screen.getByRole('switch', { name: 'Enable local AI diagnostics' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load diagnostics' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('switch', { name: 'Enable local AI diagnostics' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save settings' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ analytics: true }));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('loads aggregate counts on demand', async () => {
    aiMetrics.recordProviderRequest('lookup');
    aiMetrics.recordRequest({ task: 'lookup', success: true, totalLatencyMs: 42,
      usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 4 } });
    const sendMessage = vi.fn(async () => ({ ok: true, metrics: aiMetrics.snapshot() }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    renderSettings(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'AI providers & credentials' }));
    expect(sendMessage).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Load diagnostics' }));

    expect(await screen.findByText(/Provider calls: 1/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Provider usage by task' })).toBeInTheDocument();
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: 'GET_AI_METRICS' });
  });
});
