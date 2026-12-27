// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, getLocalDatabase } from '../src/lib/local-database';
import { assignSenseIdentity } from '../src/lib/sense-registry';
import { buildLookupIdentityKey } from '../src/lib/word-identity';
import type { LookupResult, SenseEvidence } from '../src/lib/types';

const result = (word: string, equivalents: string[], definition: string): LookupResult => ({
  word, language: 'nl', meanings: [], examples: [],
  lexical: { lemma: word, unit: word, unitKind: 'word', partOfSpeech: 'noun',
    definition, equivalents, candidateId: null, provenance: 'ai-generated' },
});

beforeEach(async () => { await getLocalDatabase().open(); });

afterEach(async () => {
  getLocalDatabase().close();
  await Dexie.delete(DB_NAME);
});

describe('persisted sense IDs', () => {
  it('reuses recognized AI equivalents and separates unresolved bank senses and targets', async () => {
    const sofa = await assignSenseIdentity(result('bank', ['sofa', 'couch'], 'a seat'), 'en');
    const paraphrase = await assignSenseIdentity(result('bank', ['couch'], 'a piece of furniture'), 'en');
    const financial = await assignSenseIdentity(result('bank', ['financial institution'], 'a money institution'), 'en');
    const french = await assignSenseIdentity(result('bank', ['canapé'], 'un siège'), 'fr');
    expect(sofa.senseId).toBe(paraphrase.senseId);
    expect(financial.senseId).not.toBe(sofa.senseId);
    expect(french.senseId).not.toBe(sofa.senseId);
    expect(buildLookupIdentityKey(sofa, 'en')).toBe(buildLookupIdentityKey(paraphrase, 'en'));
    expect(buildLookupIdentityKey(financial, 'en')).not.toBe(buildLookupIdentityKey(sofa, 'en'));
    expect((await getLocalDatabase().senses.toArray())).toHaveLength(3);
  });

  it('persists dictionary evidence and aliases across candidate ID changes', async () => {
    const evidence: SenseEvidence = { candidateId: 'old-id', sourceLanguage: 'nl', unit: 'bank',
      partOfSpeech: 'noun', definition: 'A piece of furniture for sitting.',
      definitionLanguage: 'en', version: 'wiktionary-v1' };
    const first = result('bank', ['sofa', 'couch'], 'sofa');
    first.lexical = { ...first.lexical!, candidateId: 'old-id', provenance: 'dictionary-grounded', evidence };
    const second = result('bank', ['couch'], 'couch');
    second.lexical = { ...first.lexical!, candidateId: 'new-id',
      evidence: { ...evidence, candidateId: 'new-id' } };
    const one = await assignSenseIdentity(first, 'en');
    const two = await assignSenseIdentity(second, 'en');
    const french = await assignSenseIdentity(second, 'fr');
    expect(one.senseId).toBe(two.senseId);
    expect(french.senseId).toBe(one.senseId);
    expect((await getLocalDatabase().senses.get(one.senseId!))?.aliases).toEqual(['old-id', 'new-id']);
    expect((await getLocalDatabase().senses.get(one.senseId!))?.evidence).toEqual(evidence);
  });
});
