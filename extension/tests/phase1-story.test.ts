import {
  generateDailyStory,
  getStoryStorageKey,
  selectDueVocabulary,
} from '../src/lib/story-generator';
import type { Word } from '../src/lib/vocab-data';
import type { GeneratedStory } from '../src/lib/story-generator';

const fetchMock = vi.fn<typeof fetch>();

function word(id: string, overrides: Partial<Word> = {}): Word {
  return {
    id,
    term: id,
    translation: `${id} translation`,
    partOfSpeech: 'noun',
    example: `${id} example.`,
    status: 'learning',
    strength: 0,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['en'],
    language: 'en',
    ...overrides,
  };
}

function response(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: () => Promise.resolve({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
  } as unknown as Response;
}

function storyPayload(terms: string[]) {
  return {
    title: 'A story',
    paragraphs: [`${terms.join(' ')}.`, 'Paragraph two.', 'Paragraph three.'],
  };
}

const legacyExercises = [
  { type: 'comprehension', question: 'Q1?', options: ['A', 'B', 'C', 'D'], answerIndex: 0, explanation: 'E1' },
  { type: 'comprehension', question: 'Q2?', options: ['A', 'B', 'C', 'D'], answerIndex: 1, explanation: 'E2' },
  { type: 'grammar', question: 'Q3?', options: ['A', 'B', 'C', 'D'], answerIndex: 2, explanation: 'E3' },
  { type: 'grammar', question: 'Q4?', options: ['A', 'B', 'C', 'D'], answerIndex: 3, explanation: 'E4' },
];

function requestPayload(call: unknown[]): Record<string, unknown> {
  const body = JSON.parse(String(call[1]?.body)) as { messages: Array<{ content: string }> };
  return JSON.parse(body.messages[1]?.content ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    'vocabuild:settings',
    JSON.stringify({ aiProvider: 'groq', aiModel: 'openai/gpt-oss-120b', groqApiKey: 'gsk_test' }),
  );
  vi.stubGlobal('chrome', undefined);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('Phase 1 story token controls', () => {
  it('selects a bounded short story set by default and supports an extended set', () => {
    const words = Array.from({ length: 12 }, (_, index) => word(`w${index}`, { strength: index }));

    expect(selectDueVocabulary(words)).toHaveLength(10);
    expect(selectDueVocabulary(words, 15, 30)).toHaveLength(12);
  });

  it('generates only the story and records its topic', async () => {
    fetchMock.mockResolvedValueOnce(response(storyPayload(['cat'])));

    const result = await generateDailyStory([word('cat')], {
      targetLanguage: 'en',
      topic: 'technology',
      allowOfflineFallback: false,
    });

    expect(result.topic).toBe('technology');
    expect(result.exercises).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestPayload(fetchMock.mock.calls[0]!).topic).toBe('technology');
  });

  it('does not spend a repair request when coverage is 80 percent', async () => {
    const words = ['cat', 'dog', 'bird', 'fish', 'fox'].map((term) => word(term));
    fetchMock.mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      const payload = JSON.parse(body.messages[1]?.content ?? '{}') as {
        targetWords?: unknown;
        paragraphs?: unknown;
        missingWords?: unknown;
      };
      if (payload.paragraphs) return response({ exercises: legacyExercises });
      if (payload.missingWords) return response(storyPayload(['cat', 'dog', 'bird', 'fish']));
      return response(storyPayload(['cat', 'dog', 'bird', 'fish']));
    });

    const result = await generateDailyStory(words, {
      targetLanguage: 'en',
      allowOfflineFallback: false,
    });

    expect(result.coverageRate).toBe(80);
    expect(result.missingWords).toEqual(['fox']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('includes the topic in the story storage identity', () => {
    const surprise = getStoryStorageKey('2025-01-10', 'en', 'B2', 'selection', 'provider', 'surprise');
    const technology = getStoryStorageKey('2025-01-10', 'en', 'B2', 'selection', 'provider', 'technology');

    expect(technology).not.toBe(surprise);
  });

  it('generates two comprehension questions once for the exact final story', async () => {
    const module = await import('../src/lib/story-generator');
    const generateExercises = (module as unknown as {
      generateStoryExercises?: (story: GeneratedStory) => Promise<GeneratedStory>;
    }).generateStoryExercises;
    expect(generateExercises).toBeTypeOf('function');
    if (!generateExercises) return;

    const story: GeneratedStory = {
      id: 'story-final', dateKey: '2025-01-10', title: 'Final story',
      targetLanguage: 'en', level: 'B2',
      paragraphs: ['The cat slept.', 'Paragraph two.', 'Paragraph three.'],
      targetWords: ['cat'], coveredWords: ['cat'], missingWords: [], coverageRate: 100,
      exercises: [], generatedAt: new Date().toISOString(), source: 'ai',
    };
    fetchMock.mockResolvedValueOnce(response({ exercises: [
      { type: 'comprehension', question: 'Why did the cat sleep?', options: ['Tired', 'Hungry', 'Running', 'Wet'], answerIndex: 0 },
      { type: 'comprehension', question: 'What happened next?', options: ['Nothing', 'A meal', 'A trip', 'A game'], answerIndex: 1 },
    ] }));

    const updated = await generateExercises(story);

    expect(updated.exercises).toHaveLength(2);
    expect(updated.exerciseVersion).toBe('story-exercises-v2');
    expect(requestPayload(fetchMock.mock.calls[0]!).storyId).toBe('story-final');
    expect(requestPayload(fetchMock.mock.calls[0]!).paragraphs).toEqual(story.paragraphs);

    await generateExercises(updated);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not reuse cached questions for a different story identity', async () => {
    const module = await import('../src/lib/story-generator');
    const generateExercises = (module as unknown as {
      generateStoryExercises?: (story: GeneratedStory) => Promise<GeneratedStory>;
    }).generateStoryExercises;
    expect(generateExercises).toBeTypeOf('function');
    if (!generateExercises) return;

    const story: GeneratedStory = {
      id: 'story-final', dateKey: '2025-01-10', title: 'Final story',
      targetLanguage: 'en', level: 'B2',
      paragraphs: ['The cat slept.', 'Paragraph two.', 'Paragraph three.'],
      targetWords: ['cat'], coveredWords: ['cat'], missingWords: [], coverageRate: 100,
      exercises: [], generatedAt: new Date().toISOString(), source: 'ai',
    };
    const payload = (question: string) => ({ exercises: [
      { type: 'comprehension', question, options: ['A', 'B', 'C', 'D'], answerIndex: 0 },
      { type: 'comprehension', question: `${question} 2`, options: ['A', 'B', 'C', 'D'], answerIndex: 1 },
    ] });
    fetchMock
      .mockResolvedValueOnce(response(payload('First question')))
      .mockResolvedValueOnce(response(payload('Second story question')))
      .mockResolvedValueOnce(response(payload('Third story question')));

    const practiced = await generateExercises(story);
    const other = await generateExercises({ ...practiced, id: 'story-other' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(other.exercises[0]?.question).toBe('Second story question');

    const stale = { ...other, exerciseStoryVersion: 'old-story-version' } as GeneratedStory & {
      exerciseStoryVersion: string;
    };
    const revised = await generateExercises(stale);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(revised.exercises[0]?.question).toBe('Third story question');
  });

  it('does not mutate the readable story when question generation fails', async () => {
    const module = await import('../src/lib/story-generator');
    const generateExercises = (module as unknown as {
      generateStoryExercises?: (story: GeneratedStory) => Promise<GeneratedStory>;
    }).generateStoryExercises;
    expect(generateExercises).toBeTypeOf('function');
    if (!generateExercises) return;

    const story: GeneratedStory = {
      id: 'story-final', dateKey: '2025-01-10', title: 'Final story',
      targetLanguage: 'en', level: 'B2',
      paragraphs: ['The cat slept.', 'Paragraph two.', 'Paragraph three.'],
      targetWords: ['cat'], coveredWords: ['cat'], missingWords: [], coverageRate: 100,
      exercises: [], generatedAt: new Date().toISOString(), source: 'ai',
    };
    fetchMock.mockRejectedValue(new TypeError('network failed'));

    await expect(generateExercises(story)).rejects.toThrow();
    expect(story.exercises).toEqual([]);
    expect(story.paragraphs).toHaveLength(3);
  });
});
