/**
 * Offscreen audio player for pronunciation.
 *
 * Runs in an extension document so playback works even when the host page has
 * a restrictive CSP, or when the browser has no local speech voice.
 */
const TTS_ENDPOINT = 'https://translate.google.com/translate_tts';
const MAX_CHUNK_LENGTH = 180;

let activeSession = null;

function splitIntoChunks(rawText) {
  const text = String(rawText ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return [];
  if (text.length <= MAX_CHUNK_LENGTH) return [text];

  const chunks = [];
  let remaining = text;
  while (remaining.length > MAX_CHUNK_LENGTH) {
    let cut = remaining.lastIndexOf(' ', MAX_CHUNK_LENGTH);
    if (cut < 80) {
      const punctuation = Math.max(
        remaining.lastIndexOf('. ', MAX_CHUNK_LENGTH),
        remaining.lastIndexOf('? ', MAX_CHUNK_LENGTH),
        remaining.lastIndexOf('! ', MAX_CHUNK_LENGTH),
        remaining.lastIndexOf('; ', MAX_CHUNK_LENGTH),
      );
      if (punctuation > 40) cut = punctuation + 1;
    }
    if (cut <= 0) cut = MAX_CHUNK_LENGTH;

    const chunk = remaining.slice(0, cut).trim();
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function stopActiveSession() {
  const session = activeSession;
  if (!session) return;
  activeSession = null;
  session.stopped = true;
  if (session.audio) {
    try {
      session.audio.pause();
      session.audio.removeAttribute('src');
      session.audio.load();
    } catch {
      // The audio element may already be unloaded.
    }
    session.audio = null;
  }
  if (session.resolveAbort) {
    const resolveAbort = session.resolveAbort;
    session.resolveAbort = null;
    resolveAbort();
  }
}

async function fetchChunkAudio(text, lang) {
  const params = new URLSearchParams({
    ie: 'UTF-8',
    client: 'tw-ob',
    tl: lang || 'nl',
    q: text,
  });
  const response = await fetch(`${TTS_ENDPOINT}?${params.toString()}`, {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Pronunciation service returned HTTP ${response.status}.`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error('Pronunciation service returned no audio.');
  }
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/mpeg' }));
}

function playAudioUrl(url, session) {
  return new Promise((resolve, reject) => {
    if (session.stopped) {
      resolve();
      return;
    }

    const audio = new Audio(url);
    session.audio = audio;
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      if (session.audio === audio) session.audio = null;
      if (session.resolveAbort === abortPlayback) session.resolveAbort = null;
      if (error) reject(error);
      else resolve();
    };
    const abortPlayback = () => finish(null);

    session.resolveAbort = abortPlayback;
    audio.onended = () => finish(null);
    audio.onerror = () =>
      finish(new Error('The browser could not play the pronunciation audio.'));

    audio.play().catch((error) => {
      finish(
        error instanceof Error
          ? error
          : new Error('Audio playback was blocked.'),
      );
    });
  });
}

async function speakText(rawText, lang) {
  stopActiveSession();
  const chunks = splitIntoChunks(rawText);
  if (chunks.length === 0) {
    throw new Error('There is no text to pronounce.');
  }

  const session = { stopped: false, audio: null, resolveAbort: null };
  activeSession = session;

  try {
    for (const chunk of chunks) {
      if (session.stopped) break;
      const url = await fetchChunkAudio(chunk, lang);
      if (session.stopped) {
        URL.revokeObjectURL(url);
        break;
      }
      try {
        await playAudioUrl(url, session);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } finally {
    if (activeSession === session) activeSession = null;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;

  if (message.type === 'OFFSCREEN_STOP_SPEAK') {
    stopActiveSession();
    sendResponse({ ok: true });
    return undefined;
  }

  if (message.type !== 'OFFSCREEN_SPEAK') return undefined;

  speakText(message.text, message.lang)
    .then(() => sendResponse({ ok: true }))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  return true;
});
