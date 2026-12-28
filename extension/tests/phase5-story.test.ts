import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateDailyStory, generateStoryExercises } from '../src/lib/story-generator';
import type { Word } from '../src/lib/vocab-data';

const fetchMock = vi.fn<typeof fetch>();

function word(id: string): Word {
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

const exercises = [
  { type: 'comprehension', question: 'Q1?', options: ['A', 'B', 'C', 'D'], answerIndex: 0 },
  { type: 'comprehension', question: 'Q2?', options: ['A', 'B', 'C', 'D'], answerIndex: 1 },
];

function story(paragraphs: string[]) {
  return { title: 'A story', paragraphs };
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

describe('Phase 5 story pipeline', () => {
  it('generates the story first and exercises once on demand', async () => {
    const dialogue = '"Close the window," she said.';
    fetchMock
      .mockResolvedValueOnce(response(story(['The cat slept.', dialogue, 'Paragraph three.'])))
      .mockResolvedValueOnce(response({ exercises }));

    const result = await generateDailyStory([word('cat')], {
      targetLanguage: 'en',
      allowOfflineFallback: false,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.exercises).toEqual([]);
    const firstPayload = JSON.parse(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).messages[1].content,
    );
    expect(firstPayload.exercises).toBeUndefined();

    const practiced = await generateStoryExercises(result);
    expect(practiced.exercises).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const { messages } = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('only as source material');
    expect(messages[0].content).not.toContain(dialogue);
    expect(messages[1].role).toBe('user');
    const exercisePayload = JSON.parse(messages[1].content);
    expect(exercisePayload.paragraphs).toContain(dialogue);
    expect(exercisePayload.storyId).toBe(result.id);
    expect(exercisePayload.paragraphs).toEqual(result.paragraphs);
    expect(exercisePayload.previousStory).toBeUndefined();
  });

  it('retains the generated story when exercise generation fails', async () => {
    fetchMock.mockResolvedValueOnce(response(story(['The cat slept.', 'Paragraph two.', 'Paragraph three.'])));

    const result = await generateDailyStory([word('cat')], {
      targetLanguage: 'en',
      allowOfflineFallback: false,
    });

    expect(result.paragraphs).toEqual(['The cat slept.', 'Paragraph two.', 'Paragraph three.']);
    expect(result.exercises).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockRejectedValue(new TypeError('network failed'));
    await expect(generateStoryExercises(result)).rejects.toThrow();
    expect(result.paragraphs).toEqual(['The cat slept.', 'Paragraph two.', 'Paragraph three.']);
    expect(result.exercises).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('repairs only paragraphs and missing terms before generating exercises', async () => {
    fetchMock
      .mockResolvedValueOnce(response(story(['The cat slept.', 'Paragraph two.', 'Paragraph three.'])))
      .mockResolvedValueOnce(response(story(['The cat and the dog slept.', 'Paragraph two.', 'Paragraph three.'])));

    const result = await generateDailyStory([word('cat'), word('dog')], {
      targetLanguage: 'en',
      allowOfflineFallback: false,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.coverageRate).toBe(100);
    const revisionPayload = JSON.parse(
      JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).messages[1].content,
    );
    expect(revisionPayload.missingWords).toEqual(['dog']);
    expect(revisionPayload.paragraphs).toHaveLength(3);
    expect(revisionPayload.previousStory).toBeUndefined();
    expect(revisionPayload.exercises).toBeUndefined();

    fetchMock.mockResolvedValueOnce(response({ exercises }));
    const practiced = await generateStoryExercises(result);
    expect(practiced.exercises).toHaveLength(2);
    const exercisePayload = JSON.parse(
      JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)).messages[1].content,
    );
    expect(exercisePayload.paragraphs[0]).toBe('The cat and the dog slept.');
  });
});
