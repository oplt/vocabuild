/**
 * Offscreen audio player for pronunciation.
 *
 * Runs in an extension document so playback works even when the host page has
 * a restrictive CSP, or when the browser has no local speech voice.
 *
 * PHASE 7: per-session AbortController, bounded Blob LRU cache, fetch/playback
 * timeouts, object URL revocation, and AbortSignal.any compatibility for
 * Chrome 116 (AbortSignal.any is not available until Chrome 117).
 */

const TTS_ENDPOINT = 'https://translate.google.com/translate_tts';
const MAX_CHUNK_LENGTH = 180;
const FETCH_TIMEOUT_MS = 6000;
const PLAYBACK_TIMEOUT_MS = 10000;
const AUDIO_CACHE_MAX_ENTRIES = 32;
const AUDIO_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

let activeSession = null;

/**
 * Chrome 116 does not provide AbortSignal.any. Compose multiple signals into
 * a single AbortController that aborts when any input signal aborts.
 */
function composeAbortSignal(...signals) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of signals) {
    if (!signal) continue;
    if (signal.aborted) {
      abort();
      return controller.signal;
    }
    signal.addEventListener('abort', abort, { once: true });
  }
  return controller.signal;
}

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

function audioCacheKey(text, lang, rate) {
  return `${lang || 'nl'}|${Number(rate || 1).toFixed(1)}|${text}`;
}

/** Bounded in-memory Blob LRU. Stores Blobs, never object URLs. */
const audioCache = new Map();
let cacheOrder = [];

function evictAudioCache() {
  while (cacheOrder.length > AUDIO_CACHE_MAX_ENTRIES) {
    const key = cacheOrder.shift();
    if (key === undefined) break;
    const entry = audioCache.get(key);
    if (entry && entry.url) {
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // URL may already be revoked.
      }
      audioCache.delete(key);
    }
  }
  // Drop stale entries.
  const now = Date.now();
  for (const [key, entry] of audioCache.entries()) {
    if (now - entry.timestamp > AUDIO_CACHE_TTL_MS) {
      if (entry.url) {
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // URL may already be revoked.
        }
      }
      audioCache.delete(key);
      cacheOrder = cacheOrder.filter((k) => k !== key);
    }
  }
}

function getCachedAudio(key) {
  const entry = audioCache.get(key);
  if (!entry) return null;
  // Move to front of LRU order.
  cacheOrder = cacheOrder.filter((k) => k !== key);
  cacheOrder.push(key);
  return entry.blob;
}

function setCachedAudio(key, blob) {
  // If an entry already exists, update it in place.
  if (audioCache.has(key)) {
    const entry = audioCache.get(key);
    entry.blob = blob;
    entry.timestamp = Date.now();
    cacheOrder = cacheOrder.filter((k) => k !== key);
    cacheOrder.push(key);
    return;
  }
  evictAudioCache();
  audioCache.set(key, { blob, timestamp: Date.now(), url: null });
  cacheOrder.push(key);
}

function stopActiveSession() {
  const session = activeSession;
  if (!session) return;
  activeSession = null;
  session.stopped = true;
  try {
    session.controller.abort();
  } catch {
    // Controller may already be aborted.
  }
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

async function fetchChunkAudio(text, lang, signal) {
  const params = new URLSearchParams({
    ie: 'UTF-8',
    client: 'tw-ob',
    tl: lang || 'nl',
    q: text,
  });
  const controller = new AbortController();
  const composed = composeAbortSignal(signal, controller.signal);
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`${TTS_ENDPOINT}?${params.toString()}`, {
      signal: composed,
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`Pronunciation service returned HTTP ${response.status}.`);
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error('Pronunciation service returned no audio.');
    }
    return new Blob([buffer], { type: 'audio/mpeg' });
  } finally {
    clearTimeout(timeout);
  }
}

function playAudioBlob(blob, session) {
  return new Promise((resolve, reject) => {
    if (session.stopped) {
      resolve();
      return;
    }

    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    session.audio = audio;
    if (Number.isFinite(session.rate)) audio.playbackRate = session.rate;
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      try {
        URL.revokeObjectURL(url);
      } catch {
        // URL may already be revoked.
      }
      if (session.audio === audio) session.audio = null;
      if (session.resolveAbort === abortPlayback) session.resolveAbort = null;
      if (error) reject(error);
      else resolve();
    };
    const abortPlayback = () => finish(null);

    session.resolveAbort = abortPlayback;
    const playbackTimeout = setTimeout(() => {
      finish(new Error('Pronunciation playback timed out.'));
    }, PLAYBACK_TIMEOUT_MS);

    audio.onended = () => {
      clearTimeout(playbackTimeout);
      finish(null);
    };
    audio.onerror = () => {
      clearTimeout(playbackTimeout);
      finish(new Error('The browser could not play the pronunciation audio.'));
    };

    audio.play().catch((error) => {
      clearTimeout(playbackTimeout);
      finish(
        error instanceof Error
          ? error
          : new Error('Audio playback was blocked.'),
      );
    });
  });
}

async function speakText(rawText, lang, rate = 1) {
  stopActiveSession();
  const chunks = splitIntoChunks(rawText);
  if (chunks.length === 0) {
    throw new Error('There is no text to pronounce.');
  }

  const controller = new AbortController();
  const session = {
    stopped: false,
    audio: null,
    resolveAbort: null,
    rate,
    controller,
  };
  activeSession = session;

  try {
    for (const chunk of chunks) {
      if (session.stopped) break;

      const cacheKey = audioCacheKey(chunk, lang, rate);
      let blob = getCachedAudio(cacheKey);
      if (!blob) {
        blob = await fetchChunkAudio(chunk, lang, controller.signal);
        if (session.stopped) break;
        setCachedAudio(cacheKey, blob);
      }

      if (session.stopped) break;
      await playAudioBlob(blob, session);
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

  speakText(message.text, message.lang, message.rate)
    .then(() => sendResponse({ ok: true }))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  return true;
});
