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
  it('shows small verb forms under Meaning and a tense caption on every example', async () => {
    renderCard();
    await flushSettings();

    const meaning = screen.getByLabelText('Meaning in context');
    const forms = within(meaning).getByLabelText('Verb forms');
    expect(within(forms).getByText('present:')).toBeInTheDocument();
    expect(within(forms).getByText('ga')).toBeInTheDocument();
    expect(within(forms).getByText('past perfect:')).toBeInTheDocument();
    expect(within(forms).getByText('was gegaan')).toBeInTheDocument();

    const firstExample = screen.getByLabelText('Example sentence');
    expect(within(firstExample).getByText('present')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Explore' }));
    const moreExamples = await screen.findByLabelText('More examples');
    for (const tense of tenses.slice(1)) {
      expect(within(moreExamples).getByText(tense)).toBeInTheDocument();
    }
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
});
