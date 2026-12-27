import type { UnifiedSettings } from './settings-repository';
import type { LookupRequestPayload } from './types';

/**
 * Sanitizes a lookup payload before it reaches the provider or cache identity.
 *
 * When `sendContext` is false, the page sentence and surrounding context are
 * withheld entirely — only the selected word is sent. The original sentence
 * remains in the content script for local display.
 *
 * When `sendContext` is true, an entirely redundant context window (one that
 * is already contained in the sentence) is dropped. Case, punctuation,
 * diacritics and negation are preserved.
 */
export function providerLookupInput(
  raw: LookupRequestPayload,
  settings: Pick<UnifiedSettings, 'sendContext'>,
): LookupRequestPayload {
  if (!settings.sendContext) return { ...raw, sentence: '', context: '' };
  const sentence = raw.sentence.normalize('NFC').trim();
  const context = raw.context.normalize('NFC').trim();
  const withoutEllipses = context.replace(/^…|…$/gu, '').trim();
  return {
    ...raw,
    sentence,
    context: !withoutEllipses || sentence.includes(withoutEllipses) ? '' : context,
  };
}
