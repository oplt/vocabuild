import { MAX_DICTIONARY_DEFINITION_CHARS, boundText } from './text-bound';

/**
 * Stable, application-generated lexical evidence identities.
 *
 * A candidate is one dictionary-derived sense for a selected word/unit. The
 * model picks at most one candidate (by id) using the permitted context; an
 * id that is not present in the supplied candidate set is a fabrication and
 * must be rejected during normalization.
 */

export interface LexicalCandidate {
  id: string;                   // application-generated stable evidence ID
  sourceLanguage: string;       // ISO 639-1 of the dictionary language section
  lemma: string;                // canonical form / lexical unit
  unit: string;                 // surface form as looked up
  partOfSpeech: string;         // grammatical category
  definition: string;           // dictionary gloss in definitionLanguage
  definitionLanguage: string;  // 'en' for en.wiktionary.org
  source: 'wiktionary';
}

export interface DictionarySection {
  language: string;
  entries: ReadonlyArray<{
    partOfSpeech: string;
    definitions: ReadonlyArray<string>;
  }>;
}

const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const MAX_CANDIDATES = 6;

/**
 * Deterministic, dependency-free fingerprint over the evidence components.
 * Stable across lookups so the same dictionary sense keeps the same id.
 */
export function stableCandidateId(parts: {
  sourceLanguage: string;
  unit: string;
  partOfSpeech: string;
  definition: string;
}): string {
  const normalized = [
    parts.sourceLanguage.normalize('NFC').toLocaleLowerCase().trim(),
    parts.unit.normalize('NFC').trim(),
    parts.partOfSpeech.normalize('NFC').toLocaleLowerCase().trim(),
    parts.definition.normalize('NFC').trim(),
  ].join('\u0000');

  let hash = FNV_OFFSET;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = (hash * FNV_PRIME) >>> 0;
  }
  return `cand-${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Build compact candidates from Wiktionary language sections.
 *
 * When a source-language hint is available, its sections are ordered first
 * but candidates from other languages are retained (capped) so ambiguity is
 * not destroyed when the hint disagrees with the page. The model disambiguates
 * using context; the first definition is never treated as automatically correct.
 */
export function buildCandidates(
  word: string,
  sections: readonly DictionarySection[],
  sourceLanguageHint?: string,
): LexicalCandidate[] {
  const hint = sourceLanguageHint ? sourceLanguageHint.normalize('NFC').toLocaleLowerCase().trim() : '';
  const unit = word.normalize('NFC').trim();
  const seen = new Set<string>();
  const candidates: LexicalCandidate[] = [];

  const ordered = [...sections].sort((a, b) => {
    const aMatch = Boolean(hint && a.language.normalize('NFC').toLocaleLowerCase() === hint);
    const bMatch = Boolean(hint && b.language.normalize('NFC').toLocaleLowerCase() === hint);
    return Number(bMatch) - Number(aMatch);
  });

  const add = (language: string, partOfSpeech: string, definition: string): void => {
    const boundedDefinition = boundText(definition, unit, MAX_DICTIONARY_DEFINITION_CHARS);
    // Never send a truncated definition that could hide negation or a sense
    // qualifier. A complete relevant sentence is safe to retain instead.
    if (!boundedDefinition) return;
    const id = stableCandidateId({ sourceLanguage: language, unit, partOfSpeech, definition });
    if (seen.has(id)) return;
    seen.add(id);
    candidates.push({
      id,
      sourceLanguage: language,
      lemma: unit,
      unit,
      partOfSpeech,
      definition: boundedDefinition,
      definitionLanguage: 'en',
      source: 'wiktionary',
    });
  };

  for (const section of ordered) {
    for (const entry of section.entries) {
      for (const definition of entry.definitions) {
        add(section.language, entry.partOfSpeech, definition);
        if (candidates.length >= MAX_CANDIDATES) return candidates;
      }
    }
  }
  return candidates;
}

/**
 * Select a candidate by id, returning null for ids not present in the set.
 * This prevents fabricated candidate ids from being treated as grounded.
 */
export function selectCandidate(
  candidates: ReadonlyArray<LexicalCandidate>,
  candidateId: string | null,
): LexicalCandidate | null {
  if (!candidateId) return null;
  return candidates.find((candidate) => candidate.id === candidateId) ?? null;
}
