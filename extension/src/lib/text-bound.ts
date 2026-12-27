export const MAX_LOOKUP_WORD_CHARS = 80;
export const MAX_LOOKUP_SENTENCE_CHARS = 2000;
export const MAX_LOOKUP_CONTEXT_CHARS = 3000;
export const MAX_DICTIONARY_DEFINITION_CHARS = 600;

function isSentenceEnd(text: string, index: number): boolean {
  if (!/[.!?…]/.test(text[index] ?? '')) return false;
  const next = text[index + 1];
  return next === undefined || /\s/.test(next);
}

function sentenceBounds(
  text: string,
  anchorStart: number,
  anchorEnd: number,
): { start: number; end: number } {
  let start = 0;
  for (let index = anchorStart - 1; index >= 0; index -= 1) {
    if (isSentenceEnd(text, index)) {
      start = index + 1;
      break;
    }
  }

  let end = text.length;
  for (let index = anchorEnd; index < text.length; index += 1) {
    if (isSentenceEnd(text, index)) {
      end = index + 1;
      break;
    }
  }
  return { start, end };
}

/**
 * Bound provider-bound text without cutting a sentence in half.
 *
 * Short text is returned unchanged. For oversized text, all complete sentences
 * containing the selected word are retained when they fit together. If any
 * relevant sentence is too large, or the relevant sentences cannot fit within
 * the limit, the field is omitted: a word-only lookup is safer than sending a
 * truncated sentence with its negation or sense qualifiers removed.
 */
export function boundText(text: string, anchor: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const normalized = text.normalize('NFC').trim();
  if (normalized.length <= maxLength) return normalized;

  const normalizedAnchor = anchor.normalize('NFC').trim().toLocaleLowerCase();
  if (!normalizedAnchor || maxLength <= 0) return '';
  const lower = normalized.toLocaleLowerCase();
  const candidates: Array<{ start: number; text: string }> = [];
  const seen = new Set<string>();
  let hasOversizedRelevantSentence = false;
  let from = 0;
  while (from <= lower.length - normalizedAnchor.length) {
    const anchorStart = lower.indexOf(normalizedAnchor, from);
    if (anchorStart < 0) break;
    const anchorEnd = anchorStart + normalizedAnchor.length;
    const bounds = sentenceBounds(normalized, anchorStart, anchorEnd);
    const key = `${bounds.start}:${bounds.end}`;
    if (!seen.has(key)) {
      seen.add(key);
      const sentence = normalized.slice(bounds.start, bounds.end).trim();
      if (sentence.length > maxLength) hasOversizedRelevantSentence = true;
      else if (sentence) candidates.push({ start: bounds.start, text: sentence });
    }
    from = anchorEnd;
  }

  // Never silently discard a relevant sentence with negation or another sense
  // qualifier. Omit the field when all relevant complete sentences cannot fit.
  if (hasOversizedRelevantSentence || candidates.length === 0) return '';
  candidates.sort((a, b) => a.start - b.start);
  const result = candidates.map((candidate) => candidate.text).join(' ');
  return result.length <= maxLength ? result : '';
}

export interface LookupTextFields {
  word: string;
  sentence: string;
  context: string;
}

/** Apply the same provider-boundary limits to every direct lookup caller. */
export function boundLookupTextFields<T extends LookupTextFields>(raw: T): T {
  const word = raw.word.normalize('NFC').trim().slice(0, MAX_LOOKUP_WORD_CHARS);
  return {
    ...raw,
    word,
    sentence: boundText(raw.sentence, word, MAX_LOOKUP_SENTENCE_CHARS),
    context: boundText(raw.context, word, MAX_LOOKUP_CONTEXT_CHARS),
  };
}
