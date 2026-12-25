import { checkHealth, isLookupResult } from '../lib/api';
import { lookupDirect } from '../lib/direct';
import { REVIEW_LOGS_STORAGE_KEY, type FSRSReviewLogEntry } from '../lib/fsrs';
import { recordHistory } from '../lib/history';
import { isTargetLang, loadSettings } from '../lib/settings';
import { loadUnifiedSettings } from '../lib/settings-repository';
import {
  backfillReviewHistory,
  getDailyReviewStats,
} from '../lib/review-history';
import { computeLearningStats, toPopupStats } from '../lib/stats';
import type {
  VocabStatusResponse,
  VocabToggleResponse,
} from '../lib/types';
import { EMPTY_WORDS, type Word } from '../lib/vocab-data';
import {
  isWordSaved,
  listWords,
  parseWordPayload,
  toggleWordSaved,
} from '../lib/vocab-storage';
import type {
  LookupErrorPayload,
  LookupResponse,
  LookupResult,
  LookupSuccessResponse,
  OpenHistoryDrawerResponse,
  SpeakResponse,
  TargetLang,
  TestConnectionResponse,
} from '../lib/types';

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_WORD_LENGTH = 80;
const MAX_SENTENCE_LENGTH = 2000;
const MAX_CONTEXT_LENGTH = 3000;

interface CacheEntry {
  data: LookupResult;
  cachedAt: number;
  expiresAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCacheEntry(value: unknown): value is CacheEntry {
  return (
    isRecord(value) &&
    typeof value.cachedAt === 'number' &&
    typeof value.expiresAt === 'number' &&
    isLookupResult(value.data)
  );
}

/**
 * Cache key deliberately matches the spec: word + sentence + target language.
 * The sentence is kept verbatim so the same word in a different context gets
 * its own sense-matched examples.
 */
export function buildCacheKey(
  word: string,
  sentence: string,
  targetLang: TargetLang,
): string {
  return `${word.trim()}|${sentence.trim()}|${targetLang}`;
}

async function readCache(key: string): Promise<LookupResult | null> {
  try {
    const stored = await chrome.storage.local.get(key);
    const entry: unknown = stored[key];
    if (entry === undefined) return null;

    if (!isCacheEntry(entry)) {
      await chrome.storage.local.remove(key);
      return null;
    }

    if (entry.expiresAt <= Date.now()) {
      await chrome.storage.local.remove(key);
      return null;
    }

    return entry.data;
  } catch (error) {
    console.warn('[Vocabuild] Could not read the lookup cache.', error);
    return null;
  }
}

async function writeCache(key: string, data: LookupResult): Promise<void> {
  const cachedAt = Date.now();
  const entry: CacheEntry = {
    data,
    cachedAt,
    expiresAt: cachedAt + CACHE_TTL_MS,
  };

  try {
    await chrome.storage.local.set({ [key]: entry });
  } catch (error) {
    // A full/disabled storage area must never break a successful lookup.
    console.warn('[Vocabuild] Could not write the lookup cache.', error);
  }
}

async function pruneExpiredCache(): Promise<void> {
  try {
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const expiredKeys = Object.entries(all)
      .filter(([, value]) => isCacheEntry(value) && value.expiresAt <= now)
      .map(([key]) => key);

    if (expiredKeys.length > 0) {
      await chrome.storage.local.remove(expiredKeys);
    }
  } catch (error) {
    console.warn('[Vocabuild] Could not prune the lookup cache.', error);
  }
}

function failure(
  code: LookupErrorPayload['code'],
  message: string,
): LookupResponse {
  return { ok: false, error: { code, message } };
}

interface ParsedLookupMessage {
  word: string;
  sentence: string;
  context: string;
  targetLang: TargetLang | undefined;
}

function parseLookupMessage(message: Record<string, unknown>): ParsedLookupMessage | null {
  const word = typeof message.word === 'string' ? message.word.trim() : '';
  const sentence = typeof message.sentence === 'string' ? message.sentence.trim() : '';
  const context = typeof message.context === 'string' ? message.context.trim() : '';
  const rawTargetLang: unknown = message.targetLang;

  if (!word || !sentence) return null;
  if (rawTargetLang !== undefined && !isTargetLang(rawTargetLang)) return null;

  return {
    word: word.slice(0, MAX_WORD_LENGTH),
    sentence: sentence.slice(0, MAX_SENTENCE_LENGTH),
    context: context.slice(0, MAX_CONTEXT_LENGTH),
    targetLang: rawTargetLang,
  };
}

// Identical lookups that overlap share one backend (and Groq) call.
const inFlight = new Map<string, ReturnType<typeof lookupDirect>>();

async function handleLookup(message: Record<string, unknown>): Promise<LookupResponse> {
  const parsed = parseLookupMessage(message);
  if (!parsed) {
    return failure('invalid_request', 'The lookup message was missing a word, sentence, or language.');
  }

  const settings = await loadSettings();
  const targetLang = parsed.targetLang ?? settings.targetLang;

  const cacheKey = buildCacheKey(parsed.word, parsed.sentence, targetLang);
  const cached = await readCache(cacheKey);
  if (cached) {
    await recordHistory(parsed.word, targetLang, cached).catch((error: unknown) => {
      console.warn('[Vocabuild] Could not record cached lookup history.', error);
    });
    return { ...cached, ok: true, cached: true };
  }

  let pending = inFlight.get(cacheKey);
  if (!pending) {
    pending = lookupDirect({
    word: parsed.word,
    sentence: parsed.sentence,
    context: parsed.context,
      target_lang: targetLang,
    }).finally(() => inFlight.delete(cacheKey));
    inFlight.set(cacheKey, pending);
  }
  const result = await pending;

  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  const sideEffects = await Promise.allSettled([
    writeCache(cacheKey, result.data),
    recordHistory(parsed.word, targetLang, result.data),
  ]);
  for (const sideEffect of sideEffects) {
    if (sideEffect.status === 'rejected') {
      console.warn('[Vocabuild] Could not finish lookup side effects.', sideEffect.reason);
    }
  }

  const response: LookupSuccessResponse = {
    ...result.data,
    ok: true,
    cached: false,
  };
  return response;
}

async function handleTestConnection(): Promise<TestConnectionResponse> {
  const settings = await loadSettings();
  return checkHealth(settings.apiBaseUrl);
}

async function handleOpenHistoryDrawer(): Promise<OpenHistoryDrawerResponse> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      return {
        ok: false,
        error: {
          code: 'unknown',
          message: 'No active tab found to open the history drawer.',
        },
      };
    }

    const response = (await chrome.tabs.sendMessage(tab.id, {
      type: 'OPEN_HISTORY_DRAWER',
    })) as OpenHistoryDrawerResponse | undefined;

    if (response?.ok) {
      return { ok: true };
    }

    return (
      response ?? {
        ok: false,
        error: {
          code: 'unknown',
          message: 'Could not open the history drawer on this page.',
        },
      }
    );
  } catch {
    return {
      ok: false,
      error: {
        code: 'unknown',
        message:
          'History drawer cannot open on this page. Try a regular web page or refresh the tab.',
      },
    };
  }
}

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
let creatingOffscreen: Promise<void> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;

  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ['AUDIO_PLAYBACK'],
        justification: 'Play pronunciation audio from Google Translate TTS.',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }

  await creatingOffscreen;
}

async function handleSpeak(message: Record<string, unknown>): Promise<SpeakResponse> {
  const text = typeof message.text === 'string' ? message.text.trim() : '';
  const lang = typeof message.lang === 'string' && message.lang.trim() ? message.lang.trim() : 'nl';
  if (!text) {
    return { ok: false, error: 'There is no text to pronounce.' };
  }

  await ensureOffscreenDocument();
  const response = (await chrome.runtime.sendMessage({
    type: 'OFFSCREEN_SPEAK',
    text,
    lang,
  })) as SpeakResponse | undefined;

  if (!response) {
    return { ok: false, error: 'Pronunciation player did not respond.' };
  }
  return response;
}

async function handleStopSpeak(): Promise<SpeakResponse> {
  if (!(await hasOffscreenDocument())) {
    return { ok: true };
  }

  const response = (await chrome.runtime.sendMessage({
    type: 'OFFSCREEN_STOP_SPEAK',
  })) as SpeakResponse | undefined;

  return response ?? { ok: true };
}

async function handleGetStats() {
  const logsKey = `vocabuild:${REVIEW_LOGS_STORAGE_KEY}`;
  const [stored, unified] = await Promise.all([
    chrome.storage.local.get([logsKey]),
    loadUnifiedSettings(),
  ]);
  let words: Word[] = EMPTY_WORDS;
  try {
    words = await listWords();
  } catch (error) {
    console.warn('[Vocabuild] Could not read vocabulary for stats.', error);
    return { ok: false as const };
  }
  const logs = Array.isArray(stored[logsKey])
    ? (stored[logsKey] as FSRSReviewLogEntry[])
    : [];
  await backfillReviewHistory(logs);
  const dailyStats = await getDailyReviewStats(Number.POSITIVE_INFINITY, true);
  const stats = computeLearningStats(
    words,
    logs,
    unified.dailyGoal,
    new Date(),
    dailyStats,
  );
  return {
    ok: true as const,
    stats: toPopupStats(stats),
  };
}

async function handleVocabStatus(message: Record<string, unknown>): Promise<VocabStatusResponse> {
  const identityKey = typeof message.identityKey === 'string' ? message.identityKey.trim() : '';
  if (!identityKey) {
    return { ok: false, error: 'Missing word identity key.' };
  }

  try {
    return { ok: true, saved: await isWordSaved(identityKey) };
  } catch (error) {
    console.error('[Vocabuild] Could not read vocabulary status.', error);
    return { ok: false, error: 'Could not read vocabulary status.' };
  }
}

async function handleVocabToggle(message: Record<string, unknown>): Promise<VocabToggleResponse> {
  const identityKey = typeof message.identityKey === 'string' ? message.identityKey.trim() : '';
  if (!identityKey) {
    return { ok: false, error: 'Missing word identity key.' };
  }

  const word = parseWordPayload(message.word);
  if (!word) {
    return { ok: false, error: 'Invalid vocabulary word.' };
  }

  try {
    const result = await toggleWordSaved(word, identityKey);
    return {
      ok: true,
      saved: result.saved,
      ...(result.word ? { word: result.word } : {}),
    };
  } catch (error) {
    console.error('[Vocabuild] Could not update saved vocabulary.', error);
    return { ok: false, error: 'Could not update saved vocabulary.' };
  }
}

// MV3 service workers are event driven: every async message listener must
// return `true` so Chrome keeps the message channel open for sendResponse.
chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse: (response: unknown) => void) => {
    if (!isRecord(message) || typeof message.type !== 'string') {
      return undefined;
    }

    if (message.type === 'LOOKUP') {
      void handleLookup(message)
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected lookup error.', error);
          sendResponse(
            failure('unknown', 'Unexpected extension error while looking up the word.'),
          );
        });
      return true;
    }

    if (message.type === 'TEST_CONNECTION') {
      void handleTestConnection()
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected connection-test error.', error);
          sendResponse({
            ok: false,
            error: {
              code: 'unknown',
              message: 'Unexpected extension error while testing the connection.',
            },
          } satisfies TestConnectionResponse);
        });
      return true;
    }

    if (message.type === 'OPEN_HISTORY_DRAWER') {
      void handleOpenHistoryDrawer()
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected history-drawer error.', error);
          sendResponse({
            ok: false,
            error: {
              code: 'unknown',
              message: 'Could not open the history drawer.',
            },
          } satisfies OpenHistoryDrawerResponse);
        });
      return true;
    }

    if (message.type === 'SPEAK') {
      void handleSpeak(message)
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected pronunciation error.', error);
          sendResponse({
            ok: false,
            error:
              error instanceof Error
                ? error.message
                : 'Could not play pronunciation audio.',
          } satisfies SpeakResponse);
        });
      return true;
    }

    if (message.type === 'STOP_SPEAK') {
      void handleStopSpeak()
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected stop-pronunciation error.', error);
          sendResponse({
            ok: false,
            error:
              error instanceof Error
                ? error.message
                : 'Could not stop pronunciation audio.',
          } satisfies SpeakResponse);
        });
      return true;
    }

    if (message.type === 'VOCAB_STATUS') {
      void handleVocabStatus(message)
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected vocabulary-status error.', error);
          sendResponse({
            ok: false,
            error: 'Could not read vocabulary status.',
          } satisfies VocabStatusResponse);
        });
      return true;
    }

    if (message.type === 'VOCAB_TOGGLE') {
      void handleVocabToggle(message)
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected vocabulary-toggle error.', error);
          sendResponse({
            ok: false,
            error: 'Could not update saved vocabulary.',
          } satisfies VocabToggleResponse);
        });
      return true;
    }

    if (message.type === 'GET_STATS') {
      void handleGetStats()
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected stats error.', error);
          sendResponse({ ok: false });
        });
      return true;
    }

    return undefined;
  },
);

chrome.runtime.onInstalled.addListener(() => {
  void pruneExpiredCache();
});

chrome.runtime.onStartup.addListener(() => {
  void pruneExpiredCache();
});
