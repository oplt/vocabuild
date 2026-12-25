import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card,
  type Grade,
} from 'ts-fsrs';

import { getContextualTranslation } from './lookup';
import type { LookupResult, TargetLang } from './types';
import type { SerializedFSRSCard, Word, WordStatus } from './vocab-data';

export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy';

export interface FSRSReviewLogEntry {
  id: string;
  wordId: string;
  term: string;
  rating: ReviewGrade;
  state: number;
  due: string;
  stability: number;
  difficulty: number;
  scheduledDays: number;
  durationMs?: number;
  reviewedAt: string;
}

export type ExerciseAttemptKind =
  | 'cloze'
  | 'comprehension'
  | 'grammar'
  | 'translation-recall'
  | 'sentence-completion'
  | 'listening-spelling'
  | 'synonym-matching'
  | 'grammatical-inflection'
  | 'free-writing';

export interface ExerciseAttemptEntry {
  id: string;
  type: ExerciseAttemptKind;
  term?: string;
  wordId?: string;
  correct: boolean;
  wordType?: Word['partOfSpeech'];
  durationMs?: number;
  attemptedAt: string;
}

export const REVIEW_LOGS_STORAGE_KEY = 'review-logs';
export const MAX_REVIEW_LOGS = 5000;
export const EXERCISE_ATTEMPTS_STORAGE_KEY = 'exercise-attempts';
export const MAX_EXERCISE_ATTEMPTS = 5000;

const scheduler = fsrs({
  enable_fuzz: true,
  enable_short_term: true,
});

const GRADE_TO_RATING: Record<ReviewGrade, Grade> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

const DAY_MS = 86_400_000;

export function toTsFsrsCard(serialized?: SerializedFSRSCard, now = new Date()): Card {
  if (!serialized) {
    return createEmptyCard(now);
  }
  return {
    due: new Date(serialized.due),
    stability: serialized.stability,
    difficulty: serialized.difficulty,
    scheduled_days: serialized.scheduled_days,
    learning_steps: serialized.learning_steps,
    reps: serialized.reps,
    lapses: serialized.lapses,
    state: serialized.state as State,
    last_review: serialized.last_review ? new Date(serialized.last_review) : undefined,
  };
}

export function fromTsFsrsCard(card: Card): SerializedFSRSCard {
  return {
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    ...(card.last_review ? { last_review: card.last_review.toISOString() } : {}),
  };
}

export function createNewWordCard(now = new Date()): SerializedFSRSCard {
  return fromTsFsrsCard(createEmptyCard(now));
}

/** A card is valid when every numeric field is finite and its dates parse. */
function isValidSerializedCard(card?: SerializedFSRSCard): card is SerializedFSRSCard {
  if (!card) return false;
  const numbers = [
    card.stability,
    card.difficulty,
    card.scheduled_days,
    card.learning_steps,
    card.reps,
    card.lapses,
    card.state,
  ];
  if (!numbers.every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
  if (!Number.isFinite(new Date(card.due).getTime())) return false;
  if (card.last_review && !Number.isFinite(new Date(card.last_review).getTime())) return false;
  return card.state >= State.New && card.state <= State.Relearning;
}

/** Inverse of `computeStrengthFromCard`, so legacy mastery maps onto stability. */
function stabilityFromStrength(strength: number): number {
  const clamped = Math.min(100, Math.max(0, strength));
  return Math.expm1((clamped / 100) * Math.log1p(60));
}

function difficultyFromStrength(strength: number): number {
  const clamped = Math.min(100, Math.max(0, strength));
  return Math.min(10, Math.max(1, 9 - (clamped / 100) * 7));
}

/**
 * Returns a valid FSRS card for a word. Words saved before FSRS state existed
 * are migrated from their legacy fields (status, strength, dueInDays) instead
 * of being reset to a brand-new card.
 */
export function migrateWordCard(word: Word, now = new Date()): SerializedFSRSCard {
  if (isValidSerializedCard(word.fsrs)) return word.fsrs;
  if (word.status === 'new') {
    return createNewWordCard(now);
  }
  const remainingDays = Math.max(0, Math.round(word.dueInDays ?? 0));
  return {
    due: new Date(now.getTime() + remainingDays * DAY_MS).toISOString(),
    stability: Math.max(0.1, stabilityFromStrength(word.strength)),
    difficulty: difficultyFromStrength(word.strength),
    scheduled_days: remainingDays,
    learning_steps: 0,
    reps: word.status === 'mastered' ? 2 : 1,
    lapses: Math.max(0, word.lapses ?? 0),
    state: word.status === 'mastered' ? State.Review : State.Learning,
  };
}

function dueInDaysFromCard(card: SerializedFSRSCard, now: Date): number {
  const diffMs = new Date(card.due).getTime() - now.getTime();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / DAY_MS);
}

/**
 * Ensures a word holds a valid FSRS card and a `dueInDays` value derived from
 * that card's absolute due timestamp. Idempotent: returns the same object when
 * nothing needs to change.
 */
export function normalizeWord(word: Word, now = new Date()): Word {
  const card = migrateWordCard(word, now);
  const dueInDays = dueInDaysFromCard(card, now);
  if (card === word.fsrs && dueInDays === word.dueInDays) return word;
  return { ...word, fsrs: card, dueInDays };
}

function getWordCard(word: Word, now = new Date()): Card {
  return toTsFsrsCard(migrateWordCard(word, now), now);
}

export function formatInterval(due: Date, now: Date): string {
  const diffMs = Math.max(0, due.getTime() - now.getTime());
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(diffMs / 86_400_000);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo`;
  const years = Math.round(days / 365);
  return `${years}y`;
}

function computeStrengthFromCard(card: Card): number {
  if (card.state === State.New) return 0;
  // Map stability (in days) to a 0-100 mastery score smoothly.
  const stabilityScore = Math.min(100, Math.round((Math.log1p(card.stability) / Math.log1p(60)) * 100));
  if (card.state === State.Learning || card.state === State.Relearning) {
    return Math.max(15, Math.min(70, stabilityScore));
  }
  return Math.max(40, stabilityScore);
}

function computeStatusFromCard(card: Card, strength: number): WordStatus {
  if (card.state === State.New) return 'new';
  if (card.state === State.Review && (card.scheduled_days >= 14 || strength >= 85)) {
    return 'mastered';
  }
  return 'learning';
}

export function isWordDue(word: Word, now = new Date()): boolean {
  return new Date(migrateWordCard(word, now).due).getTime() <= now.getTime();
}

export function getWordDueInDays(word: Word, now = new Date()): number {
  return dueInDaysFromCard(migrateWordCard(word, now), now);
}

export function previewSchedule(
  word: Word,
  now = new Date(),
): Record<ReviewGrade, { intervalLabel: string; days: number; nextDueIso: string }> {
  const card = getWordCard(word, now);
  const recordLog = scheduler.repeat(card, now);

  const build = (grade: ReviewGrade) => {
    const item = recordLog[GRADE_TO_RATING[grade]];
    return {
      intervalLabel: formatInterval(item.card.due, now),
      days: item.card.scheduled_days,
      nextDueIso: item.card.due.toISOString(),
    };
  };

  return {
    again: build('again'),
    hard: build('hard'),
    good: build('good'),
    easy: build('easy'),
  };
}

export function getWordRetrievability(word: Word, now = new Date()): number {
  const card = toTsFsrsCard(word.fsrs, now);
  if (card.state === State.New) return 0;
  return scheduler.retrievability(card, now);
}

export function gradeWordWithFSRS(
  word: Word,
  grade: ReviewGrade,
  now = new Date(),
  durationMs?: number,
): { updatedWord: Word; reviewLog: FSRSReviewLogEntry } {
  const card = getWordCard(word, now);
  const rating = GRADE_TO_RATING[grade];
  const recordLog = scheduler.repeat(card, now);
  const result = recordLog[rating];
  const nextCard = result.card;
  const log = result.log;

  const strength = computeStrengthFromCard(nextCard);
  const status = computeStatusFromCard(nextCard, strength);
  const serializedCard = fromTsFsrsCard(nextCard);

  const updatedWord: Word = {
    ...word,
    strength,
    status,
    dueInDays: dueInDaysFromCard(serializedCard, now),
    lapses: nextCard.lapses,
    fsrs: serializedCard,
  };

  const reviewLog: FSRSReviewLogEntry = {
    id: `rl_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
    wordId: word.id,
    term: word.term,
    rating: grade,
    state: log.state,
    due: log.due.toISOString(),
    stability: log.stability,
    difficulty: log.difficulty,
    scheduledDays: log.scheduled_days,
    ...(typeof durationMs === 'number' && Number.isFinite(durationMs) ? { durationMs } : {}),
    reviewedAt: now.toISOString(),
  };

  return { updatedWord, reviewLog };
}

const PART_OF_SPEECH_ALIASES: Readonly<Record<string, Word['partOfSpeech']>> = {
  // Nouns
  noun: 'noun',
  nouns: 'noun',
  'proper noun': 'noun',
  'common noun': 'noun',
  substantive: 'noun',
  substantief: 'noun',
  substantiv: 'noun',
  substantivo: 'noun',
  substantif: 'noun',
  zelfstandig: 'noun',
  'zelfstandig naamwoord': 'noun',
  nom: 'noun',
  nomen: 'noun',
  существительное: 'noun',
  существительные: 'noun',
  // Verbs
  verb: 'verb',
  verbs: 'verb',
  'phrasal verb': 'verb',
  werkwoord: 'verb',
  werkwoorden: 'verb',
  verbe: 'verb',
  verbo: 'verb',
  verbum: 'verb',
  глагол: 'verb',
  глаголы: 'verb',
  // Adjectives
  adj: 'adjective',
  adjective: 'adjective',
  adjectives: 'adjective',
  adjectief: 'adjective',
  adjectif: 'adjective',
  bijvoeglijk: 'adjective',
  'bijvoeglijk naamwoord': 'adjective',
  adjetivo: 'adjective',
  adjetiva: 'adjective',
  adjetivos: 'adjective',
  adjetivas: 'adjective',
  aggettivo: 'adjective',
  aggettivi: 'adjective',
  прилагательное: 'adjective',
  прилагательные: 'adjective',
  // Adverbs
  adv: 'adverb',
  adverb: 'adverb',
  adverbs: 'adverb',
  adverbium: 'adverb',
  bijwoord: 'adverb',
  adverbe: 'adverb',
  adverbio: 'adverb',
  avverbio: 'adverb',
  avverbi: 'adverb',
  наречие: 'adverb',
  наречия: 'adverb',
  // Phrases
  phrase: 'phrase',
  phrases: 'phrase',
  idiom: 'phrase',
  idioms: 'phrase',
  'idiomatic expression': 'phrase',
  expression: 'phrase',
  expressions: 'phrase',
  uitdrukking: 'phrase',
  uitdrukkingen: 'phrase',
  locution: 'phrase',
  locuciones: 'phrase',
  locuzione: 'phrase',
  locuzioni: 'phrase',
  frase: 'phrase',
  frases: 'phrase',
  выражение: 'phrase',
  выражения: 'phrase',
  // Explicitly unrecognized
  unknown: 'unknown',
  other: 'unknown',
}

function normalizePartOfSpeech(raw?: string): Word['partOfSpeech'] {
  const normalized = (raw ?? '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!normalized) return 'unknown';

  const padded = ` ${normalized} `;
  const aliases = Object.keys(PART_OF_SPEECH_ALIASES).sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    if (padded.includes(` ${alias} `)) {
      const mapped = PART_OF_SPEECH_ALIASES[alias];
      if (mapped) return mapped;
    }
  }
  return 'unknown';
}

function normalizeIdentityPart(value?: string): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function buildWordIdentityKey(parts: {
  sourceLanguage?: string;
  targetLanguage?: string;
  lemma: string;
  sense?: string;
}): string {
  return [
    normalizeIdentityPart(parts.sourceLanguage),
    normalizeIdentityPart(parts.targetLanguage),
    normalizeIdentityPart(parts.lemma),
    normalizeIdentityPart(parts.sense),
  ].join('|');
}

export function buildLookupIdentityKey(result: LookupResult, targetLang: TargetLang): string {
  const lemma = result.word;
  const sense =
    result.sense_summary?.trim() ||
    result.entry?.definition?.trim() ||
    result.meanings[0]?.definition?.trim() ||
    getContextualTranslation(result) ||
    '';
  return buildWordIdentityKey({
    sourceLanguage: result.language,
    targetLanguage: targetLang,
    lemma,
    sense,
  });
}

export function getWordIdentityKey(word: Word): string {
  if (word.identityKey) return word.identityKey;
  return buildWordIdentityKey({
    sourceLanguage: word.language,
    targetLanguage: word.targetLanguage,
    lemma: word.term,
    sense: word.sense ?? word.definition ?? word.translation,
  });
}

/**
 * Converts a Vocabuild LookupResult (definitions, translations, examples, language)
 * into a local-first FSRS flashcard without making any additional AI requests.
 */
export function lookupResultToWord(
  result: LookupResult,
  targetLang: TargetLang,
  source = 'Web lookup',
  now = new Date(),
): Word {
  const primaryMeaning = result.meanings[0];
  const primaryExample = result.examples[0];
  const entry = result.entry ?? undefined;
  const translation = getContextualTranslation(result);
  const definition = entry?.definition?.trim() || primaryMeaning?.definition?.trim();
  const sense = result.sense_summary?.trim() || definition || translation;
  const identityKey = buildLookupIdentityKey(result, targetLang);

  return {
    id: `w_${now.getTime()}_${result.word.trim().toLowerCase().replace(/\s+/g, '_')}`,
    term: result.word.trim(),
    translation: translation || '—',
    ...(definition ? { definition } : {}),
    ...(sense ? { sense } : {}),
    partOfSpeech: normalizePartOfSpeech(entry?.part_of_speech || primaryMeaning?.part_of_speech),
    example: primaryExample?.sentence ?? '',
    exampleTranslation: primaryExample?.translation,
    language: result.language,
    targetLanguage: targetLang,
    identityKey,
    status: 'new',
    strength: 0,
    dueInDays: 0,
    lapses: 0,
    source,
    tags: [result.language.toLowerCase()],
    fsrs: createNewWordCard(now),
  };
}
