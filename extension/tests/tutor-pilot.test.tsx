import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TutorPage } from '../src/dashboard/pages/tutor';
import type { Word } from '../src/lib/vocab-data';

const words = ['apple', 'bread', 'coffee'].map((term, index) => ({
  id: term, term, translation: `${term} meaning`, partOfSpeech: 'noun', example: '',
  status: 'learning', strength: index, dueInDays: 0, lapses: 0, source: 'Test',
  tags: ['en'], language: 'en',
})) as Word[];

afterEach(() => { cleanup(); window.localStorage.clear(); vi.unstubAllGlobals(); });

describe('practice pilot', () => {
  it('keeps local practice explicit and starts AI only after choosing roleplay', async () => {
    vi.stubGlobal('chrome', undefined);
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TutorPage words={words} language="en" />
    </SWRConfig>);
    const user = userEvent.setup();
    expect(screen.getByText(/Local exact word matching only/)).toBeInTheDocument();
    const fields = screen.getAllByRole('textbox');
    for (let index = 0; index < words.length; index++) {
      await user.type(fields[index]!, `I like ${words[index]!.term}.`);
    }
    await user.click(screen.getByRole('button', { name: 'Complete practice' }));
    expect(await screen.findByText(/local 1 · AI roleplay 0/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'AI roleplay' }));
    expect(screen.getByRole('button', { name: 'Start AI roleplay' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start AI roleplay' }));
    expect(screen.getByText(/Turn 1 of 3/)).toBeInTheDocument();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });
});
