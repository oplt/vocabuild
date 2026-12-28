import { getLexicalGloss } from './lookup';
import type { LexicalSense, LookupResult, TargetLang } from './types';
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

export function normalizePartOfSpeech(raw?: string): Word['partOfSpeech'] {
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
const CARD_IDENTITY_VERSION = 'v3';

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

// ---------------------------------------------------------------------------
// PHASE 4 — Stable sense identity and v3 card identity.
//
// Persisted identities are assigned by the sense registry before caching.
// These fingerprints support dictionary candidates and provisional legacy paths.
// ---------------------------------------------------------------------------

function normalizeForFingerprint(value: string): string {
  return value
    .normalize('NFC')
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/gu, ' ');
}

function shortHash(input: string): string {
  // FNV-1a 32-bit — stable, dependency-free, sufficient for identity fingerprints.
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Stable fingerprint for a lexical sense. Never uses generated prose as sole identity. */
export function senseFingerprint(lexical: LexicalSense, sourceLanguage: string): string {
  const lang = normalizeForFingerprint(sourceLanguage);
  const lemma = normalizeForFingerprint(lexical.lemma);
  const pos = normalizeForFingerprint(lexical.partOfSpeech);

  if (lexical.provenance === 'dictionary-grounded' && lexical.evidence) {
    const evidence = lexical.evidence;
    return `dict:${shortHash([evidence.version, lang, normalizeForFingerprint(evidence.unit), pos, normalizeForFingerprint(evidence.definition)].join('|'))}`;
  }

  // Provisional IDs are only used for legacy paths without a persisted registry.
  // New lookups receive an application-assigned ID before being cached or shown.
  const equivalentsKey = lexical.equivalents
    .map(normalizeForFingerprint)
    .filter(Boolean)
    .sort()
    .join(',');
  return `ai:${shortHash(`${lang}|${lemma}|${pos}|${equivalentsKey}`)}`;
}

/** Resolve the sense ID for a lookup result, preferring the canonical lexical object. */
export function resolveSenseId(result: LookupResult): string {
  if (result.senseId) return result.senseId;
  if (result.lexical) {
    return senseFingerprint(result.lexical, result.language);
  }
  // Legacy fallback: derive a fingerprint from available fields.
  const lemma = result.lemma?.trim() || result.word;
  const pos = result.entry?.part_of_speech?.trim() || result.meanings[0]?.part_of_speech?.trim() || 'unknown';
  const equivalents = result.entry?.equivalents?.filter(Boolean) ?? [];
  const definition = result.entry?.definition?.trim() || result.meanings[0]?.definition?.trim() || '';
  const pseudoLexical: LexicalSense = {
    lemma,
    unit: lemma,
    unitKind: 'word',
    partOfSpeech: pos,
    definition,
    equivalents,
    candidateId: null,
    provenance: 'ai-generated',
  };
  return senseFingerprint(pseudoLexical, result.language);
}

/**
 * v3 card identity: source language, target language, lemma, part of speech,
 * and stable sense ID. Distinct senses of the same lemma remain separate
 * cards; equivalent paraphrases of the same sense reuse one card.
 */
export function canonicalCardIdentity(parts: {
  sourceLanguage: string;
  targetLanguage: string;
  lemma: string;
  partOfSpeech: string;
  senseId: string;
}): string {
  return JSON.stringify([
    CARD_IDENTITY_VERSION,
    canonicalIdentityPart(parts.sourceLanguage).toLowerCase(),
    canonicalIdentityPart(parts.targetLanguage).toLowerCase(),
    canonicalIdentityPart(parts.lemma),
    canonicalIdentityPart(parts.partOfSpeech).toLowerCase(),
    parts.senseId,
  ]);
}

export function buildLookupIdentityKey(result: LookupResult, targetLang: TargetLang): string {
  if (!result.lexical && !result.senseId) {
    return buildWordIdentityKey({
      sourceLanguage: result.language, targetLanguage: targetLang,
      lemma: result.lemma?.trim() || result.word,
      sense: result.sense_summary?.trim() || result.entry?.definition?.trim() ||
        result.meanings[0]?.definition?.trim() || '',
    });
  }
  const lemma = result.lexical?.lemma?.trim() || result.lemma?.trim() || result.word;
  const partOfSpeech =
    result.lexical?.partOfSpeech?.trim() ||
    result.entry?.part_of_speech?.trim() ||
    result.meanings[0]?.part_of_speech?.trim() ||
    'unknown';
  const senseId = resolveSenseId(result);
  return canonicalCardIdentity({
    sourceLanguage: result.language,
    targetLanguage: targetLang,
    lemma,
    partOfSpeech: normalizePartOfSpeech(partOfSpeech),
    senseId,
  });
}

export function normalizeHistoryWordKey(word: string): string {
  return word.trim().toLocaleLowerCase('nl-NL');
}

/** Identity key for a history entry: source lang + word + target lang + sense. */
export function historyEntryIdentity(entry: {
  word: string;
  targetLang: TargetLang;
  result?: LookupResult;
  sourceLanguage?: string;
  senseId?: string;
  identityKey?: string;
}): string {
  if (entry.identityKey?.startsWith('["history-v4"')) return entry.identityKey;
  const source = entry.sourceLanguage || entry.result?.language || '';
  const sense = entry.senseId || (entry.result
    ? entry.result.lexical || entry.result.senseId
      ? resolveSenseId(entry.result)
      : buildLookupIdentityKey(entry.result, entry.targetLang)
    : entry.identityKey || '');
  return JSON.stringify([
    'history-v4', source.normalize('NFC').trim().toLocaleLowerCase(),
    normalizeHistoryWordKey(entry.word), entry.targetLang, sense,
  ]);
}

export function getWordIdentityKey(word: Word): string {
  if (word.identityKey) return word.identityKey;
  // v3 identity for words that carry a sense ID; fall back to v2 for legacy rows.
  if (word.senseId) {
    return canonicalCardIdentity({
      sourceLanguage: word.language ?? '',
      targetLanguage: word.targetLanguage ?? '',
      lemma: word.lemma?.trim() || word.term,
      partOfSpeech: word.partOfSpeech,
      senseId: word.senseId,
    });
  }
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
  const translation = getLexicalGloss(result);
  const definition = result.lexical?.definition?.trim() || entry?.definition?.trim() || primaryMeaning?.definition?.trim();
  const sense = result.lexical?.definition?.trim() || result.sense_summary?.trim() || definition || translation;
  const senseId = result.lexical ? resolveSenseId(result) : undefined;
  const identityKey = buildLookupIdentityKey(result, targetLang);
  const lemma = result.lexical?.lemma?.trim() || result.lemma?.trim();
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
    ...(senseId ? { senseId } : {}),
    ...(result.lexical?.evidence ? { senseEvidence: result.lexical.evidence, senseAliases: [result.lexical.evidence.candidateId] } : {}),
    partOfSpeech: normalizePartOfSpeech(result.lexical?.partOfSpeech || entry?.part_of_speech || primaryMeaning?.part_of_speech),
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
