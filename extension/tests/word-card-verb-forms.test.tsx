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

const tenses = ['present', 'past', 'present perfect', 'past perfect', 'future'];
const data: LookupResult = {
  word: 'gaan',
  language: 'nl',
  lexical: {
    lemma: 'gaan',
    unit: 'gaan',
    unitKind: 'word',
    partOfSpeech: 'verb',
    definition: 'to go',
    equivalents: ['to go'],
    candidateId: null,
    provenance: 'ai-generated',
  },
  meanings: [{ part_of_speech: 'verb', definition: 'to go', source: 'AI' }],
  examples: tenses.map((tense, index) => ({
    sentence: `Dutch example ${index + 1}.`,
    translation: `English example ${index + 1}.`,
    tense,
  })),
  entry: {
    part_of_speech: 'verb',
    cefr: 'A2',
    mood: '',
    transitivity: '',
    register: '',
    definition: 'to go',
    equivalents: ['to go'],
    conjugation: [],
    verb_forms: [
      { label: 'present', form: 'ga' },
      { label: 'past', form: 'ging' },
      { label: 'present perfect', form: 'is gegaan' },
      { label: 'past perfect', form: 'was gegaan' },
    ],
    collocations: [],
    synonyms: [],
  },
};

function renderCard(value: LookupResult = data) {
  return render(
    <WordCard
      data={value}
      targetLang="en"
      cached={false}
      onClose={vi.fn()}
      maxHeight={500}
    />,
  );
}

async function flushSettings() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  mocks.loadUnifiedSettings.mockResolvedValue({
    pronunciationRate: 1,
    pronunciationAutoPlay: false,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('WordCard verb tense details', () => {
  it('shows verb forms under More details and a tense caption on every example', async () => {
    renderCard();
    await flushSettings();

    const firstExample = screen.getByLabelText('Example sentence');
    expect(within(firstExample).getByText('present')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    const forms = await screen.findByLabelText('Verb forms');
    expect(within(forms).getByText('present:')).toBeInTheDocument();
    expect(within(forms).getByText('ga')).toBeInTheDocument();
    expect(within(forms).getByText('past perfect:')).toBeInTheDocument();
    expect(within(forms).getByText('was gegaan')).toBeInTheDocument();

    const moreExamples = await screen.findByLabelText('More examples');
    for (const tense of tenses.slice(1)) {
      expect(within(moreExamples).getByText(tense)).toBeInTheDocument();
    }
  });

  it('shows verb forms when lexical data is missing', async () => {
    renderCard({ ...data, lexical: undefined, meanings: [] });
    await flushSettings();

    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    const forms = await screen.findByLabelText('Verb forms');
    expect(within(forms).getByText('present:')).toBeInTheDocument();
    expect(within(forms).getByText('ga')).toBeInTheDocument();
  });

  it('does not add verb-form UI to a non-verb card', async () => {
    const nonVerb: LookupResult = {
      ...data,
      lexical: { ...data.lexical!, partOfSpeech: 'noun' },
      entry: { ...data.entry!, part_of_speech: 'noun', verb_forms: undefined },
      examples: data.examples.map(({ tense: _tense, ...example }) => example),
    };
    renderCard(nonVerb);
    await flushSettings();

    expect(screen.queryByLabelText('Verb forms')).not.toBeInTheDocument();
    expect(screen.queryByText('present perfect')).not.toBeInTheDocument();
  });

  it('places sound and copy actions on the primary sentence row', async () => {
    renderCard();
    await flushSettings();

    const example = screen.getByLabelText('Example sentence');
    const source = within(example).getByText('Dutch example 1.');
    const translation = within(example).getByText('English example 1.');
    const listen = within(example).getByRole('button', {
      name: 'Listen to this example',
    });
    const copy = within(example).getByRole('button', { name: 'Copy sentence' });
    const sourceRow = source.closest('p')?.parentElement;

    expect(listen.parentElement).toBe(sourceRow);
    expect(copy.parentElement).toBe(sourceRow);
    expect(translation.parentElement).not.toBe(sourceRow);
  });

  it('moves the content disclaimer into a top-right tooltip', async () => {
    const { container } = renderCard();
    await flushSettings();

    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    const disclaimer =
      'Examples and explanations are AI-generated and may contain mistakes. Dictionary definitions are quoted from their source.';
    expect(screen.queryByText(disclaimer)).not.toBeInTheDocument();

    const tooltipButton = screen.getByRole('button', {
      name: 'Content disclaimer',
    });
    fireEvent.mouseOver(tooltipButton);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(disclaimer);
    expect(within(container).getByRole('tooltip')).toBeInTheDocument();
  });
});
