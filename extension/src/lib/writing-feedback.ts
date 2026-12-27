import { loadUnifiedSettings } from './settings-repository';
import { findTermMatch, getLanguageDisplayName } from './exercises';
import { extensionStorage } from './extension-storage';
import {
  AI_CONTRACT_VERSION,
  AIConfigError,
  normalizeFeedbackSentence,
  providerCacheIdentity,
  resolveAIProviderConfig,
  type AIProviderConfig,
} from './ai-policy';
import { requestAICompletion } from './ai-client';

export type WritingVerdict = 'correct' | 'partial' | 'incorrect';

export interface WritingFeedback {
  source: 'ai' | 'local';
  verdict: WritingVerdict;
  feedback: string;
  correctedSentence: string;
  suggestions: string[];
  targetWordUsed: boolean;
  note?: string;
}

export interface WritingEvaluationInput {
  sentence: string;
  term: string;
  meaning: string;
  language: string;
  example?: string;
  /** Stable lexical identity used to avoid mixing feedback across senses. */
  senseId?: string;
  lexicalSense?: string;
}

const FEEDBACK_CONTRACT_VERSION = 'writing-feedback-v1';
const FEEDBACK_CACHE_STORAGE_KEY = 'feedback-cache';
const FEEDBACK_CACHE_MAX_ENTRIES = 50;

const LOCAL_NOTE =
  'AI feedback is unavailable right now, so this is a local check of word use, capitalization, punctuation, and sentence length.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildLocalFeedback(input: WritingEvaluationInput, note?: string): WritingFeedback {
  const sentence = input.sentence.trim();
  const term = input.term.trim();
  const meaning = input.meaning.trim();
  const targetWordUsed = Boolean(term) && findTermMatch(sentence, term) !== null;
  const words = sentence.split(/\s+/).filter(Boolean);
  const suggestions: string[] = [];

  if (!targetWordUsed) {
    suggestions.push(
      meaning
        ? `Include the target word "${term}" with its meaning "${meaning}".`
        : `Include the target word "${term}".`,
    );
  }

  const startsLowercase = /^\s*[\p{Ll}]/u.test(sentence);
  if (sentence && startsLowercase) {
    suggestions.push('Start the sentence with a capital letter.');
  }

  const hasEndingPunctuation = /[.!?…。！？]\s*$/u.test(sentence);
  if (sentence && !hasEndingPunctuation) {
    suggestions.push('End the sentence with punctuation (. ! ?).');
  }

  if (sentence && words.length < 4) {
    suggestions.push('Add more detail so the sentence has at least 4 words.');
  }

  let correctedSentence = sentence;
  if (correctedSentence) {
    if (startsLowercase) {
      correctedSentence = correctedSentence.replace(/(\p{L})/u, (letter) => letter.toLocaleUpperCase());
    }
    if (!hasEndingPunctuation) {
      correctedSentence = `${correctedSentence}.`;
    }
  }

  let verdict: WritingVerdict;
  let feedback: string;
  if (!targetWordUsed) {
    verdict = 'incorrect';
    feedback = term
      ? `I couldn't find "${term}" in your sentence. Try writing a complete sentence that uses "${term}" to mean "${meaning}".`
      : 'Add the target word to your sentence and try again.';
  } else if (suggestions.length > 0) {
    verdict = 'partial';
    feedback = `You used "${term}", but the sentence can be improved. Check the suggestions below.`;
  } else {
    // Local checks only verify formatting (capitalization, punctuation, length,
    // target-word presence). They are not semantic or grammar verification.
    verdict = 'partial';
    feedback = `Basic checks passed for "${term}" (local check only — not grammar verification).`;
  }

  return {
    source: 'local',
    verdict,
    feedback,
    correctedSentence,
    suggestions,
    targetWordUsed,
    ...(note ? { note } : {}),
  };
}

const FEEDBACK_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['correct', 'partial', 'incorrect'] },
    feedback: { type: 'string' },
    correctedSentence: { type: 'string' },
    suggestions: { type: 'array', items: { type: 'string' } },
    targetWordUsed: { type: 'boolean' },
  },
  required: ['verdict', 'feedback', 'correctedSentence', 'suggestions', 'targetWordUsed'],
  additionalProperties: false,
} as const;

function parseFeedbackContent(
  content: string,
  fallbackSentence: string,
): Omit<WritingFeedback, 'source' | 'note'> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const verdict = parsed.verdict;
  if (verdict !== 'correct' && verdict !== 'partial' && verdict !== 'incorrect') return null;

  const feedback = typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '';
  if (!feedback) return null;

  const corrected =
    typeof parsed.correctedSentence === 'string' && parsed.correctedSentence.trim()
      ? parsed.correctedSentence.trim()
      : fallbackSentence;
  const suggestions = Array.isArray(parsed.suggestions)
    ? parsed.suggestions
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];

  return {
    verdict,
    feedback,
    correctedSentence: corrected,
    suggestions,
    targetWordUsed: typeof parsed.targetWordUsed === 'boolean' ? parsed.targetWordUsed : false,
  };
}

interface FeedbackCacheEntry {
  feedback: WritingFeedback;
  updatedAt: number;
}

type FeedbackCache = Record<string, FeedbackCacheEntry>;

function isWritingFeedback(value: unknown): value is WritingFeedback {
  if (!isRecord(value) || value.source !== 'ai') return false;
  return (
    (value.verdict === 'correct' || value.verdict === 'partial' || value.verdict === 'incorrect') &&
    typeof value.feedback === 'string' &&
    typeof value.correctedSentence === 'string' &&
    Array.isArray(value.suggestions) &&
    value.suggestions.every((item) => typeof item === 'string') &&
    typeof value.targetWordUsed === 'boolean'
  );
}

function sanitizeFeedbackCache(raw: unknown): FeedbackCache {
  if (!isRecord(raw)) return {};
  const result: FeedbackCache = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (
      isRecord(entry) &&
      typeof entry.updatedAt === 'number' &&
      Number.isFinite(entry.updatedAt) &&
      isWritingFeedback(entry.feedback)
    ) {
      result[key] = { feedback: entry.feedback, updatedAt: entry.updatedAt };
    }
  }
  return result;
}

async function readFeedbackCache(): Promise<FeedbackCache> {
  try {
    return sanitizeFeedbackCache(
      await extensionStorage.get<unknown>(FEEDBACK_CACHE_STORAGE_KEY, {}),
    );
  } catch {
    return {};
  }
}

async function writeFeedbackCache(key: string, feedback: WritingFeedback): Promise<void> {
  await extensionStorage.update<FeedbackCache>(FEEDBACK_CACHE_STORAGE_KEY, {}, (current) => {
    const entries = sanitizeFeedbackCache(current);
    entries[key] = { feedback, updatedAt: Date.now() };
    const bounded = Object.entries(entries)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, FEEDBACK_CACHE_MAX_ENTRIES);
    return Object.fromEntries(bounded);
  });
}

function feedbackCacheKey(
  input: WritingEvaluationInput,
  sentence: string,
  config: AIProviderConfig,
): string {
  return JSON.stringify([
    FEEDBACK_CONTRACT_VERSION,
    AI_CONTRACT_VERSION,
    config.provider,
    config.model,
    providerCacheIdentity(config),
    'feedback:800:low',
    normalizeFeedbackSentence(sentence),
    input.term.normalize('NFC').trim(),
    input.meaning.normalize('NFC').trim(),
    input.language.trim().toLowerCase(),
    input.senseId?.normalize('NFC').trim() ?? '',
    input.lexicalSense?.normalize('NFC').trim() ?? '',
    (input.example ?? '').normalize('NFC').trim(),
  ]);
}

async function requestFeedbackFromAI(
  config: AIProviderConfig,
  input: WritingEvaluationInput,
  sentence: string,
): Promise<Omit<WritingFeedback, 'source' | 'note'>> {
  const systemPrompt =
    'You are a concise, encouraging language tutor. Evaluate the learner sentence for correct use of the target word, grammar, and natural phrasing. Reply with JSON only: verdict is "correct" when the sentence is accurate and uses the target word, "partial" when understandable but with issues, "incorrect" when the target word is missing or the sentence is not understandable. Keep feedback to 1-2 sentences. Provide a corrected sentence, up to 3 short suggestions, and whether the target word was used.';
  const completion = await requestAICompletion({
    task: 'feedback',
    config,
    systemPrompt,
    userPayload: {
      targetWord: input.term,
      meaning: input.meaning,
      language: getLanguageDisplayName(input.language),
      sentence,
      example: input.example ?? '',
      ...(input.senseId ? { senseId: input.senseId } : {}),
      ...(input.lexicalSense ? { lexicalSense: input.lexicalSense } : {}),
    },
    schema: FEEDBACK_SCHEMA,
    schemaName: 'writing_feedback',
    timeoutMs: 20_000,
    queueTimeoutMs: 5_000,
    totalTimeoutMs: 20_000,
    maxCompletionTokens: 800,
    reasoningEffort: 'low',
    includeReasoning: false,
    priority: 'interactive',
    maxRetries: 1,
  });
  if (completion.finishReason === 'length') {
    throw new Error('Writing feedback reached the output limit.');
  }
  if (completion.refusal) throw new Error('The AI provider refused writing feedback.');
  const parsed = parseFeedbackContent(completion.content, sentence);
  if (!parsed) throw new Error('Invalid writing feedback response.');
  return parsed;
}

const feedbackFlights = new Map<string, Promise<WritingFeedback>>();

export async function evaluateWriting(input: WritingEvaluationInput): Promise<WritingFeedback> {
  const sentence = normalizeFeedbackSentence(input.sentence);
  if (!sentence) return buildLocalFeedback(input, LOCAL_NOTE);

  let config: AIProviderConfig | null = null;
  try {
    config = resolveAIProviderConfig(await loadUnifiedSettings());
  } catch (error) {
    if (error instanceof AIConfigError && error.code === 'not_configured') {
      return buildLocalFeedback(input, LOCAL_NOTE);
    }
    const detail = error instanceof Error ? error.message : 'AI provider is unavailable.';
    return buildLocalFeedback(input, `${detail} ${LOCAL_NOTE}`);
  }
  if (!config) return buildLocalFeedback(input, LOCAL_NOTE);

  const key = feedbackCacheKey(input, sentence, config);
  const cached = await readFeedbackCache();
  if (cached[key]) return cached[key].feedback;
  const existing = feedbackFlights.get(key);
  if (existing) return existing;

  const pending = (async (): Promise<WritingFeedback> => {
    // Recheck inside the flight so concurrent identical requests share one
    // provider call and one cache write.
    const latest = await readFeedbackCache();
    if (latest[key]) return latest[key].feedback;
    try {
      const response = await requestFeedbackFromAI(config, input, sentence);
      const feedback: WritingFeedback = { source: 'ai', ...response };
      try {
        await writeFeedbackCache(key, feedback);
      } catch {
        // A storage quota/private-mode failure must not discard valid feedback.
      }
      return feedback;
    } catch {
      return buildLocalFeedback(input, LOCAL_NOTE);
    }
  })().finally(() => {
    if (feedbackFlights.get(key) === pending) feedbackFlights.delete(key);
  });
  feedbackFlights.set(key, pending);
  return pending;
}
