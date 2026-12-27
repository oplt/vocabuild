import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WordCard } from '../src/components/WordCard';
import type { LookupResult } from '../src/lib/types';

const mocks = vi.hoisted(() => ({ loadUnifiedSettings: vi.fn() }));

vi.mock('../src/lib/settings-repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/settings-repository')>(),
  loadUnifiedSettings: mocks.loadUnifiedSettings,
}));

const data: LookupResult = {
  word: 'gaan',
  language: 'nl',
  lexical: {
    lemma: 'gaan',
    unit: 'gaan',
    unitKind: 'word',
    partOfSpeech: 'verb',
    definition: 'AI explanation',
    equivalents: ['AI gloss'],
    candidateId: null,
    provenance: 'ai-generated',
  },
  meanings: [
    {
      part_of_speech: 'verb',
      definition: 'Dictionary meaning',
      definition_language: 'en',
      source: 'wiktionary',
    },
  ],
  examples: [],
};

describe('WordCard dictionary gloss', () => {
  beforeEach(() => {
    mocks.loadUnifiedSettings.mockResolvedValue({
      pronunciationRate: 1,
      pronunciationAutoPlay: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('keeps the dictionary definition at the top without a duplicate details section', async () => {
    render(
      <WordCard
        data={data}
        targetLang="en"
        cached={false}
        onClose={vi.fn()}
        maxHeight={500}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const meaning = screen.getByLabelText('Meaning in context');
    expect(within(meaning).getByText('Dictionary meaning')).toBeInTheDocument();
    expect(within(meaning).queryByText('AI gloss')).not.toBeInTheDocument();
    expect(within(meaning).getByText('Wiktionary')).toBeInTheDocument();
    expect(
      within(meaning).getByTitle('Taken from a dictionary source.'),
    ).toBeInTheDocument();
    const definition = within(meaning).getByText('Dictionary meaning');
    const sourceTag = within(meaning).getByText('Wiktionary');
    expect(definition.parentElement).toBe(sourceTag.parentElement);

    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    expect(screen.queryByLabelText('Dictionary meanings')).not.toBeInTheDocument();
    expect(screen.queryByText('Dictionary definitions')).not.toBeInTheDocument();
  });

  it('uses the grouped definition at the top instead of the gloss', async () => {
    render(
      <WordCard
        data={{
          ...data,
          meanings: [
            {
              ...data.meanings[0],
              definition: 'Grouped definition',
              source: 'AI',
            },
          ],
        }}
        targetLang="en"
        cached={false}
        onClose={vi.fn()}
        maxHeight={500}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const meaning = screen.getByLabelText('Meaning in context');
    expect(within(meaning).getByText('Grouped definition')).toBeInTheDocument();
    expect(within(meaning).queryByText('AI gloss')).not.toBeInTheDocument();
    expect(
      within(meaning).getByTitle('Taken from a dictionary source.'),
    ).toBeInTheDocument();
  });
});
