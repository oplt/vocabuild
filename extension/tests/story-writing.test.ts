import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  generateDailyStory,
  getLocalDateKey,
  selectDueVocabulary,
} from '../src/lib/story-generator';
import { evaluateWriting } from '../src/lib/writing-feedback';
import type { Word } from '../src/lib/vocab-data';

const ORIGINAL_TIMEZONE = process.env.TZ;
const fetchMock = vi.fn<typeof fetch>();

function makeWord(id: string, overrides: Partial<Word> = {}): Word {
  return {
    id,
    term: id,
    translation: `${id} translation`,
    partOfSpeech: 'noun',
    example: `${id} example.`,
    status: 'new',
    strength: 0,
    dueInDays: 0,
    lapses: 0,
    source: 'Test',
    tags: ['en'],
    language: 'en',
    ...overrides,
  };
}

function setGroqApiKey(key: string): void {
  window.localStorage.setItem(
    'vocabuild:settings',
    JSON.stringify({ groqApiKey: key }),
  );
}

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(payload),
  } as unknown as Response;
}

function groqResponse(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

const validExercises = [
  {
    type: 'comprehension',
    question: 'Q1?',
    options: ['A1', 'B1', 'C1', 'D1'],
    answerIndex: 0,
    explanation: 'E1',
  },
  {
    type: 'comprehension',
    question: 'Q2?',
    options: ['A2', 'B2', 'C2', 'D2'],
    answerIndex: 1,
    explanation: 'E2',
  },
  {
    type: 'grammar',
    question: 'Q3?',
    options: ['A3', 'B3', 'C3', 'D3'],
    answerIndex: 2,
    explanation: 'E3',
  },
  {
    type: 'grammar',
    question: 'Q4?',
    options: ['A4', 'B4', 'C4', 'D4'],
    answerIndex: 3,
    explanation: 'E4',
  },
];

function storyPayload() {
  return {
    title: 'A test story',
    paragraphs: ['The cat slept.', 'Paragraph two.', 'Paragraph three.'],
    exercises: validExercises.map((exercise) => ({
      ...exercise,
      options: [...exercise.options],
    })),
  };
}

function freezeDate(date: Date): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(date);
}

beforeEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  vi.stubGlobal('chrome', undefined);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (ORIGINAL_TIMEZONE === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = ORIGINAL_TIMEZONE;
  }
});

describe('story generator', () => {
  it('uses the local calendar date instead of the UTC date', () => {
    process.env.TZ = 'America/New_York';

    expect(getLocalDateKey(new Date('2024-01-02T04:30:00.000Z'))).toBe('2024-01-01');
    expect(getLocalDateKey(new Date(2024, 0, 2, 0, 5))).toBe('2024-01-02');
  });

  it('filters vocabulary by language and selects the weakest due words first', () => {
    const future = makeWord('future', {
      status: 'mastered',
      dueInDays: 10,
      strength: 95,
    });
    const dueStrong = makeWord('due-strong', {
      status: 'learning',
      strength: 80,
      lapses: 1,
    });
    const dueWeak = makeWord('due-weak', {
      status: 'learning',
      strength: 20,
    });
    const otherLanguage = makeWord('other-language', {
      language: 'de',
      tags: ['de'],
      status: 'learning',
      strength: 1,
    });

    const selected = selectDueVocabulary(
      [future, dueStrong, otherLanguage, dueWeak],
      2,
      2,
      'en-US',
    );

    expect(selected.map((word) => word.id)).toEqual(['due-weak', 'due-strong']);
  });

  it('excludes unclassified legacy vocabulary from target-language selection', () => {
    const legacy = makeWord('legacy', { language: undefined, tags: [] });
    const explicitlyTagged = makeWord('tagged', {
      language: undefined,
      tags: ['en'],
    });

    expect(
      selectDueVocabulary([legacy, explicitlyTagged], 15, 30, 'en').map(
        (word) => word.id,
      ),
    ).toEqual(['tagged']);
  });

  it('selects only the requested language from a mixed deck', async () => {
    const english = makeWord('english', { language: 'en', tags: ['en'] });
    const dutch = makeWord('dutch', { language: 'nl', tags: ['nl'] });
    const unknown = makeWord('unknown', { language: undefined, tags: [] });

    const story = await generateDailyStory([english, dutch, unknown], {
      targetLanguage: 'en',
    });

    expect(story.targetWords).toEqual(['english']);
    expect(story.targetLanguage).toBe('en');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not report full coverage for an empty target term', async () => {
    const story = await generateDailyStory(
      [makeWord('blank', { term: '   ' })],
      { targetLanguage: 'en' },
    );

    expect(story.coverageRate).toBe(0);
    expect(story.coveredWords).toEqual([]);
    expect(story.missingWords).toEqual([]);
  });

  it('builds an offline story with the local date, requested level, and validated coverage', async () => {
    freezeDate(new Date(2024, 4, 6, 12));
    const words = [
      makeWord('cat', { example: 'The cat sat.' }),
      makeWord('dog', { example: 'The dog ran.' }),
    ];

    const story = await generateDailyStory(words, {
      targetLanguage: 'en',
      preferredLevel: 'C2',
    });

    expect(story).toMatchObject({
      id: 'story_2024-05-06',
      dateKey: '2024-05-06',
      source: 'offline',
      level: 'C2',
      targetLanguage: 'en',
      targetWords: ['cat', 'dog'],
      coveredWords: ['cat', 'dog'],
      missingWords: [],
      coverageRate: 100,
    });
    expect(story.paragraphs.join(' ')).toContain('The cat sat.');
    expect(story.exercises).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('normalizes a lowercase preferred level to uppercase', async () => {
    const story = await generateDailyStory([makeWord('cat', { example: 'The cat sat.' })], {
      targetLanguage: 'en',
      preferredLevel: 'c1',
    });

    expect(story.level).toBe('C1');
    expect(story.source).toBe('offline');
  });

  it('honors disabled offline fallback when no API key is configured', async () => {
    await expect(
      generateDailyStory([makeWord('cat')], {
        targetLanguage: 'en',
        allowOfflineFallback: false,
      }),
    ).rejects.toThrow(/No provider API key configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects generation when no vocabulary is eligible', async () => {
    await expect(
      generateDailyStory([], { targetLanguage: 'nl' }),
    ).rejects.toThrow(
      'Add vocabulary in your learning language before generating a story.',
    );
  });

  it('rejects generation when no deck language matches', async () => {
    const german = makeWord('german', { language: 'de', tags: ['de'] });

    await expect(
      generateDailyStory([german], {
        targetLanguage: 'en',
        allowOfflineFallback: false,
      }),
    ).rejects.toThrow(
      'Add vocabulary in your learning language before generating a story.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the story with missing words when coverage stays below 100% after revision', async () => {
    setGroqApiKey('test-key');
    const words = [
      makeWord('cat', { example: 'The cat sat.' }),
      makeWord('dog', { example: 'The dog ran.' }),
      makeWord('bird', { example: 'The bird flew.' }),
    ];
    fetchMock.mockResolvedValue(
      groqResponse(
        JSON.stringify({
          ...storyPayload(),
          paragraphs: ['The cats chase the dog.', 'Paragraph two.', 'Paragraph three.'],
        }),
      ),
    );

    const story = await generateDailyStory(words, {
      targetLanguage: 'en',
      preferredLevel: 'B2',
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(story.coveredWords).toEqual(['cat', 'dog']);
    expect(story.missingWords).toEqual(['bird']);
    expect(story.coverageRate).toBe(67);
  });

  it('retains the initial story when the revision request fails', async () => {
    setGroqApiKey('test-key');
    const words = [
      makeWord('cat', { example: 'The cat sat.' }),
      makeWord('dog', { example: 'The dog ran.' }),
    ];
    fetchMock
      .mockResolvedValueOnce(
        groqResponse(
          JSON.stringify({
            ...storyPayload(),
          }),
        ),
      )
      .mockRejectedValueOnce(new TypeError('network failed'))
      .mockResolvedValueOnce(groqResponse(JSON.stringify(storyPayload())));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const story = await generateDailyStory(words, { targetLanguage: 'en' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(story.paragraphs[0]).toBe('The cat slept.');
    expect(story.missingWords).toEqual(['dog']);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('requests one revision when AI coverage is below 100%', async () => {
    setGroqApiKey('test-key');
    const words = [
      makeWord('cat', { example: 'The cat sat.' }),
      makeWord('dog', { example: 'The dog ran.' }),
    ];
    fetchMock
      .mockResolvedValueOnce(
        groqResponse(
          JSON.stringify({
            ...storyPayload(),
          }),
        ),
      )
      .mockResolvedValueOnce(
        groqResponse(
          JSON.stringify({
            ...storyPayload(),
            paragraphs: ['The cat and the dog slept.', 'Paragraph two.', 'Paragraph three.'],
          }),
        ),
      )
      .mockResolvedValueOnce(groqResponse(JSON.stringify(storyPayload())));

    const story = await generateDailyStory(words, { targetLanguage: 'en' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(story.coverageRate).toBe(100);
    expect(story.missingWords).toEqual([]);
  });

  it('normalizes language codes in the AI prompt', async () => {
    setGroqApiKey('test-key');
    fetchMock.mockResolvedValue(
      groqResponse(
        JSON.stringify({
          ...storyPayload(),
        }),
      ),
    );

    await generateDailyStory([makeWord('cat', { example: 'The cat sat.' })], {
      targetLanguage: 'en-US',
    });

    const init = fetchMock.mock.calls[0]?.[1];
    const body = JSON.parse(String(init?.body));
    expect(body.messages[0].content).not.toContain('You are a English language tutor');
    expect(JSON.parse(body.messages[1].content).targetLanguage).toBe('English');
  });

  it('preserves validated exercise options and answer indices', async () => {
    setGroqApiKey('test-key');
    fetchMock.mockResolvedValue(groqResponse(JSON.stringify(storyPayload())));

    const story = await generateDailyStory([makeWord('cat', { example: 'The cat sat.' })], {
      targetLanguage: 'en',
    });

    expect(story.exercises).toHaveLength(4);
    expect(story.exercises.map((exercise) => exercise.answerIndex)).toEqual([0, 1, 2, 3]);
    expect(story.exercises[3]?.options).toEqual(['A4', 'B4', 'C4', 'D4']);
    expect(story.exercises.map((exercise) => exercise.id)).toEqual([
      'ex_1',
      'ex_2',
      'ex_3',
      'ex_4',
    ]);
  });

  it('rejects an AI story without three nonempty paragraphs', async () => {
    setGroqApiKey('test-key');
    const payload = storyPayload();
    payload.paragraphs = ['The cat slept.'];
    fetchMock.mockResolvedValue(groqResponse(JSON.stringify(payload)));

    await expect(
      generateDailyStory([makeWord('cat', { example: 'The cat sat.' })], {
        targetLanguage: 'en',
      }),
    ).rejects.toThrow('AI returned an invalid story. Please regenerate.');
  });

  it('rejects invalid AI exercises instead of changing correct answers', async () => {
    setGroqApiKey('test-key');
    const invalidExerciseSets = [
      storyPayload().exercises.map((exercise, index) =>
        index === 0 ? { ...exercise, answerIndex: 4 } : exercise,
      ),
      storyPayload().exercises.map((exercise, index) =>
        index === 0 ? { ...exercise, options: [...exercise.options, 'Extra'] } : exercise,
      ),
      storyPayload().exercises.map((exercise, index) =>
        index === 0
          ? { ...exercise, options: ['A1', ' a1 ', 'C1', 'D1'] }
          : exercise,
      ),
      storyPayload().exercises.map((exercise, index) =>
        index === 0 ? { ...exercise, answerIndex: 1.5 } : exercise,
      ),
    ];

    for (const exercises of invalidExerciseSets) {
      fetchMock
        .mockResolvedValueOnce(groqResponse(JSON.stringify(storyPayload())))
        .mockResolvedValueOnce(groqResponse(JSON.stringify({ exercises })));
      await expect(
        generateDailyStory([makeWord('cat', { example: 'The cat sat.' })], {
          targetLanguage: 'en',
        }),
      ).rejects.toThrow('AI returned an invalid exercise. Please regenerate.');
    }
  });

  it('rejects an AI exercise mix without two grammar exercises', async () => {
    setGroqApiKey('test-key');
    const payload = storyPayload();
    payload.exercises[2]!.type = 'comprehension';
    fetchMock.mockResolvedValue(groqResponse(JSON.stringify(payload)));

    await expect(
      generateDailyStory([makeWord('cat', { example: 'The cat sat.' })], {
        targetLanguage: 'en',
      }),
    ).rejects.toThrow('AI returned an invalid exercise mix. Please regenerate.');
  });
});

describe('writing feedback', () => {
  it('accepts a complete local sentence that uses the target term', async () => {
    const result = await evaluateWriting({
      sentence: 'The cat sat down.',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'partial',
      targetWordUsed: true,
      correctedSentence: 'The cat sat down.',
      suggestions: [],
    });
  });

  it('suggests capitalization, punctuation, and detail and corrects the sentence', async () => {
    const result = await evaluateWriting({
      sentence: 'ik gebruik cat',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'partial',
      targetWordUsed: true,
      correctedSentence: 'Ik gebruik cat.',
    });
    expect(result.suggestions).toEqual([
      'Start the sentence with a capital letter.',
      'End the sentence with punctuation (. ! ?).',
      'Add more detail so the sentence has at least 4 words.',
    ]);
  });

  it('recognizes an inflected target word during local evaluation', async () => {
    const result = await evaluateWriting({
      sentence: 'The cats sat down.',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'partial',
      targetWordUsed: true,
    });
  });

  it('rejects a substring-only term match and suggests including the term', async () => {
    const result = await evaluateWriting({
      sentence: 'The catalog is large.',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'incorrect',
      targetWordUsed: false,
    });
    expect(result.suggestions).toContain(
      'Include the target word "cat" with its meaning "feline".',
    );
  });

  it('handles an empty sentence without calling the API', async () => {
    setGroqApiKey('test-key');

    const result = await evaluateWriting({
      sentence: '   ',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'incorrect',
      targetWordUsed: false,
      correctedSentence: '',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to local feedback when the API request fails', async () => {
    setGroqApiKey('test-key');
    fetchMock.mockRejectedValue(new TypeError('Network unavailable'));

    const result = await evaluateWriting({
      sentence: 'The cat sat down.',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'partial',
      targetWordUsed: true,
    });
    expect(result.note).toContain('local check');
  });

  it('returns validated AI feedback on a successful request', async () => {
    setGroqApiKey('test-key');
    fetchMock.mockResolvedValue(
      groqResponse(
        JSON.stringify({
          verdict: 'partial',
          feedback: '  Good effort.  ',
          correctedSentence: '   ',
          suggestions: ['  Check word order.  ', '', 42, '   '],
          targetWordUsed: true,
        }),
      ),
    );

    const result = await evaluateWriting({
      sentence: '  The cat sat down.  ',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
      example: 'The cat sat.',
    });

    expect(result).toEqual({
      source: 'ai',
      verdict: 'partial',
      feedback: 'Good effort.',
      correctedSentence: 'The cat sat down.',
      suggestions: ['Check word order.'],
      targetWordUsed: true,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-key' });
    const requestBody = JSON.parse(String(init?.body));
    expect(requestBody.messages[1].content).toEqual(
      JSON.stringify({
        targetWord: 'cat',
        meaning: 'feline',
        language: 'English',
        sentence: 'The cat sat down.',
        example: 'The cat sat.',
      }),
    );
  });

  it('falls back to local feedback for malformed AI feedback', async () => {
    setGroqApiKey('test-key');
    fetchMock.mockResolvedValue(groqResponse('not valid JSON'));

    const result = await evaluateWriting({
      sentence: 'The cat sat down.',
      term: 'cat',
      meaning: 'feline',
      language: 'en',
    });

    expect(result).toMatchObject({
      source: 'local',
      verdict: 'partial',
      targetWordUsed: true,
    });
    expect(result.note).toContain('local check');
  });
});
