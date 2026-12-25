import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card,
  type Grade,
} from 'ts-fsrs';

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
  reviewedAt: string;
}

export const REVIEW_LOGS_STORAGE_KEY = 'review-logs';
export const MAX_REVIEW_LOGS = 5000;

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
  if (word.fsrs) {
    return new Date(word.fsrs.due).getTime() <= now.getTime();
  }
  return word.dueInDays <= 0;
}

export function getWordDueInDays(word: Word, now = new Date()): number {
  if (!word.fsrs) return word.dueInDays;
  const diffMs = new Date(word.fsrs.due).getTime() - now.getTime();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 86_400_000);
}

export function previewSchedule(
  word: Word,
  now = new Date(),
): Record<ReviewGrade, { intervalLabel: string; days: number; nextDueIso: string }> {
  const card = toTsFsrsCard(word.fsrs, now);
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

export function gradeWordWithFSRS(
  word: Word,
  grade: ReviewGrade,
  now = new Date(),
): { updatedWord: Word; reviewLog: FSRSReviewLogEntry } {
  const card = toTsFsrsCard(word.fsrs, now);
  const rating = GRADE_TO_RATING[grade];
  const recordLog = scheduler.repeat(card, now);
  const result = recordLog[rating];
  const nextCard = result.card;
  const log = result.log;

  const strength = computeStrengthFromCard(nextCard);
  const status = computeStatusFromCard(nextCard, strength);
  const dueInDays =
    nextCard.due.getTime() <= now.getTime()
      ? 0
      : Math.max(0, Math.ceil((nextCard.due.getTime() - now.getTime()) / 86_400_000));

  const updatedWord: Word = {
    ...word,
    strength,
    status,
    dueInDays,
    lapses: nextCard.lapses,
    fsrs: fromTsFsrsCard(nextCard),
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
    reviewedAt: now.toISOString(),
  };

  return { updatedWord, reviewLog };
}

function normalizePartOfSpeech(raw?: string): Word['partOfSpeech'] {
  const lower = (raw ?? '').toLowerCase();
  if (lower.includes('verb')) return 'verb';
  if (lower.includes('adj')) return 'adjective';
  if (lower.includes('adv')) return 'adverb';
  if (lower.includes('phrase') || lower.includes('idiom')) return 'phrase';
  return 'noun';
}

/**
 * Converts a Vocabuild LookupResult (definitions, translations, examples, language)
 * into a local-first FSRS flashcard without making any additional AI requests.
 */
export function lookupResultToWord(
  result: LookupResult,
  _targetLang: TargetLang,
  source = 'Web lookup',
  now = new Date(),
): Word {
  const primaryMeaning = result.meanings[0];
  const primaryExample = result.examples[0];
  const emptyCard = createEmptyCard(now);

  return {
    id: `w_${now.getTime()}_${result.word.trim().toLowerCase().replace(/\s+/g, '_')}`,
    term: result.word.trim(),
    translation: primaryExample?.translation || primaryMeaning?.definition || '—',
    definition: primaryMeaning?.definition,
    partOfSpeech: normalizePartOfSpeech(primaryMeaning?.part_of_speech),
    example: primaryExample?.sentence ?? '',
    exampleTranslation: primaryExample?.translation,
    language: result.language,
    status: 'new',
    strength: 0,
    dueInDays: 0,
    lapses: 0,
    source,
    tags: [result.language.toLowerCase()],
    fsrs: fromTsFsrsCard(emptyCard),
  };
}
