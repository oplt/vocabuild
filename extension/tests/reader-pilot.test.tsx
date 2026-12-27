import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderPage } from '../src/dashboard/pages/reader';
import { READ_DRAFT_KEY, SAVED_READS_KEY, validSavedReads } from '../src/lib/saved-reads';

const draft = { title: 'A readable article', url: 'https://example.com/read',
  text: 'This is a full paragraph with useful vocabulary and enough detail to read. '.repeat(3) };

beforeEach(() => {
  vi.stubGlobal('chrome', undefined);
  window.localStorage.clear();
  window.localStorage.setItem(`vocabuild:${READ_DRAFT_KEY}`, JSON.stringify(draft));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Saved Reads preview', () => {
  it('lets the learner edit a captured page before saving and mark it read', async () => {
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ReaderPage words={[]} targetLang="en" onAdd={vi.fn()} />
    </SWRConfig>);
    const user = userEvent.setup();
    const title = await screen.findByRole('textbox', { name: 'Title' });
    await user.clear(title);
    await user.type(title, 'Edited article');
    await user.click(screen.getByRole('button', { name: 'Save reading' }));
    expect(await screen.findByText('Edited article', { selector: 'span' })).toBeInTheDocument();
    const reads = validSavedReads(JSON.parse(window.localStorage.getItem(`vocabuild:${SAVED_READS_KEY}`) ?? '[]'));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.title).toBe('Edited article');
    await user.click(screen.getByRole('button', { name: 'Mark read' }));
    expect(await screen.findByText('Pilot: 1 readings completed · 0 words saved.')).toBeInTheDocument();
  });
});
