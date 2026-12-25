import { normalizeHistoryWordKey, parseHistoryEntries } from './history';
import { getContextualTranslation } from './lookup';
import type { Word } from './vocab-data';

export const EXERCISE_TYPES = [
  'translation-recall',
  'sentence-completion',
  'listening-spelling',
  'synonym-matching',
  'grammatical-inflection',
  'free-writing',
] as const;

export type ExerciseType = (typeof EXERCISE_TYPES)[number];

interface ExerciseExample {
  sentence: string;
  translation?: string;
}

export interface ExerciseWord {
  term: string;
  translation: string;
  definition: string;
  example: string;
  exampleTranslation?: string;
  examples: ExerciseExample[];
  language: string;
  partOfSpeech?: string;
  source: 'history' | 'vocabulary';
  lookedUpAt?: number;
}

export interface TermMatch {
  start: number;
  end: number;
  matched: string;
}

export interface TranslationRecallExercise {
  id: string;
  type: 'translation-recall';
  direction: 'term-to-translation' | 'translation-to-term';
  prompt: string;
  answer: string;
  term: string;
  translation: string;
  language: string;
  hint: string;
}

export interface SentenceCompletionExercise {
  id: string;
  type: 'sentence-completion';
  term: string;
  before: string;
  after: string;
  answer: string;
  fullSentence: string;
  hint: string;
  language: string;
}

export interface ListeningSpellingExercise {
  id: string;
  type: 'listening-spelling';
  answer: string;
  term: string;
  language: string;
  hint: string;
  example: string;
}

interface SynonymMatchItem {
  id: string;
  term: string;
  meaning: string;
}

export interface SynonymMatchingExercise {
  id: string;
  type: 'synonym-matching';
  pairs: SynonymMatchItem[];
  rightColumn: SynonymMatchItem[];
}

export interface GrammaticalInflectionExercise {
  id: string;
  type: 'grammatical-inflection';
  lemma: string;
  before: string;
  after: string;
  answer: string;
  fullSentence: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  language: string;
}

export interface FreeWritingExercise {
  id: string;
  type: 'free-writing';
  term: string;
  meaning: string;
  prompt: string;
  language: string;
}

export type Exercise =
  | TranslationRecallExercise
  | SentenceCompletionExercise
  | ListeningSpellingExercise
  | SynonymMatchingExercise
  | GrammaticalInflectionExercise
  | FreeWritingExercise;

export type ExerciseMap = Record<ExerciseType, Exercise[]>;

const TRANSLATION_LIMIT = 10;
const COMPLETION_LIMIT = 10;
const LISTENING_LIMIT = 10;
const WRITING_LIMIT = 6;
const MATCHING_PUZZLE_LIMIT = 3;
const MAX_GROUP_SIZE = 4;

function nonEmpty(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Merges lookup history with saved vocabulary. History entries are the primary
 * source; saved vocabulary is used to enrich matches and as a graceful fallback
 * when no browsing history exists yet.
 */
export function collectEncounteredWords(
  rawHistory: unknown,
  savedWords: Word[],
  fallbackLanguage?: string,
): ExerciseWord[] {
  const history = parseHistoryEntries(rawHistory);
  const savedByTerm = new Map<string, Word>();
  for (const word of savedWords) {
    const key = normalizeHistoryWordKey(word.term);
    if (key && !savedByTerm.has(key)) savedByTerm.set(key, word);
  }

  const collected: ExerciseWord[] = [];
  const seen = new Set<string>();

  for (const entry of history) {
    const term = entry.word.trim();
    const key = normalizeHistoryWordKey(term);
    if (!term || !key || seen.has(key)) continue;

    const saved = savedByTerm.get(key);
    const result = entry.result;

    const translation =
      getContextualTranslation(result) ||
      nonEmpty(saved?.translation);
    if (!translation) continue;

    const examples: ExerciseExample[] = [];
    const exampleSeen = new Set<string>();
    const addExample = (sentence: string | undefined, exampleTranslation?: string) => {
      const cleanSentence = nonEmpty(sentence);
      const cleanTranslation = nonEmpty(exampleTranslation);
      const exampleKey = cleanSentence.toLocaleLowerCase();
      if (!cleanSentence || exampleSeen.has(exampleKey)) return;
      exampleSeen.add(exampleKey);
      examples.push(
        cleanTranslation ? { sentence: cleanSentence, translation: cleanTranslation } : { sentence: cleanSentence },
      );
    };

    for (const example of result?.examples ?? []) {
      addExample(example?.sentence, example?.translation);
    }
    if (saved) addExample(saved.example, saved.exampleTranslation);

    const primaryExample = examples[0];
    const definition =
      nonEmpty(result?.entry?.definition) ||
      nonEmpty(result?.meanings?.[0]?.definition) ||
      nonEmpty(saved?.definition) ||
      translation;
    const partOfSpeech =
      nonEmpty(result?.entry?.part_of_speech) ||
      nonEmpty(result?.meanings?.[0]?.part_of_speech) ||
      nonEmpty(saved?.partOfSpeech);

    seen.add(key);
    collected.push({
      term,
      translation,
      definition,
      example: primaryExample?.sentence ?? '',
      ...(primaryExample?.translation ? { exampleTranslation: primaryExample.translation } : {}),
      examples,
      language:
        nonEmpty(result?.language) ||
        nonEmpty(saved?.language) ||
        entry.targetLang ||
        fallbackLanguage ||
        'nl',
      ...(partOfSpeech ? { partOfSpeech } : {}),
      source: 'history',
      lookedUpAt: entry.lookedUpAt,
    });
  }

  if (collected.length > 0) return collected;

  for (const word of savedWords) {
    const term = word.term.trim();
    const key = normalizeHistoryWordKey(term);
    const translation = nonEmpty(word.translation);
    if (!term || !key || !translation || seen.has(key)) continue;

    const examples: ExerciseExample[] = [];
    const exampleSentence = nonEmpty(word.example);
    const exampleTranslation = nonEmpty(word.exampleTranslation);
    if (exampleSentence) {
      examples.push(
        exampleTranslation ? { sentence: exampleSentence, translation: exampleTranslation } : { sentence: exampleSentence },
      );
    }

    seen.add(key);
    collected.push({
      term,
      translation,
      definition: nonEmpty(word.definition) || translation,
      example: exampleSentence,
      ...(exampleTranslation ? { exampleTranslation } : {}),
      examples,
      language: nonEmpty(word.language) || fallbackLanguage || 'nl',
      ...(nonEmpty(word.partOfSpeech) ? { partOfSpeech: nonEmpty(word.partOfSpeech) } : {}),
      source: 'vocabulary',
    });
  }

  return collected;
}

export function getLanguageDisplayName(language: string): string {
  const code = language.trim();
  if (!code) return 'Unknown';
  try {
    const display = new Intl.DisplayNames(['en'], { type: 'language' });
    const name = display.of(code);
    if (name && name.toLocaleLowerCase() !== code.toLocaleLowerCase()) return name;
  } catch {
    // Fall through for full language names or unsupported codes.
  }
  if (code.length > 3) return code.charAt(0).toLocaleUpperCase() + code.slice(1);
  return code.toLocaleUpperCase();
}

export function normalizeAnswer(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^to\s+/, '')
    .trim();
}

export function answerMatches(expected: string, actual: string): boolean {
  const user = normalizeAnswer(actual);
  if (!user) return false;

  const candidates = expected
    .split(/[,/;|]/)
    .map((part) => normalizeAnswer(part))
    .filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === user || formsOverlap(candidate, user)) return true;
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STEM_SUFFIXES = [
  'heden',
  'ingen',
  'ende',
  'ste',
  'ers',
  'ing',
  'ed',
  'de',
  'te',
  'st',
  'er',
  'en',
  'es',
  's',
  'n',
  'e',
  't',
] as const;

function foldWord(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase();
}

function wordForms(value: string): Set<string> {
  const folded = foldWord(value);
  const forms = new Set<string>();
  const add = (base: string) => {
    if (base.length < 3) return;
    forms.add(base);
    if (/([bcdfghjklmnpqrstvwxz])\1$/i.test(base)) {
      forms.add(base.slice(0, -1));
    }
    const collapsed = base.replace(/([aeiou])\1+/gi, '$1');
    if (collapsed !== base && collapsed.length >= 3) forms.add(collapsed);
  };

  add(folded);
  for (const suffix of STEM_SUFFIXES) {
    if (folded.endsWith(suffix) && folded.length - suffix.length >= 3) {
      add(folded.slice(0, -suffix.length));
    }
  }
  return forms;
}

function formsOverlap(left: string, right: string): boolean {
  if (left.includes(' ') || right.includes(' ')) return false;
  const rightForms = wordForms(right);
  for (const form of wordForms(left)) {
    if (rightForms.has(form)) return true;
  }
  return false;
}

/**
 * Finds a term in a sentence. Exact matches win; for single words, common
 * inflected/stem forms are accepted within a small trailing window.
 */
export function findTermMatch(text: string, term: string): TermMatch | null {
  const cleanTerm = term.trim();
  if (!text || !cleanTerm) return null;

  const escaped = escapeRegExp(cleanTerm).replace(/\s+/g, '\\s+');
  const exactPattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu');
  const exact = exactPattern.exec(text);
  if (exact && exact.index !== undefined) {
    return { start: exact.index, end: exact.index + exact[0].length, matched: exact[0] };
  }

  if (/\s/.test(cleanTerm)) return null;

  const wordPattern = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
  for (const match of text.matchAll(wordPattern)) {
    const index = match.index;
    if (index === undefined) continue;
    const matched = match[0];
    if (formsOverlap(matched, cleanTerm)) {
      return {start: index, end: index + matched.length, matched};
    }
  }

  return null;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededRandom(seed: number): () => number {
  let state = (seed || 1) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function shuffle<T>(items: T[], seedText: string): T[] {
  const result = [...items];
  const random = seededRandom(hashString(seedText));
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    const current = result[index];
    const swap = result[swapIndex];
    if (current !== undefined && swap !== undefined) {
      result[index] = swap;
      result[swapIndex] = current;
    }
  }
  return result;
}

function slug(value: string): string {
  return normalizeAnswer(value).replace(/\s+/g, '-') || 'word';
}

function buildTranslationRecall(words: ExerciseWord[]): TranslationRecallExercise[] {
  return words.slice(0, TRANSLATION_LIMIT).map((word, index) => {
    const direction = index % 2 === 0 ? 'term-to-translation' : 'translation-to-term';
    const prompt =
      direction === 'term-to-translation'
        ? `What does "${word.term}" mean?`
        : `Which word means "${word.translation}"?`;
    const answer = direction === 'term-to-translation' ? word.translation : word.term;
    let hint = '';
    if (direction === 'term-to-translation') {
      if (word.definition && word.definition.toLocaleLowerCase() !== word.translation.toLocaleLowerCase()) {
        hint = `Definition: ${word.definition}`;
      }
    } else {
      const firstLetter = word.term.slice(0, 1);
      const wordCount = word.term.split(/\s+/).filter(Boolean).length;
      hint = `Starts with "${firstLetter}" · ${wordCount} ${wordCount === 1 ? 'word' : 'words'}`;
    }
    return {
      id: `tr-${slug(word.term)}-${direction}`,
      type: 'translation-recall',
      direction,
      prompt,
      answer,
      term: word.term,
      translation: word.translation,
      language: word.language,
      hint,
    };
  });
}

function buildSentenceCompletion(words: ExerciseWord[]): SentenceCompletionExercise[] {
  const result: SentenceCompletionExercise[] = [];
  for (const word of words) {
    if (result.length >= COMPLETION_LIMIT) break;
    for (const example of word.examples) {
      const match = findTermMatch(example.sentence, word.term);
      if (!match) continue;
      result.push({
        id: `sc-${slug(word.term)}`,
        type: 'sentence-completion',
        term: word.term,
        before: example.sentence.slice(0, match.start),
        after: example.sentence.slice(match.end),
        answer: match.matched,
        fullSentence: example.sentence,
        hint: word.translation,
        language: word.language,
      });
      break;
    }
  }
  return result;
}

function buildListeningSpelling(words: ExerciseWord[]): ListeningSpellingExercise[] {
  return words.slice(0, LISTENING_LIMIT).map((word) => ({
    id: `ls-${slug(word.term)}`,
    type: 'listening-spelling',
    answer: word.term,
    term: word.term,
    language: word.language,
    hint: word.translation,
    example: word.example,
  }));
}

function buildSynonymMatching(words: ExerciseWord[], seed: string): SynonymMatchingExercise[] {
  const groups: ExerciseWord[][] = [];
  for (let index = 0; index < words.length; index += MAX_GROUP_SIZE) {
    groups.push(words.slice(index, index + MAX_GROUP_SIZE));
  }
  if (groups.length > 1) {
    const last = groups[groups.length - 1];
    if (last && last.length === 1) {
      groups.pop();
      const previous = groups[groups.length - 1];
      if (previous) previous.push(...last);
    }
  }

  const puzzles: SynonymMatchingExercise[] = [];
  for (const group of groups) {
    if (puzzles.length >= MATCHING_PUZZLE_LIMIT) break;
    const pairs: SynonymMatchItem[] = [];
    const seenTerms = new Set<string>();
    const seenMeanings = new Set<string>();
    for (const word of group) {
      const termKey = normalizeAnswer(word.term);
      const meaningKey = normalizeAnswer(word.translation);
      if (!termKey || !meaningKey || seenTerms.has(termKey) || seenMeanings.has(meaningKey)) continue;
      seenTerms.add(termKey);
      seenMeanings.add(meaningKey);
      const puzzleId = `sm-${puzzles.length + 1}`;
      pairs.push({
        id: `${puzzleId}-p${pairs.length + 1}`,
        term: word.term,
        meaning: word.translation,
      });
    }
    if (pairs.length < 2) continue;
    const id = `sm-${puzzles.length + 1}`;
    puzzles.push({
      id,
      type: 'synonym-matching',
      pairs,
      rightColumn: shuffle(pairs, `${seed}:${id}`),
    });
  }

  return puzzles;
}

function createDistractorForms(lemma: string, correct: string): string[] {
  const forms: string[] = [];
  const lower = lemma.toLocaleLowerCase();
  const stem =
    lower.endsWith('en') && lower.length > 3
      ? lower.slice(0, -2)
      : lower.endsWith('e') && lower.length > 3
        ? lower.slice(0, -1)
        : lower;

  const candidates = [
    `${stem}e`,
    `${stem}en`,
    `${stem}t`,
    `${stem}de`,
    `${stem}te`,
    `${stem}end`,
    `${lemma}e`,
    `${lemma}s`,
    `${lemma}te`,
    `${lemma}de`,
  ];
  const correctKey = normalizeAnswer(correct);
  const seen = new Set<string>([correctKey]);
  for (const candidate of candidates) {
    const clean = candidate.trim();
    const key = normalizeAnswer(clean);
    if (!key || seen.has(key) || key === normalizeAnswer(lemma)) continue;
    seen.add(key);
    forms.push(clean);
    if (forms.length >= 3) break;
  }
  return forms;
}

function buildGrammaticalInflection(words: ExerciseWord[], seed: string): GrammaticalInflectionExercise[] {
  const result: GrammaticalInflectionExercise[] = [];
  for (const word of words) {
    if (result.length >= 10) break;
    for (const example of word.examples) {
      const match = findTermMatch(example.sentence, word.term);
      if (!match) continue;
      if (normalizeAnswer(match.matched) === normalizeAnswer(word.term)) continue;

      const id = `gi-${slug(word.term)}`;
      const distractors = createDistractorForms(word.term, match.matched);
      const options = shuffle([match.matched, ...distractors], `${seed}:${id}`);
      const correctIndex = options.findIndex(
        (option) => normalizeAnswer(option) === normalizeAnswer(match.matched),
      );
      if (correctIndex === -1) continue;

      result.push({
        id,
        type: 'grammatical-inflection',
        lemma: word.term,
        before: example.sentence.slice(0, match.start),
        after: example.sentence.slice(match.end),
        answer: match.matched,
        fullSentence: example.sentence,
        options,
        correctIndex,
        explanation: `In this sentence, "${word.term}" appears as "${match.matched}".`,
        language: word.language,
      });
      break;
    }
  }
  return result;
}

function buildFreeWriting(words: ExerciseWord[]): FreeWritingExercise[] {
  return words.slice(0, WRITING_LIMIT).map((word) => {
    const languageName = getLanguageDisplayName(word.language);
    const example = word.examples[0];
    const exampleHint = example ? ` For example: "${example.sentence}"` : '';
    return {
      id: `fw-${slug(word.term)}`,
      type: 'free-writing',
      term: word.term,
      meaning: word.translation,
      prompt: `Write your own ${languageName} sentence using "${word.term}" (${word.translation}).${exampleHint}`,
      language: word.language,
    };
  });
}

export function generateExercises(
  words: ExerciseWord[],
  types: readonly ExerciseType[] = EXERCISE_TYPES,
): ExerciseMap {
  const seed = words.map((word) => normalizeHistoryWordKey(word.term)).join('|') || 'empty';
  const requested = new Set(types);
  const map: ExerciseMap = {
    'translation-recall': [],
    'sentence-completion': [],
    'listening-spelling': [],
    'synonym-matching': [],
    'grammatical-inflection': [],
    'free-writing': [],
  };

  if (requested.has('translation-recall')) {
    map['translation-recall'] = buildTranslationRecall(words);
  }
  if (requested.has('sentence-completion')) {
    map['sentence-completion'] = buildSentenceCompletion(words);
  }
  if (requested.has('listening-spelling')) {
    map['listening-spelling'] = buildListeningSpelling(words);
  }
  if (requested.has('synonym-matching')) {
    map['synonym-matching'] = buildSynonymMatching(words, seed);
  }
  if (requested.has('grammatical-inflection')) {
    map['grammatical-inflection'] = buildGrammaticalInflection(words, seed);
  }
  if (requested.has('free-writing')) {
    map['free-writing'] = buildFreeWriting(words);
  }

  return map;
}
