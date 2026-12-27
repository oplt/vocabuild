import { isLookupResult, lookupWord } from '../lib/api';
import { aiMetrics } from '../lib/ai-metrics';
import {
  lookupMoreExamplesDirect,
  testGroqConnection,
} from '../lib/direct';
import { providerLookupInput } from '../lib/lookup-policy';
import {
  createSingleFlight,
  lookupCacheKey,
  migrateLegacyLookupCache,
  pruneExpiredLookupCache,
  readLookupCache,
  writeLookupCache,
  type LookupCacheIdentity,
} from '../lib/lookup-cache';
import { orchestrateLookup, OrchestratorError } from '../lib/lookup-orchestrator';
import { REVIEW_LOGS_STORAGE_KEY, type FSRSReviewLogEntry } from '../lib/fsrs';
import {
  clearHistory,
  loadHistoryPage,
  loadHistoryWindow,
  recordHistory,
  removeHistoryEntry,
} from '../lib/history';
import { resolveSenseId } from '../lib/word-identity';
import { isTargetLang } from '../lib/settings';
import {
  loadUnifiedSettings,
  normalizeUnifiedSettings,
  type UnifiedSettings,
} from '../lib/settings-repository';
import {
  AIConfigError,
  exampleCountForMode,
  providerCacheIdentity,
  resolveAIProviderConfig,
} from '../lib/ai-policy';
import {
  backfillReviewHistory,
  getReviewHistorySummary,
} from '../lib/review-history';
import { computeLearningStatsFromAggregate, toPopupStats } from '../lib/stats';
import type {
  VocabStatusResponse,
  VocabToggleResponse,
} from '../lib/types';
import {
  getVocabularyAggregate,
  isWordSaved,
  parseWordPayload,
  toggleWordSaved,
} from '../lib/vocab-storage';
import type {
  LookupErrorPayload,
  LookupRequestPayload,
  LookupResponse,
  LookupResult,
  LookupSuccessResponse,
  OpenHistoryDrawerResponse,
  SpeakResponse,
  TargetLang,
  TestConnectionResponse,
} from '../lib/types';

const MAX_WORD_LENGTH = 80;
const MAX_SENTENCE_LENGTH = 2000;
const MAX_CONTEXT_LENGTH = 3000;
const CACHE_PRUNE_ALARM = 'vocabuild-cache-prune';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  sourceLanguageHint?: string;
}

function parseLookupMessage(message: Record<string, unknown>): ParsedLookupMessage | null {
  const word = typeof message.word === 'string' ? message.word.trim() : '';
  const sentence = typeof message.sentence === 'string' ? message.sentence.trim() : '';
  const context = typeof message.context === 'string' ? message.context.trim() : '';
  const rawTargetLang: unknown = message.targetLang;
  const sourceLanguageHint =
    typeof message.sourceLanguage === 'string'
      ? message.sourceLanguage.trim()
      : typeof message.sourceLanguageHint === 'string'
        ? message.sourceLanguageHint.trim()
        : '';

  // Word-only requests are allowed: when sendContext is off, the worker
  // sanitizes sentence/context to empty before the provider call.
  if (!word) return null;
  if (rawTargetLang !== undefined && !isTargetLang(rawTargetLang)) return null;

  return {
    word: word.slice(0, MAX_WORD_LENGTH),
    sentence: sentence.slice(0, MAX_SENTENCE_LENGTH),
    context: context.slice(0, MAX_CONTEXT_LENGTH),
    targetLang: rawTargetLang,
    ...(sourceLanguageHint ? { sourceLanguageHint: sourceLanguageHint.slice(0, 16) } : {}),
  };
}

interface PreparedLookup {
  unified: UnifiedSettings;
  targetLang: TargetLang;
  providerPayload: LookupRequestPayload;
  config: ReturnType<typeof resolveAIProviderConfig>;
  exampleCount: 2 | 5;
}

async function prepareLookup(
  message: Record<string, unknown>,
  mode: 'lookup' | 'more-examples',
): Promise<PreparedLookup | null> {
  const parsed = parseLookupMessage(message);
  if (!parsed) return null;
  const unified = normalizeUnifiedSettings(await loadUnifiedSettings());
  const targetLang = parsed.targetLang ?? unified.translationLanguage;
  const config = resolveAIProviderConfig(unified, { requireApiKey: false });
  const exampleCount = mode === 'more-examples' ? 2 : exampleCountForMode(unified.fastMode);
  const rawPayload: LookupRequestPayload = {
    word: parsed.word,
    sentence: parsed.sentence,
    context: parsed.context,
    target_lang: targetLang,
    ...(exampleCount === 2 ? { exampleCount } : {}),
  };
  const providerPayload = providerLookupInput(rawPayload, unified);
  if (!providerPayload.sentence && !providerPayload.context) {
    providerPayload.sourceLanguageHint = parsed.sourceLanguageHint ?? unified.learningLanguage;
  } else if (parsed.sourceLanguageHint) {
    providerPayload.sourceLanguageHint = parsed.sourceLanguageHint;
  }
  return { unified, targetLang, providerPayload, config, exampleCount };
}

function lookupIdentity(
  prepared: PreparedLookup,
  task: LookupCacheIdentity['task'],
  exampleCount: 2 | 5,
): LookupCacheIdentity {
  const { providerPayload, config, unified, targetLang } = prepared;
  return {
    word: providerPayload.word,
    sentence: providerPayload.sentence,
    context: providerPayload.context,
    targetLang,
    sourceHint: providerPayload.sourceLanguageHint ?? '',
    provider: config.provider,
    model: config.model,
    endpointIdentity: providerCacheIdentity(config),
    generationSettings: task === 'examples' ? 'examples:2048:low' : 'lookup:2048-3072:low',
    contextShared: unified.sendContext,
    task,
    exampleCount,
  };
}

function configErrorResponse(error: unknown): LookupResponse | null {
  if (!(error instanceof AIConfigError)) return null;
  if (error.code === 'provider_unsupported') return failure('provider_unsupported', error.message);
  if (error.code === 'not_configured') return failure('groq_not_configured', error.message);
  return failure('invalid_request', error.message);
}

function orchestratorErrorResponse(error: unknown): LookupResponse | null {
  if (error instanceof OrchestratorError) {
    return failure(error.code as LookupErrorPayload['code'], error.message);
  }
  return null;
}

async function handleLookup(message: Record<string, unknown>): Promise<LookupResponse> {
  try {
    const prepared = await prepareLookup(message, 'lookup');
    if (!prepared) {
      return failure('invalid_request', 'The lookup message was missing a word or language.');
    }
    const identity = lookupIdentity(
      prepared,
      prepared.unified.fastMode ? 'core' : 'full',
      prepared.exampleCount,
    );
    const orchestrated = await orchestrateLookup(identity, prepared.providerPayload, {
      generate: (payload) => lookupWord(prepared.unified.apiBaseUrl, payload),
      recordHistory,
      provider: prepared.config.provider,
      model: prepared.config.model,
    });
    return {
      ...orchestrated.result,
      ok: true,
      cached: orchestrated.cached,
    } satisfies LookupSuccessResponse;
  } catch (error) {
    const response = configErrorResponse(error) ?? orchestratorErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

const moreExamplesBaseFlight = createSingleFlight<LookupResult>();

async function handleMoreExamples(message: Record<string, unknown>): Promise<LookupResponse> {
  try {
    const prepared = await prepareLookup(message, 'more-examples');
    if (!prepared) {
      return failure('invalid_request', 'The lookup message was missing a word or language.');
    }
    const baseIdentity = lookupIdentity(prepared, 'core', 2);
    const baseKey = await lookupCacheKey(baseIdentity);
    const suppliedBase = isLookupResult(message.result) ? message.result : undefined;
    const base = suppliedBase ?? (await moreExamplesBaseFlight(baseKey, async () => {
      const cached = await readLookupCache(baseKey);
      if (cached) return cached.data;
      const core = await lookupWord(prepared.unified.apiBaseUrl, {
        ...prepared.providerPayload,
        exampleCount: 2,
      });
      if (!core.ok) throw new OrchestratorError(core.error.code, core.error.message);
      await writeLookupCache(baseKey, core.data, prepared.targetLang);
      return core.data;
    }));
    const examplesIdentity: LookupCacheIdentity = {
      ...lookupIdentity(prepared, 'examples', 5),
      baseSenseId: resolveSenseId(base),
      baseExampleSentences: base.examples.map((example) => example.sentence),
    };
    const orchestrated = await orchestrateLookup(examplesIdentity, prepared.providerPayload, {
      generate: async (payload) => {
        if (base.examples.length === 5) return { ok: true as const, data: base };
        const additional = await lookupMoreExamplesDirect(payload, base, prepared.config);
        if (!additional.ok) return { ok: false as const, error: additional.error };
        const examples = [...base.examples, ...additional.data];
        if (examples.length !== 5) {
          return {
            ok: false as const,
            error: { code: 'bad_response' as const, message: 'Could not complete five examples.' },
          };
        }
        return { ok: true as const, data: { ...base, examples } };
      },
      recordHistory,
      provider: prepared.config.provider,
      model: prepared.config.model,
    });
    return {
      ...orchestrated.result,
      ok: true,
      cached: orchestrated.cached,
    } satisfies LookupSuccessResponse;
  } catch (error) {
    const response = configErrorResponse(error) ?? orchestratorErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

async function handleTestConnection(): Promise<TestConnectionResponse> {
  return testGroqConnection();
}

function historyNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

async function handleHistoryList(message: Record<string, unknown>) {
  try {
    const entries = message.mode === 'page'
      ? await loadHistoryPage(
          historyNumber(message.limit, 50),
          historyNumber(message.offset, 0),
        )
      : await loadHistoryWindow(historyNumber(message.count, 50));
    return { ok: true as const, entries };
  } catch {
    return { ok: false as const, error: 'Could not read lookup history.' };
  }
}

async function handleHistoryRemove(message: Record<string, unknown>) {
  const identityKey = typeof message.identityKey === 'string' ? message.identityKey.trim() : '';
  if (!identityKey) return { ok: false as const, error: 'Missing history identity.' };
  try {
    await removeHistoryEntry(identityKey);
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: 'Could not remove lookup history entry.' };
  }
}

async function handleHistoryClear() {
  try {
    await clearHistory();
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: 'Could not clear lookup history.' };
  }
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

    let response: OpenHistoryDrawerResponse | undefined;
    try {
      response = (await chrome.tabs.sendMessage(tab.id, {
        type: 'OPEN_HISTORY_DRAWER',
      })) as OpenHistoryDrawerResponse | undefined;
    } catch {
      return {
        ok: false,
        fallback: true,
        error: {
          code: 'unknown',
          message: 'This page does not allow the history drawer.',
        },
      };
    }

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
  } catch (error) {
    console.warn('[Vocabuild] Could not reach the active tab for history.', error);
    return {
      ok: false,
      error: {
        code: 'unknown',
        message: 'Could not reach the active tab to open history.',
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

  const settings = await loadUnifiedSettings();
  const requestedRate = typeof message.rate === 'number' && Number.isFinite(message.rate)
    ? message.rate
    : settings.pronunciationRate;
  const rate = Math.min(2, Math.max(0.5, requestedRate || 1));

  await ensureOffscreenDocument();
  const response = (await chrome.runtime.sendMessage({
    type: 'OFFSCREEN_SPEAK',
    text,
    lang,
    rate,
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

async function handleGetAIMetrics() {
  const settings = await loadUnifiedSettings();
  const analyticsEnabled = Boolean(settings.analytics);
  aiMetrics.setAnalyticsEnabled(analyticsEnabled);
  if (!analyticsEnabled) {
    return { ok: false as const, error: 'Local AI diagnostics are disabled.' };
  }
  // Snapshot contains aggregate counters/timings only, never prompts or keys.
  return { ok: true as const, metrics: aiMetrics.snapshot() };
}

async function handleGetStats() {
  const logsKey = `vocabuild:${REVIEW_LOGS_STORAGE_KEY}`;
  const [stored, unified] = await Promise.all([
    chrome.storage.local.get([logsKey]),
    loadUnifiedSettings(),
  ]);
  const logs = Array.isArray(stored[logsKey])
    ? (stored[logsKey] as FSRSReviewLogEntry[])
    : [];
  try {
    const aggregate = await getVocabularyAggregate();
    await backfillReviewHistory(logs);
    const reviewSummary = await getReviewHistorySummary();
    const stats = computeLearningStatsFromAggregate(
      aggregate,
      logs,
      unified.dailyGoal,
      new Date(),
      undefined,
      reviewSummary,
    );
    return {
      ok: true as const,
      stats: toPopupStats(stats),
    };
  } catch (error) {
    console.warn('[Vocabuild] Could not read stats.', error);
    return { ok: false as const };
  }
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

    if (message.type === 'MORE_EXAMPLES') {
      void handleMoreExamples(message)
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected additional-examples error.', error);
          sendResponse(
            failure('unknown', 'Unexpected extension error while generating more examples.'),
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

    if (message.type === 'HISTORY_LIST') {
      void handleHistoryList(message)
        .then((response) => sendResponse(response))
        .catch(() => sendResponse({ ok: false, error: 'Could not read lookup history.' }));
      return true;
    }

    if (message.type === 'HISTORY_REMOVE') {
      void handleHistoryRemove(message)
        .then((response) => sendResponse(response))
        .catch(() => sendResponse({ ok: false, error: 'Could not remove lookup history entry.' }));
      return true;
    }

    if (message.type === 'HISTORY_CLEAR') {
      void handleHistoryClear()
        .then((response) => sendResponse(response))
        .catch(() => sendResponse({ ok: false, error: 'Could not clear lookup history.' }));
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

    if (message.type === 'GET_AI_METRICS') {
      void handleGetAIMetrics()
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          console.error('[Vocabuild] Unexpected AI metrics error.', error);
          sendResponse({ ok: false, error: 'Could not read AI diagnostics.' });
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

async function ensurePruneAlarm(): Promise<void> {
  try {
    if (!chrome.alarms) return;
    const existing = await chrome.alarms.get(CACHE_PRUNE_ALARM);
    if (!existing) {
      await chrome.alarms.create(CACHE_PRUNE_ALARM, { periodInMinutes: 60 });
    }
  } catch (error) {
    // Lazy expiry reads still work without the alarm.
    console.warn('[Vocabuild] Could not create cache prune alarm.', error);
  }
}

// Ensure the alarm exists whenever the worker starts; do not assume
// perpetual worker uptime. Migration invalidates only old lookup:v2 entries.
void (async () => {
  await migrateLegacyLookupCache();
  await ensurePruneAlarm();
  await pruneExpiredLookupCache();
})();

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await migrateLegacyLookupCache();
    await ensurePruneAlarm();
    await pruneExpiredLookupCache();
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await migrateLegacyLookupCache();
    await ensurePruneAlarm();
    await pruneExpiredLookupCache();
  })();
});

chrome.alarms?.onAlarm?.addListener?.((alarm) => {
  if (alarm.name === CACHE_PRUNE_ALARM) {
    void pruneExpiredLookupCache();
  }
});
