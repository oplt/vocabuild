import type { Example, LexicalSense, LookupResult, Meaning, VerbForm, WordEntry } from './types';
import type { LexicalCandidate } from './lexical-candidates';
import { LOOKUP_CONTRACT_VERSION, LOOKUP_PROMPT_VERSION } from './lookup-contract';
import sourceLanguages from '../../../shared/source-languages.json';
import { normalizePartOfSpeech } from './word-identity';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max = 600): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

function terms(value: unknown, maxCount: number, required = false): string[] {
  if (!Array.isArray(value)) throw new Error('Invalid lexical terms');
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const term = text(item, 121);
    if (!term || term.length > 120 || /[.!?\n]/u.test(term)) throw new Error('Invalid lexical term');
    const key = term.normalize('NFC').toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
  }
  if (result.length > maxCount || (required && !result.length)) throw new Error('Invalid lexical terms');
  return result;
}

export function optionalText(value: unknown, max = 64): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error('Invalid optional label');
  const cleaned = value.trim();
  if (cleaned.length > max || /[\r\n]/u.test(cleaned)) throw new Error('Invalid optional label');
  return cleaned || undefined;
}

function verbForms(value: unknown): VerbForm[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 6) throw new Error('Invalid verb forms');
  const result: VerbForm[] = [];
  const labels = new Set<string>();
  for (const item of value) {
    if (!record(item)) throw new Error('Invalid verb form');
    const label = optionalText(item.label);
    const form = optionalText(item.form, 120);
    if (!label || !form) throw new Error('Invalid verb form');
    const key = label.normalize('NFC').toLocaleLowerCase();
    if (labels.has(key)) throw new Error('Duplicate verb form label');
    labels.add(key);
    result.push({ label, form });
  }
  return result;
}

function assertDistinctExamples(
  examples: Example[],
  expectedCount: 2 | 5 = 5,
): void {
  if (examples.length !== expectedCount) {
    throw new Error(`Expected ${expectedCount} examples`);
  }
  const seen = new Set<string>();
  for (const example of examples) {
    const key = example.sentence.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
    if (!key || !example.translation.trim() || seen.has(key)) throw new Error('Invalid or duplicate example');
    seen.add(key);
  }
}

export function normalizeLookup(
  value: unknown,
  word: string,
  candidates: readonly LexicalCandidate[] = [],
  expectedExampleCount: 2 | 5 = 5,
): LookupResult {
  if (!record(value) || !record(value.lexical) || !record(value.entry)) throw new Error('Missing lexical object');
  const language = text(value.source_language, 16);
  if (!sourceLanguages.includes(language)) throw new Error('Invalid source language');
  const raw = value.lexical;
  const lemma = text(raw.lemma, 120);
  const unit = text(raw.unit, 120);
  const partOfSpeech = text(raw.part_of_speech, 64);
  const definition = text(raw.definition);
  const unitKind = raw.unit_kind;
  if (!lemma || !unit || !partOfSpeech || !definition ||
    !['word', 'selected_phrase', 'fixed_expression', 'separable_verb'].includes(String(unitKind))) {
    throw new Error('Incomplete lexical sense');
  }
  const selected = word.normalize('NFC').trim().toLocaleLowerCase();
  const normalizedUnit = unit.normalize('NFC').toLocaleLowerCase();
  const normalizedLemma = lemma.normalize('NFC').toLocaleLowerCase();
  if (unitKind === 'word' && normalizedUnit !== selected && normalizedUnit !== normalizedLemma) {
    throw new Error('Lexical unit does not identify the selected word');
  }
  const selectedTokens = selected.split(/\s+/u);
  const unitTokens = normalizedUnit.split(/\s+/u);
  const relatedPhrase = selectedTokens.some((token) => token.length >= 3 &&
    unitTokens.some((part) => part === token || (part.length >= 5 && token.length >= 5 && part.slice(0, 5) === token.slice(0, 5))));
  if (unitKind !== 'word' && !normalizedUnit.includes(selected) && !relatedPhrase) {
    throw new Error('Lexical unit does not contain the selected text');
  }
  const equivalents = terms(raw.equivalents, 4, true);
  const candidateId = raw.candidate_id;
  if (candidateId !== null && typeof candidateId !== 'string') throw new Error('Invalid candidate ID');
  const candidate = candidates.find((item) => item.id === candidateId);
  if (candidateId !== null && (!candidate || candidate.sourceLanguage !== language ||
    candidate.unit.normalize('NFC').toLocaleLowerCase() !== unit.normalize('NFC').toLocaleLowerCase() ||
    candidate.partOfSpeech.toLocaleLowerCase() !== partOfSpeech.toLocaleLowerCase())) {
    throw new Error('Candidate does not match lexical sense');
  }
  const lexical: LexicalSense = {
    lemma, unit, unitKind: unitKind as LexicalSense['unitKind'], partOfSpeech,
    definition, equivalents, candidateId,
    provenance: candidate ? 'dictionary-grounded' : 'ai-generated',
    ...(candidate ? { evidence: {
      candidateId: candidate.id, sourceLanguage: candidate.sourceLanguage,
      unit: candidate.unit, partOfSpeech: candidate.partOfSpeech,
      definition: candidate.definition, definitionLanguage: candidate.definitionLanguage,
      version: 'wiktionary-v1',
    } } : {}),
  };
  const rawEntry = value.entry;
  const cefr = text(rawEntry.cefr, 16);
  if (!/^(?:[ABC][12])?$/u.test(cefr)) throw new Error('Invalid CEFR estimate');
  const forms = verbForms(rawEntry.verb_forms);
  const entry: WordEntry = {
    part_of_speech: partOfSpeech, definition, equivalents, cefr,
    mood: text(rawEntry.mood, 64), transitivity: text(rawEntry.transitivity, 64),
    register: text(rawEntry.register, 64),
    conjugation: terms(rawEntry.conjugation, 6),
    ...(forms ? { verb_forms: forms } : {}),
    collocations: terms(rawEntry.collocations, 3),
    synonyms: terms(rawEntry.synonyms, 4),
  };
  if (
    !Array.isArray(value.examples) ||
    value.examples.length !== expectedExampleCount
  ) {
    throw new Error(`Invalid examples: expected ${expectedExampleCount}`);
  }
  const examples = value.examples.map((item: unknown) => {
    if (!record(item)) throw new Error('Invalid example');
    const sentence = text(item.sentence, 601);
    const translation = text(item.translation, 601);
    if (!sentence || !translation || sentence.length > 600 || translation.length > 600) {
      throw new Error('Invalid example');
    }
    const label = optionalText(item.label);
    const tense = optionalText(item.tense);
    return { sentence, translation, ...(label ? { label } : {}), ...(tense ? { tense } : {}) };
  });
  assertDistinctExamples(examples, expectedExampleCount);
  if (normalizePartOfSpeech(partOfSpeech) === 'verb' && examples.every((example) => example.tense)) {
    const tenses = examples.map((example) => example.tense?.trim().toLocaleLowerCase());
    if (new Set(tenses).size !== examples.length) {
      throw new Error('Verb examples must use distinct tenses');
    }
  }
  const meanings: Meaning[] = [{ part_of_speech: partOfSpeech, definition, source: candidate ? 'Wiktionary' : 'AI' }];
  const senseNote = text(value.sense_note, 500);
  return {
    word, lemma, language, lexical, examples, meanings, entry,
    senseNote, sense_summary: definition, contractVersion: LOOKUP_CONTRACT_VERSION, promptVersion: LOOKUP_PROMPT_VERSION,
  };
}
