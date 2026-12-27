import { getLocalDatabase, hasIndexedDb, type SenseRow } from './local-database';
import type { LexicalSense, LookupResult, TargetLang } from './types';
import { normalizePartOfSpeech, senseFingerprint } from './word-identity';

const normalize = (value: string): string => value.normalize('NFC').trim()
  .replace(/\s+/gu, ' ').toLocaleLowerCase();

function scopeFor(result: LookupResult, targetLang: TargetLang): string {
  const lexical = result.lexical!;
  const partOfSpeech = normalizePartOfSpeech(lexical.partOfSpeech);
  if (lexical.evidence) {
    return JSON.stringify(['dict', normalize(result.language),
      normalize(lexical.lemma), partOfSpeech,
      normalize(lexical.evidence.unit)]);
  }
  return JSON.stringify(['ai', normalize(result.language), normalize(targetLang),
    normalize(lexical.lemma), partOfSpeech]);
}

function equivalentTerms(lexical: LexicalSense): string[] {
  return [...new Set(lexical.equivalents.map(normalize).filter(Boolean))].sort();
}

/** A narrow lexical match; a shared ambiguous headword alone is insufficient. */
function matchesAiSense(existing: SenseRow, terms: string[], lemma: string): boolean {
  if (existing.provenance !== 'ai-generated' || !existing.equivalents.length || !terms.length) return false;
  const shared = terms.filter((term) => existing.equivalents.includes(term));
  if (shared.length >= 2) return true;
  if (shared.length !== 1) return false;
  const one = shared[0]!;
  return one !== normalize(lemma) && (
    terms.length === 1 || existing.equivalents.length === 1 ||
    terms.every((term) => existing.equivalents.includes(term)) ||
    existing.equivalents.every((term) => terms.includes(term))
  );
}

/** Persist an application-assigned sense before lookup cache/history/card use. */
export async function assignSenseIdentity(result: LookupResult, targetLang: TargetLang): Promise<LookupResult> {
  if (!result.lexical || result.senseId) return result;
  const lexical = result.lexical;
  if (!hasIndexedDb()) return { ...result, senseId: senseFingerprint(lexical, result.language) };

  const db = getLocalDatabase();
  const scope = scopeFor(result, targetLang);
  const terms = equivalentTerms(lexical);
  const evidence = lexical.evidence;
  const aliases = evidence ? [evidence.candidateId] : [];
  const id = await db.transaction('rw', db.senses, async () => {
    const known = await db.senses.where('scope').equals(scope).toArray();
    let match = evidence
      ? known.find((row) => row.provenance === 'dictionary-grounded' &&
          row.evidence && normalize(row.evidence.unit) === normalize(evidence.unit) &&
          normalize(row.evidence.definition) === normalize(evidence.definition) &&
          row.evidence.version === evidence.version)
        ?? known.find((row) => row.provenance === 'dictionary-grounded' &&
          row.aliases.includes(evidence.candidateId))
        ?? known.find((row) => row.provenance === 'dictionary-grounded' &&
          row.evidence && normalize(row.evidence.unit) === normalize(evidence.unit) &&
          row.evidence.version === evidence.version &&
          terms.filter((term) => row.equivalents.includes(term)).length >= 2)
      : known.find((row) => matchesAiSense(row, terms, lexical.lemma));
    if (match) {
      const nextAliases = [...new Set([...match.aliases, ...aliases])];
      const nextTerms = [...new Set([...match.equivalents, ...terms])];
      if (nextAliases.length !== match.aliases.length || nextTerms.length !== match.equivalents.length) {
        match = { ...match, aliases: nextAliases, equivalents: nextTerms };
        await db.senses.put(match);
      }
      return match.id;
    }
    const newId = evidence
      ? `dict:${senseFingerprint(lexical, result.language).slice(5)}`
      : `sense:${crypto.randomUUID()}`;
    const row: SenseRow = {
      id: newId, scope, provenance: lexical.provenance,
      equivalents: terms, aliases,
      ...(evidence ? { evidence } : {}),
    };
    await db.senses.add(row);
    return newId;
  });
  return { ...result, senseId: id };
}
