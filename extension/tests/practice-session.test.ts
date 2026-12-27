import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPracticeSession, submitPracticeTurn } from '../src/lib/practice-session';
import type { Word } from '../src/lib/vocab-data';

const mocks = vi.hoisted(() => ({ request: vi.fn(), settings: vi.fn() }));
vi.mock('../src/lib/ai-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/lib/ai-client')>();
  return { ...original, requestAICompletion: mocks.request };
});
vi.mock('../src/lib/settings-repository', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/lib/settings-repository')>();
  return { ...original, loadUnifiedSettings: mocks.settings };
});

const words = ['apple', 'bread', 'coffee'].map((term, index) => ({
  id: term, term, translation: `${term} meaning`, partOfSpeech: 'noun', example: '',
  status: 'learning', strength: index, dueInDays: 0, lapses: 0, source: 'Test',
  tags: ['en'], language: 'en',
})) as Word[];

beforeEach(() => {
  mocks.request.mockReset().mockResolvedValue({ content: JSON.stringify({ reply: 'Hello.', summary: 'A short scene.', feedback: 'Good practice.' }) });
  mocks.settings.mockReset().mockResolvedValue({
    aiProvider: 'local', aiModel: 'test-model', localApiKey: '',
    providerBaseUrl: 'http://127.0.0.1:11434/v1',
  });
});

describe('three-turn roleplay', () => {
  it('uses only bounded recent context and stops after three provider calls', async () => {
    let session = createPracticeSession(words, 'en', 'interview');
    for (let turn = 0; turn < 3; turn++) {
      session = (await submitPracticeTurn(session, `My answer ${turn}`, words)).session;
    }
    expect(session.turnsUsed).toBe(3);
    expect(session.recentTurns).toHaveLength(2);
    expect(mocks.request).toHaveBeenCalledTimes(3);
    const last = mocks.request.mock.calls[2]![0];
    expect(last.task).toBe('roleplay');
    expect(last.userPayload.recentTurns).toHaveLength(2);
    expect(last.userPayload.finalTurn).toBe(true);
    await expect(submitPracticeTurn(session, 'Another answer', words)).rejects.toThrow('complete');
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });

  it('rejects oversized input and malformed output without advancing a turn', async () => {
    const session = createPracticeSession(words, 'en', 'everyday');
    await expect(submitPracticeTurn(session, 'x'.repeat(301), words)).rejects.toThrow('characters');
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ content: '{"reply":"","summary":"","feedback":""}' });
    await expect(submitPracticeTurn(session, 'Hello there', words)).rejects.toThrow('invalid');
    expect(session.turnsUsed).toBe(0);
  });
});
