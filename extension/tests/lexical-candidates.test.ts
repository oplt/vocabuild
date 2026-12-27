import { describe, expect, it } from 'vitest';

import {
  buildCandidates,
  selectCandidate,
  stableCandidateId,
  type LexicalCandidate,
} from '../src/lib/lexical-candidates';

function section(
  language: string,
  ...entries: Array<{ partOfSpeech: string; definitions: string[] }>
): { language: string; entries: ReadonlyArray<{ partOfSpeech: string; definitions: ReadonlyArray<string> }> } {
  return {
    language,
    entries: entries.map((e) => ({ partOfSpeech: e.partOfSpeech, definitions: e.definitions })),
  };
}

const bankSections = [
  section('nl', { partOfSpeech: 'noun', definitions: ['sofa', 'couch'] }),
  section('nl', { partOfSpeech: 'noun', definitions: ['bank', 'financial institution'] }),
  section('en', { partOfSpeech: 'noun', definitions: ['river bank', 'financial institution'] }),
];

describe('stableCandidateId', () => {
  it('is deterministic for the same inputs', () => {
    const a = stableCandidateId({
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
    });
    const b = stableCandidateId({
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^cand-[0-9a-f]{8}$/);
  });

  it('differs when any input differs', () => {
    const base = { sourceLanguage: 'nl', unit: 'bank', partOfSpeech: 'noun', definition: 'sofa' };
    const other = { ...base, definition: 'couch' };
    expect(stableCandidateId(base)).not.toBe(stableCandidateId(other));
  });
});

describe('buildCandidates', () => {
  it('builds candidates from all sections', () => {
    const candidates = buildCandidates('bank', bankSections);
    // One candidate per definition across all sections.
    expect(candidates.length).toBe(6);
    expect(candidates[0]).toMatchObject({
      id: expect.any(String),
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
      definitionLanguage: 'en',
      source: 'wiktionary',
    });
  });

  it('orders hint-language sections first but retains other languages', () => {
    const candidates = buildCandidates('bank', bankSections, 'en');
    // English section comes first due to hint, but nl candidates are retained.
    expect(candidates[0].sourceLanguage).toBe('en');
    const languages = candidates.map((c) => c.sourceLanguage);
    expect(languages).toContain('nl');
    expect(languages).toContain('en');
  });

  it('caps the number of candidates', () => {
    const many = [
      section('nl', { partOfSpeech: 'noun', definitions: ['one', 'two', 'three', 'four', 'five', 'six', 'seven'] }),
    ];
    const candidates = buildCandidates('bank', many);
    expect(candidates.length).toBeLessThanOrEqual(6);
  });

  it('omits oversized definitions instead of cutting off negated senses', () => {
    const candidates = buildCandidates('bank', [
      section('nl', {
        partOfSpeech: 'noun',
        definitions: [`not ${'x'.repeat(700)} bank`, 'sofa'],
      }),
    ]);

    expect(candidates.map((candidate) => candidate.definition)).toEqual(['sofa']);
  });

  it('retains a complete relevant sentence from oversized dictionary text', () => {
    const relevant = 'This is not a river bank.';
    const candidates = buildCandidates('bank', [
      section('nl', {
        partOfSpeech: 'noun',
        definitions: [`${'Filler. '.repeat(100)}${relevant} More detail.`, 'sofa'],
      }),
    ]);

    expect(candidates.map((candidate) => candidate.definition)).toEqual([relevant, 'sofa']);
  });

  it('keeps candidate IDs stable when definition text is bounded', () => {
    const definition = `${'Filler. '.repeat(100)}This is not a river bank.`;
    const [candidate] = buildCandidates('bank', [
      section('nl', { partOfSpeech: 'noun', definitions: [definition] }),
    ]);

    expect(candidate?.definition).toBe('This is not a river bank.');
    expect(candidate?.id).toBe(stableCandidateId({
      sourceLanguage: 'nl',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition,
    }));
  });

  it('deduplicates identical evidence', () => {
    const dup = [
      section('nl', { partOfSpeech: 'noun', definitions: ['sofa', 'sofa'] }),
    ];
    const candidates = buildCandidates('bank', dup);
    expect(candidates.length).toBe(1);
  });

  it('returns empty for no sections', () => {
    expect(buildCandidates('bank', [])).toEqual([]);
    expect(buildCandidates('', [])).toEqual([]);
  });
});

describe('selectCandidate', () => {
  const candidates: LexicalCandidate[] = [
    {
      id: 'cand-aaaa',
      sourceLanguage: 'nl',
      lemma: 'bank',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'sofa',
      definitionLanguage: 'en',
      source: 'wiktionary',
    },
    {
      id: 'cand-bbbb',
      sourceLanguage: 'nl',
      lemma: 'bank',
      unit: 'bank',
      partOfSpeech: 'noun',
      definition: 'bank',
      definitionLanguage: 'en',
      source: 'wiktionary',
    },
  ];

  it('returns null for a null candidate id', () => {
    expect(selectCandidate(candidates, null)).toBeNull();
  });

  it('returns null for an empty candidate id', () => {
    expect(selectCandidate(candidates, '')).toBeNull();
  });

  it('returns null for a fabricated id not in the set', () => {
    expect(selectCandidate(candidates, 'cand-fabricated')).toBeNull();
  });

  it('returns the matching candidate for a valid id', () => {
    const picked = selectCandidate(candidates, 'cand-aaaa');
    expect(picked?.id).toBe('cand-aaaa');
    expect(picked?.definition).toBe('sofa');
  });
});
