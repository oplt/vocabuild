import type { LookupResult } from './types';

/** Headline meaning of the selected lexical unit. Legacy snapshots are unverified. */
export function getLexicalGloss(result?: LookupResult | null): string {
  if (!result) return '';
  const lexical = result.lexical;
  if (lexical) {
    return lexical.equivalents.map((term) => term.trim()).filter(Boolean).join(', ')
      || lexical.definition.trim();
  }
  return result.entry?.equivalents?.map((term) => term.trim()).filter(Boolean).join(', ')
    || result.entry?.definition?.trim()
    || result.meanings?.[0]?.definition?.trim()
    || '';
}

/** @deprecated Use getLexicalGloss. */
export const getContextualGloss = getLexicalGloss;
/** @deprecated Use getLexicalGloss. */
export const getContextualTranslation = getLexicalGloss;
