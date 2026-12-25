import { isWordDue } from './fsrs';
import { extensionStorage } from './extension-storage';
import type { Word } from './vocab-data';

export type StoryExerciseType = 'comprehension' | 'grammar';

export interface StoryExercise {
  id: string;
  type: StoryExerciseType;
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
}

export interface GeneratedStory {
  id: string;
  dateKey: string;
  title: string;
  targetLanguage: string;
  level: string;
  paragraphs: string[];
  targetWords: string[];
  coveredWords: string[];
  missingWords: string[];
  coverageRate: number;
  exercises: StoryExercise[];
  generatedAt: string;
  source: 'ai' | 'offline';
}

export const DAILY_STORIES_STORAGE_KEY = 'daily-stories';

const GROQ_URL = 'https://api.groq.com/openai/v1';
const GROQ_MODEL = 'openai/gpt-oss-120b';

const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

const LANGUAGE_NAMES: Record<string, string> = {
  nl: 'Dutch',
  en: 'English',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  ar: 'Arabic',
  zh: 'Chinese',
  ru: 'Russian',
};

/**
 * Step 1: Select 15-30 words that the learner needs to review, prioritizing
 * FSRS due cards, then weak/learning words, then remaining vocabulary.
 */
export function selectDueVocabulary(words: Word[], min = 15, max = 30): Word[] {
  if (words.length === 0) return [];
  const due = words
    .filter((w) => isWordDue(w))
    .sort((a, b) => a.strength - b.strength || b.lapses - a.lapses);

  const selected = new Map<string, Word>();
  for (const w of due) {
    if (selected.size >= max) break;
    selected.set(w.id, w);
  }

  if (selected.size < min) {
    const rest = words
      .filter((w) => !selected.has(w.id))
      .sort((a, b) => a.strength - b.strength || a.dueInDays - b.dueInDays);
    for (const w of rest) {
      if (selected.size >= Math.min(max, Math.max(min, due.length))) break;
      selected.set(w.id, w);
    }
  }

  return Array.from(selected.values()).slice(0, max);
}

/**
 * Step 2: Determine target CEFR level from user preferences or vocabulary strength.
 */
export function determineTargetLevel(words: Word[], preferredLevel?: string): string {
  if (preferredLevel && (CEFR_LEVELS as readonly string[]).includes(preferredLevel)) {
    return preferredLevel;
  }
  if (words.length === 0) return 'B1';
  const avgStrength = words.reduce((sum, w) => sum + w.strength, 0) / words.length;
  if (avgStrength < 25) return 'A2';
  if (avgStrength < 55) return 'B1';
  if (avgStrength < 80) return 'B2';
  return 'C1';
}

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ');
}

/**
 * Step 4: Validate that target vocabulary appears in the generated story
 * (supports exact phrase match or stem prefix for inflected forms).
 */
export function validateTargetWordCoverage(
  paragraphs: string[],
  targetWords: string[],
): { coveredWords: string[]; missingWords: string[]; coverageRate: number } {
  const fullText = normalizeText(paragraphs.join(' '));
  const tokens = fullText.split(/\s+/).filter(Boolean);

  const coveredWords: string[] = [];
  const missingWords: string[] = [];

  for (const term of targetWords) {
    const cleanTerm = normalizeText(term).trim();
    if (!cleanTerm) continue;

    const parts = cleanTerm.split(/\s+/);
    let found = false;

    if (parts.length > 1) {
      // Multi-word phrase: check phrase or head+tail tokens
      const tail = parts[parts.length - 1] ?? '';
      found =
        fullText.includes(cleanTerm) ||
        (tail.length > 3 && tokens.some((tok) => tok.startsWith(tail.slice(0, -1))));
    } else {
      const stem = cleanTerm.length > 4 ? cleanTerm.slice(0, -1) : cleanTerm;
      found = tokens.some((tok) => tok === cleanTerm || (stem.length >= 3 && tok.startsWith(stem)));
    }

    if (found) {
      coveredWords.push(term);
    } else {
      missingWords.push(term);
    }
  }

  const total = coveredWords.length + missingWords.length;
  const coverageRate = total === 0 ? 100 : Math.round((coveredWords.length / total) * 100);
  return { coveredWords, missingWords, coverageRate };
}

async function resolveGroqKey(): Promise<string> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const s = await chrome.storage.local.get(['groqApiKey']);
    const key = String(s.groqApiKey ?? '').trim();
    if (key) return key;
  }
  const fallbackKey = await extensionStorage.get<string>('apiKey', '');
  return fallbackKey.trim();
}

const STORY_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    paragraphs: {
      type: 'array',
      items: { type: 'string' },
    },
    exercises: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['comprehension', 'grammar'] },
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          answerIndex: { type: 'integer' },
          explanation: { type: 'string' },
        },
        required: ['type', 'question', 'options', 'answerIndex', 'explanation'],
        additionalProperties: false,
      },
    },
  },
  required: ['title', 'paragraphs', 'exercises'],
  additionalProperties: false,
} as const;

interface RawStoryPayload {
  title: string;
  paragraphs: string[];
  exercises: Array<{
    type: StoryExerciseType;
    question: string;
    options: string[];
    answerIndex: number;
    explanation: string;
  }>;
}

async function requestStoryFromGroq(
  apiKey: string,
  systemPrompt: string,
  userPayload: Record<string, unknown>,
): Promise<RawStoryPayload> {
  const res = await fetch(`${GROQ_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(25_000),
    body: JSON.stringify({
      model: GROQ_MODEL,
      reasoning_effort: 'low',
      include_reasoning: false,
      max_completion_tokens: 3000,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'daily_story', strict: true, schema: STORY_SCHEMA },
      },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: JSON.stringify(userPayload) },
      ],
    }),
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error('Groq rejected the API key. Check your key in the popup settings.');
  }
  if (res.status === 429) {
    throw new Error('Groq rate limit reached. Wait a moment and try again.');
  }
  if (!res.ok) {
    throw new Error(`Story generation failed (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('AI returned an empty story response.');
  }

  return JSON.parse(content) as RawStoryPayload;
}

function buildOfflineFallbackStory(
  selectedWords: Word[],
  targetLanguage: string,
  level: string,
  dateKey: string,
): GeneratedStory {
  const terms = selectedWords.map((w) => w.term);
  const firstBatch = selectedWords.slice(0, 6);
  const secondBatch = selectedWords.slice(6, 12);
  const thirdBatch = selectedWords.slice(12);

  const joinSentences = (list: Word[], intro: string) => {
    if (list.length === 0) return '';
    const examples = list
      .map((w) => w.example || `${w.term} (${w.translation}).`)
      .join(' ');
    return `${intro} ${examples}`;
  };

  const paragraphs = [
    joinSentences(firstBatch, `Daily ${LANGUAGE_NAMES[targetLanguage] ?? targetLanguage} practice (${level}):`),
    joinSentences(secondBatch, 'In the afternoon:'),
    joinSentences(thirdBatch, 'Looking ahead:'),
  ].filter(Boolean);

  const coverage = validateTargetWordCoverage(paragraphs, terms);
  const first = selectedWords[0];
  const second = selectedWords[1] ?? first;

  const exercises: StoryExercise[] = first
    ? [
        {
          id: 'ex_1',
          type: 'comprehension',
          question: `What does "${first.term}" mean in this story?`,
          options: [
            first.translation,
            second?.translation && second.translation !== first.translation ? second.translation : 'to travel abroad',
            'yesterday morning',
            'a train station',
          ],
          answerIndex: 0,
          explanation: `"${first.term}" means "${first.translation}".`,
        },
      ]
    : [];

  return {
    id: `story_${dateKey}`,
    dateKey,
    title: `Daily Review Story (${level})`,
    targetLanguage,
    level,
    paragraphs: paragraphs.length > 0 ? paragraphs : ['Add words to your vocabulary to generate a personalized story.'],
    targetWords: terms,
    ...coverage,
    exercises,
    generatedAt: new Date().toISOString(),
    source: 'offline',
  };
}

/**
 * Full daily story generation pipeline:
 * 1. Select 15-30 due vocabulary words
 * 2. Determine target CEFR level
 * 3. Generate coherent story + comprehension/grammar exercises
 * 4. Validate target-word coverage (with 1 revision pass if < 80%)
 */
export async function generateDailyStory(
  words: Word[],
  options: { targetLanguage: string; preferredLevel?: string; allowOfflineFallback?: boolean },
): Promise<GeneratedStory> {
  const dateKey = new Date().toISOString().slice(0, 10);
  const selected = selectDueVocabulary(words, 15, 30);
  const level = determineTargetLevel(selected, options.preferredLevel);
  const langName = LANGUAGE_NAMES[options.targetLanguage] ?? options.targetLanguage;
  const targetTerms = selected.map((w) => w.term);

  const apiKey = await resolveGroqKey();
  if (!apiKey) {
    if (options.allowOfflineFallback !== false) {
      return buildOfflineFallbackStory(selected, options.targetLanguage, level, dateKey);
    }
    throw new Error('No Groq API key configured. Add your key in the extension popup settings.');
  }

  const systemPrompt = `You are a ${langName} language tutor creating a daily graded reader story at CEFR level ${level}.
Write a coherent, engaging short story (3-5 paragraphs, ~180-300 words) in ${langName} that naturally incorporates EVERY target word provided.
Also create exactly 4 multiple-choice exercises (2 with type "comprehension" testing story meaning, and 2 with type "grammar" testing word usage/grammar from the story).
Each exercise must have 4 options and a valid 0-based answerIndex (0-3) plus a concise explanation in English.`;

  let raw = await requestStoryFromGroq(apiKey, systemPrompt, {
    targetLanguage: langName,
    level,
    targetWords: selected.map((w) => ({ term: w.term, translation: w.translation, pos: w.partOfSpeech })),
  });

  let coverage = validateTargetWordCoverage(raw.paragraphs, targetTerms);

  // If coverage is below 80% and there are missing words, run one revision pass.
  if (coverage.coverageRate < 80 && coverage.missingWords.length > 0) {
    const revisionPrompt = `Revise the ${langName} story at CEFR ${level} so that it naturally includes these missing target words: ${coverage.missingWords.join(', ')}. Keep the story coherent and keep all 4 exercises accurate.`;
    raw = await requestStoryFromGroq(apiKey, revisionPrompt, {
      previousTitle: raw.title,
      previousParagraphs: raw.paragraphs,
      missingWords: coverage.missingWords,
    });
    coverage = validateTargetWordCoverage(raw.paragraphs, targetTerms);
  }

  const exercises: StoryExercise[] = (raw.exercises ?? []).slice(0, 6).map((ex, idx) => ({
    id: `ex_${idx + 1}`,
    type: ex.type === 'grammar' ? 'grammar' : 'comprehension',
    question: ex.question,
    options: ex.options.slice(0, 4),
    answerIndex: Math.min(Math.max(0, ex.answerIndex), Math.max(0, ex.options.length - 1)),
    explanation: ex.explanation,
  }));

  return {
    id: `story_${dateKey}_${Date.now()}`,
    dateKey,
    title: raw.title || `Daily ${langName} Story`,
    targetLanguage: options.targetLanguage,
    level,
    paragraphs: raw.paragraphs,
    targetWords: targetTerms,
    ...coverage,
    exercises,
    generatedAt: new Date().toISOString(),
    source: 'ai',
  };
}
