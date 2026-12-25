import { extensionStorage } from './extension-storage';
import { findTermMatch, getLanguageDisplayName } from './exercises';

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
}

const GROQ_URL = 'https://api.groq.com/openai/v1';
const GROQ_MODEL = 'openai/gpt-oss-120b';

const LOCAL_NOTE =
  'AI feedback is unavailable right now, so this is a local check of word use, capitalization, punctuation, and sentence length.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractKey(value: unknown): string {
  if (typeof value !== 'string') return '';
  let candidate = value.trim();
  if (!candidate) return '';
  if (candidate.startsWith('"') || candidate.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === 'string') return parsed.trim();
      if (isRecord(parsed)) {
        const nested = parsed.groqApiKey ?? parsed.apiKey ?? parsed.key;
        if (typeof nested === 'string') return nested.trim();
      }
    } catch {
      // Not JSON; use the raw string.
    }
  }
  return candidate;
}

export async function getGroqApiKey(): Promise<string> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get([
        'groqApiKey',
        'vocabuild:apiKey',
        'vocabuild:groqApiKey',
      ]);
      for (const key of ['groqApiKey', 'vocabuild:apiKey', 'vocabuild:groqApiKey']) {
        const candidate = extractKey(stored[key]);
        if (candidate) return candidate;
      }
    } catch {
      // Fall through to storage adapters.
    }
  }

  try {
    const candidate = extractKey(await extensionStorage.get<unknown>('apiKey', ''));
    if (candidate) return candidate;
  } catch {
    // Fall through to localStorage.
  }

  if (typeof window !== 'undefined') {
    try {
      for (const key of ['groqApiKey', 'vocabuild:groqApiKey', 'vocabuild:apiKey', 'apiKey']) {
        const candidate = extractKey(window.localStorage.getItem(key));
        if (candidate) return candidate;
      }
    } catch {
      // Storage may be unavailable in some preview environments.
    }
  }

  return '';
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
    verdict = 'correct';
    feedback = `Great job! You used "${term}" naturally in a complete sentence.`;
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

async function requestFeedbackFromGroq(
  apiKey: string,
  input: WritingEvaluationInput,
  sentence: string,
): Promise<Omit<WritingFeedback, 'source' | 'note'>> {
  const systemPrompt =
    'You are a concise, encouraging language tutor. Evaluate the learner sentence for correct use of the target word, grammar, and natural phrasing. Reply with JSON only: verdict is "correct" when the sentence is accurate and uses the target word, "partial" when understandable but with issues, "incorrect" when the target word is missing or the sentence is not understandable. Keep feedback to 1-2 sentences. Provide a corrected sentence, up to 3 short suggestions, and whether the target word was used.';

  const res = await fetch(`${GROQ_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      model: GROQ_MODEL,
      reasoning_effort: 'low',
      include_reasoning: false,
      max_completion_tokens: 800,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'writing_feedback', strict: true, schema: FEEDBACK_SCHEMA },
      },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: JSON.stringify({
            targetWord: input.term,
            meaning: input.meaning,
            language: getLanguageDisplayName(input.language),
            sentence,
            example: input.example ?? '',
          }),
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`Writing feedback request failed (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty writing feedback response.');

  const parsed = parseFeedbackContent(content, sentence);
  if (!parsed) throw new Error('Invalid writing feedback response.');
  return parsed;
}

export async function evaluateWriting(input: WritingEvaluationInput): Promise<WritingFeedback> {
  const sentence = input.sentence.trim();
  if (!sentence) {
    return buildLocalFeedback(input, LOCAL_NOTE);
  }

  const apiKey = await getGroqApiKey();
  if (!apiKey) {
    return buildLocalFeedback(input, LOCAL_NOTE);
  }

  try {
    const response = await requestFeedbackFromGroq(apiKey, input, sentence);
    return { source: 'ai', ...response };
  } catch {
    return buildLocalFeedback(input, LOCAL_NOTE);
  }
}
