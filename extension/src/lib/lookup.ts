import type { LookupResult } from './types';

function firstNonEmpty(values: ReadonlyArray<string | null | undefined>): string {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * Short gloss of the contextual sense from the lexical profile or sense summary.
 * Never uses examples[].translation, which translates the whole sentence.
 */
export function getContextualGloss(
  result: Pick<LookupResult, 'entry' | 'sense_summary'> | null | undefined,
): string {
  if (!result) return '';
  return firstNonEmpty([
    result.entry?.equivalents?.join(', '),
    result.entry?.definition,
    result.sense_summary,
  ]);
}

/**
 * Translation of the selected word in its original context. Prefers the
 * lexical profile's equivalents and definition, then the sense summary and
 * dictionary meaning. Never uses the example sentence translation.
 */
export function getContextualTranslation(
  result: Pick<LookupResult, 'entry' | 'sense_summary' | 'meanings'> | null | undefined,
): string {
  if (!result) return '';
  return firstNonEmpty([getContextualGloss(result), result.meanings?.[0]?.definition]);
}
