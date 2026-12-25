import { getContextualTranslation } from './lookup';
import type { LookupResult, TargetLang } from './types';
import type { SerializedFSRSCard, Word } from './vocab-data';

/**
 * Creates the same empty card shape as ts-fsrs without importing the scheduler.
 * Content-script lookup conversion needs this pure shape, not FSRS itself.
 */
export function createNewWordCard(now = new Date()): SerializedFSRSCard {
  return {
    due: now.toISOString(),
    stability: 0,
    difficulty: 0,
    scheduled_days: 0,
    learning_steps: 0,
    reps: 0,
    lapses: 0,
    state: 0,
  };
}

const PART_OF_SPEECH_ALIASES: Readonly<Record<string, Word['partOfSpeech']>> = {
  // Nouns
  noun: 'noun',
  nouns: 'noun',
  'proper noun': 'proper noun',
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
};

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

export const IDENTITY_KEY_VERSION = 'v2';

function canonicalIdentityPart(value?: string): string {
  return (value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function buildWordIdentityKey(parts: {
  sourceLanguage?: string;
  targetLanguage?: string;
  lemma: string;
  sense?: string;
}): string {
  return JSON.stringify([
    IDENTITY_KEY_VERSION,
    canonicalIdentityPart(parts.sourceLanguage).toLowerCase(),
    canonicalIdentityPart(parts.targetLanguage).toLowerCase(),
    canonicalIdentityPart(parts.lemma),
    canonicalIdentityPart(parts.sense),
  ]);
}

export function buildLookupIdentityKey(result: LookupResult, targetLang: TargetLang): string {
  const lemma = result.lemma?.trim() || result.word;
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
    lemma: word.lemma?.trim() || word.term,
    sense: word.sense ?? word.definition ?? word.translation,
  });
}

export interface LookupProvenance {
  sourceSentence?: string;
  sourceUrl?: string;
  sourceTitle?: string;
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
  provenance?: LookupProvenance,
): Word {
  const primaryMeaning = result.meanings[0];
  const primaryExample = result.examples[0];
  const entry = result.entry ?? undefined;
  const translation = getContextualTranslation(result);
  const definition = entry?.definition?.trim() || primaryMeaning?.definition?.trim();
  const sense = result.sense_summary?.trim() || definition || translation;
  const identityKey = buildLookupIdentityKey(result, targetLang);
  const lemma = result.lemma?.trim();
  const sourceSentence = provenance?.sourceSentence?.trim();
  const sourceUrl = provenance?.sourceUrl?.trim();
  const sourceTitle = provenance?.sourceTitle?.trim();

  return {
    id: `w_${crypto.randomUUID()}`,
    term: result.word.trim(),
    ...(lemma ? { lemma } : {}),
    translation: translation || '—',
    ...(definition ? { definition } : {}),
    ...(sense ? { sense } : {}),
    partOfSpeech: normalizePartOfSpeech(entry?.part_of_speech || primaryMeaning?.part_of_speech),
    example: primaryExample?.sentence ?? '',
    exampleTranslation: primaryExample?.translation,
    ...(sourceSentence ? { sourceSentence } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(sourceTitle ? { sourceTitle } : {}),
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
