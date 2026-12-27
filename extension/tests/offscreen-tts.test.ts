import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean | undefined;

let listener: MessageListener | undefined;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.useRealTimers();
  listener = undefined;
  fetchMock.mockReset();
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: vi.fn((callback: MessageListener) => {
          listener = callback;
        }),
      },
    },
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('offscreen pronunciation', () => {
  it('aborts an in-flight TTS fetch when playback is stopped', async () => {
    fetchMock.mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        reject(new Error('Expected an abort signal'));
        return;
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await import('../public/offscreen.js');
    const speakResponse = vi.fn();
    const stopResponse = vi.fn();

    expect(listener!(
      { type: 'OFFSCREEN_SPEAK', text: 'hello', lang: 'en', rate: 1 },
      {},
      speakResponse,
    )).toBe(true);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = fetchMock.mock.calls[0]?.[1]?.signal as AbortSignal;

    listener!({ type: 'OFFSCREEN_STOP_SPEAK' }, {}, stopResponse);

    expect(stopResponse).toHaveBeenCalledWith({ ok: true });
    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => expect(speakResponse).toHaveBeenCalled());
    expect(speakResponse.mock.calls[0]?.[0]).toMatchObject({ ok: false });
  });
});
