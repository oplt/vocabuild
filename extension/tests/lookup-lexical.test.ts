import { describe, expect, it } from 'vitest';
import { getLexicalGloss } from '../src/lib/lookup';
import { normalizeLookup } from '../src/lib/lookup-normalize';
import { lookupResultToWord } from '../src/lib/word-identity';

const wire = (overrides: Record<string, unknown> = {}) => ({
  source_language: 'nl',
  lexical: {
    lemma: 'fortuinlijk', unit: 'fortuinlijk', unit_kind: 'word',
    part_of_speech: 'adjective', definition: 'having good fortune',
    equivalents: ['fortunate', 'lucky'], candidate_id: null,
  },
  sense_note: 'Used with minder in the supplied sentence.',
  entry: { cefr: 'B2', mood: '', transitivity: '', register: 'neutral', conjugation: [], collocations: [], synonyms: [] },
  examples: Array.from({ length: 5 }, (_, i) => ({
    sentence: i === 0 ? 'Minder fortuinlijke jeugd verdient steun.' : `Fortuinlijke leerling ${i} glimlacht.`,
    translation: i === 0 ? 'Less fortunate youth deserves support.' : `Fortunate student ${i} smiles.`,
  })),
  ...overrides,
});

describe('canonical lexical lookup', () => {
  it('uses the selected word sense for the headline and saved translation', () => {
    const result = normalizeLookup(wire(), 'fortuinlijke');
    expect(getLexicalGloss(result)).toBe('fortunate, lucky');
    expect(result.examples[0]?.translation).toContain('Less fortunate');
    expect(lookupResultToWord(result, 'en').translation).toBe('fortunate, lucky');
    expect(result.lexical).toMatchObject({ lemma: 'fortuinlijk', provenance: 'ai-generated' });
  });

  it('allows selected phrases to retain their modifier', () => {
    const value = wire();
    value.lexical = { ...value.lexical, lemma: 'minder fortuinlijk', unit: 'minder fortuinlijk', unit_kind: 'selected_phrase', equivalents: ['less fortunate'] };
    expect(getLexicalGloss(normalizeLookup(value, 'minder fortuinlijke'))).toBe('less fortunate');
  });

  it('rejects invalid language, missing lexical fields, invented candidates and repeated examples', () => {
    expect(() => normalizeLookup(wire({ source_language: 'invalid' }), 'bank')).toThrow();
    expect(() => normalizeLookup(wire({ source_language: 'zz' }), 'bank')).toThrow();
    expect(() => normalizeLookup(wire({ lexical: { ...wire().lexical, definition: '' } }), 'bank')).toThrow();
    expect(() => normalizeLookup(wire({ lexical: { ...wire().lexical, candidate_id: 'invented' } }), 'bank')).toThrow();
    const repeated = wire().examples.map(() => ({ sentence: 'De bank is oud.', translation: 'The bench is old.' }));
    expect(() => normalizeLookup(wire({ examples: repeated }), 'bank')).toThrow();
  });

  it('grounds only a candidate matching language, unit and POS', () => {
    const value = wire({ lexical: { ...wire().lexical, candidate_id: 'c1' } });
    const candidate = { id: 'c1', sourceLanguage: 'nl', unit: 'fortuinlijk', partOfSpeech: 'adjective' };
    expect(normalizeLookup(value, 'fortuinlijke', [candidate]).lexical?.provenance).toBe('dictionary-grounded');
    expect(() => normalizeLookup(value, 'fortuinlijke', [{ ...candidate, partOfSpeech: 'noun' }])).toThrow();
  });

  it('preserves structured verb forms and tense labels', () => {
    const tenses = ['present', 'past', 'present perfect', 'past perfect', 'future'];
    const value = wire({
      lexical: { ...wire().lexical, lemma: 'gaan', unit: 'gaan', part_of_speech: 'verb' },
      entry: {
        ...wire().entry,
        verb_forms: [
          { label: 'present', form: 'ga' },
          { label: 'past', form: 'ging' },
        ],
      },
      examples: tenses.map((tense, index) => ({
        sentence: `Example sentence ${index}.`,
        translation: `Example translation ${index}.`,
        tense,
      })),
    });

    const result = normalizeLookup(value, 'gaan');

    expect(result.entry?.verb_forms).toEqual([
      { label: 'present', form: 'ga' },
      { label: 'past', form: 'ging' },
    ]);
    expect(result.examples.map((example) => example.tense)).toEqual(tenses);
  });

  it('normalizes nullable strict-schema fields', () => {
    const value = wire({
      entry: { ...wire().entry, verb_forms: null },
      examples: wire().examples.map((example) => ({ ...example, tense: null })),
    });

    const result = normalizeLookup(value, 'fortuinlijke');

    expect(result.entry?.verb_forms).toBeUndefined();
    expect(result.examples.every((example) => example.tense === undefined)).toBe(true);
  });

  it('rejects duplicate tense labels when all five verb examples are labeled', () => {
    const tenses = ['present', 'present', 'past', 'future', 'present perfect'];
    const value = wire({
      lexical: { ...wire().lexical, lemma: 'gaan', unit: 'gaan', part_of_speech: 'verb' },
      examples: tenses.map((tense, index) => ({
        sentence: `Example sentence ${index}.`,
        translation: `Example translation ${index}.`,
        tense,
      })),
    });

    expect(() => normalizeLookup(value, 'gaan')).toThrow('distinct tenses');
  });
});
