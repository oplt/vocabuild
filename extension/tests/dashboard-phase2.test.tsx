import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OverviewPage } from '../src/dashboard/pages/overview';
import { ExercisesPage } from '../src/dashboard/pages/exercises';
import type { Word } from '../src/lib/vocab-data';

const evaluateWritingMock = vi.fn();

vi.mock('../src/lib/writing-feedback', () => ({
  evaluateWriting: (...args: unknown[]) => evaluateWritingMock(...args),
}));

const sampleWords: Word[] = [
  {
    id: 'w1',
    term: 'casa',
    translation: 'house',
    partOfSpeech: 'noun',
    example: 'Mi casa es grande.',
    status: 'learning',
    strength: 1,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['es'],
    language: 'es',
    senseId: 'casa-1',
  },
  {
    id: 'w2',
    term: 'libro',
    translation: 'book',
    partOfSpeech: 'noun',
    example: 'Leo un libro.',
    status: 'learning',
    strength: 2,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['es'],
    language: 'es',
  },
  {
    id: 'w3',
    term: 'camino',
    translation: 'road',
    partOfSpeech: 'noun',
    example: 'El camino es largo.',
    status: 'new',
    strength: 3,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['es'],
    language: 'es',
  },
  {
    id: 'w4',
    term: 'puerta',
    translation: 'door',
    partOfSpeech: 'noun',
    example: 'Abre la puerta.',
    status: 'learning',
    strength: 4,
    dueInDays: 1,
    lapses: 0,
    source: 'Test',
    tags: ['es'],
    language: 'es',
  },
  {
    id: 'w_nl',
    term: 'fiets',
    translation: 'bicycle',
    partOfSpeech: 'noun',
    example: '',
    status: 'learning',
    strength: 0,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['nl'],
    language: 'nl',
  },
];

function renderWithSWR(ui: React.ReactElement) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {ui}
    </SWRConfig>,
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  evaluateWritingMock.mockReset();
  vi.unstubAllGlobals();
});

describe('OverviewPage Phase 2', () => {
  it('shows Review, Read (story presence), and Use action cards before the chart', async () => {
    const onNavigate = vi.fn();
    const { container } = renderWithSWR(
      <OverviewPage words={sampleWords} hasTodayStory={true} onNavigate={onNavigate} />,
    );
    const user = userEvent.setup();

    expect(screen.getByText('Review')).toBeInTheDocument();
    expect(screen.getByText('Read')).toBeInTheDocument();
    expect(screen.getByText('Use')).toBeInTheDocument();
    expect(screen.getByText("Read today's story")).toBeInTheDocument();

    const actionsSection = screen.getByRole('region', { name: 'Primary actions' });
    const chartHeading = screen.getByText('Vocabulary growth');
    expect(
      actionsSection.compareDocumentPosition(chartHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Start review/ }));
    expect(onNavigate).toHaveBeenCalledWith('review');

    await user.click(screen.getByRole('button', { name: /Open story/ }));
    expect(onNavigate).toHaveBeenCalledWith('story');

    await user.click(screen.getByRole('button', { name: /Use words/ }));
    expect(onNavigate).toHaveBeenCalledWith('exercises');

    expect(container.textContent).not.toContain('Open Saved Reads pilot');
  });

  it('reports when no story has been generated today', () => {
    renderWithSWR(
      <OverviewPage words={sampleWords} hasTodayStory={false} onNavigate={vi.fn()} />,
    );
    expect(screen.getByText("Create today's story")).toBeInTheDocument();
    expect(screen.getByText('No story generated yet for today')).toBeInTheDocument();
  });
});

describe('ExercisesPage Use 3 words', () => {
  it('selects 3 words for the active language, checks locally, calls AI per click, and resets cleanly', async () => {
    vi.stubGlobal('chrome', undefined);
    evaluateWritingMock.mockResolvedValueOnce({
      source: 'ai',
      verdict: 'correct',
      feedback: 'Natural Spanish sentence.',
      correctedSentence: 'Mi casa tiene un jardín.',
      suggestions: [],
      targetWordUsed: true,
    });
    evaluateWritingMock.mockResolvedValueOnce({
      source: 'local',
      verdict: 'partial',
      feedback: 'Basic checks passed (local check only).',
      correctedSentence: 'El libro es bueno.',
      suggestions: [],
      targetWordUsed: true,
      note: 'AI feedback is unavailable right now.',
    });

    renderWithSWR(<ExercisesPage words={sampleWords} targetLanguage="es" />);
    const user = userEvent.setup();

    expect(screen.getByLabelText(/casa \(house\)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/libro \(book\)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/camino \(road\)/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/fiets/)).not.toBeInTheDocument();

    const casaInput = screen.getByLabelText(/casa \(house\)/);
    await user.type(casaInput, 'Mi casa tiene un jardín.');
    await user.click(screen.getByRole('button', { name: 'Check sentences' }));
    expect(screen.getByText(/Local word check: 1 of 3 target words found\./)).toBeInTheDocument();
    expect(evaluateWritingMock).not.toHaveBeenCalled();

    const aiButtons = screen.getAllByRole('button', { name: 'Get AI feedback' });
    await user.click(aiButtons[0]!);
    expect(evaluateWritingMock).toHaveBeenCalledTimes(1);
    expect(evaluateWritingMock).toHaveBeenCalledWith({
      sentence: 'Mi casa tiene un jardín.',
      term: 'casa',
      meaning: 'house',
      language: 'es',
      senseId: 'casa-1',
    });
    expect(await screen.findByText('AI feedback')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/libro \(book\)/), 'El libro es bueno.');
    await user.click(aiButtons[1]!);
    expect(await screen.findByText('Local check')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New 3 words' }));
    expect(screen.getByLabelText(/puerta \(door\)/)).toBeInTheDocument();
    expect(screen.queryByText('AI feedback')).not.toBeInTheDocument();
    expect(screen.queryByText('Local check')).not.toBeInTheDocument();
  });
});
