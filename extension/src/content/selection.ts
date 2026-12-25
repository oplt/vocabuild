import type { AnchorRect, SelectionInfo } from '../lib/types';

/** The single-word rule from the product spec. */
const SINGLE_WORD_RE = /^['’]?\p{L}[\p{L}\p{M}]*(?:['’\- ]\p{L}[\p{L}\p{M}]*)*$/u;
const HAS_LETTER_RE = /\p{L}/u;
const WHITESPACE_RE = /\s+/g;

const CONTEXT_WINDOW_CHARS = 120;
const MAX_WORD_CHARS = 80;
const MAX_SENTENCE_CHARS = 2000;
const MAX_CONTEXT_CHARS = 3000;

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BODY',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);

let cachedSegmenterLocale: string | null = null;
let sentenceSegmenter: Intl.Segmenter | null | undefined;

function getSelectionLocale(preferredLang?: string): string {
  const candidate =
    preferredLang?.trim() ||
    (typeof document !== 'undefined' ? document.documentElement?.lang?.trim() : '') ||
    (typeof navigator !== 'undefined' ? navigator.language?.trim() : '') ||
    'en';
  return candidate || 'en';
}

function toLocaleLower(text: string, locale: string): string {
  try {
    return text.toLocaleLowerCase(locale);
  } catch {
    return text.toLowerCase();
  }
}

function getSentenceSegmenter(locale: string): Intl.Segmenter | null {
  if (sentenceSegmenter !== undefined && cachedSegmenterLocale === locale) {
    return sentenceSegmenter;
  }
  cachedSegmenterLocale = locale;
  try {
    sentenceSegmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(locale, { granularity: 'sentence' })
        : null;
  } catch {
    try {
      sentenceSegmenter =
        typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
          ? new Intl.Segmenter('en', { granularity: 'sentence' })
          : null;
    } catch {
      sentenceSegmenter = null;
    }
  }
  return sentenceSegmenter;
}

function isValidWord(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_WORD_CHARS &&
    SINGLE_WORD_RE.test(value) &&
    HAS_LETTER_RE.test(value)
  );
}

/** Collapses HTML whitespace and soft hyphens without touching punctuation. */
function normalizeText(text: string): string {
  return text.replace(/\u00AD/g, '').replace(WHITESPACE_RE, ' ').trim();
}

function joinsWord(text: string, i: number, step: number): boolean {
  const char = text.charAt(i);
  if (/[\p{L}\p{M}-]/u.test(char)) return true;
  return /['’]/.test(char) && /[\p{L}\p{M}]/u.test(text.charAt(i + step));
}

function isWholeWordAt(text: string, index: number, wordLength: number): boolean {
  return !joinsWord(text, index - 1, -1) && !joinsWord(text, index + wordLength, 1);
}

function countWholeOccurrences(lowerText: string, lowerWord: string): number {
  if (!lowerWord) return 0;
  let count = 0;
  let from = 0;
  while (from <= lowerText.length - lowerWord.length) {
    const index = lowerText.indexOf(lowerWord, from);
    if (index === -1) break;
    if (isWholeWordAt(lowerText, index, lowerWord.length)) count += 1;
    from = index + lowerWord.length;
  }
  return count;
}

function findNthWholeOccurrence(
  lowerText: string,
  lowerWord: string,
  occurrence: number,
): number {
  if (!lowerWord || occurrence < 0) return -1;
  let seen = 0;
  let from = 0;
  while (from <= lowerText.length - lowerWord.length) {
    const index = lowerText.indexOf(lowerWord, from);
    if (index === -1) return -1;
    if (isWholeWordAt(lowerText, index, lowerWord.length)) {
      if (seen === occurrence) return index;
      seen += 1;
    }
    from = index + lowerWord.length;
  }
  return -1;
}

function findBlockContainer(node: Node): Element {
  let element: Element | null =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;

  while (element && element !== document.documentElement) {
    if (BLOCK_TAGS.has(element.tagName)) return element;
    element = element.parentElement;
  }
  return document.body ?? document.documentElement;
}

function getRangeRect(range: Range): DOMRect | null {
  try {
    const rect = range.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) return rect;
    const rects = range.getClientRects();
    for (const candidate of Array.from(rects)) {
      if (candidate.width > 0 || candidate.height > 0) return candidate;
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

/** Current viewport rectangle of a live Range, or null if it is detached. */
export function getAnchorFromRange(range: Range): AnchorRect | null {
  const rect = getRangeRect(range);
  if (!rect) return null;
  return {
    top: rect.top,
    left: rect.left,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function toAnchorRect(range: Range): AnchorRect {
  return (
    getAnchorFromRange(range) ?? {
      // Extremely defensive fallback for unusual layout engines.
      top: 24,
      left: 24,
      right: 24,
      bottom: 44,
      width: 0,
      height: 20,
    }
  );
}

interface SentenceSpan {
  start: number;
  end: number;
}

function findSentenceSpan(
  text: string,
  wordStart: number,
  wordEnd: number,
  locale: string,
): SentenceSpan {
  const segmenter = getSentenceSegmenter(locale);
  if (segmenter) {
    for (const segment of segmenter.segment(text)) {
      const start = segment.index;
      const end = start + segment.segment.length;
      if (wordStart < end && wordEnd > start) {
        let trimmedStart = start;
        let trimmedEnd = end;
        while (trimmedStart < trimmedEnd && /\s/.test(text.charAt(trimmedStart))) {
          trimmedStart += 1;
        }
        while (
          trimmedEnd > trimmedStart &&
          /\s/.test(text.charAt(trimmedEnd - 1))
        ) {
          trimmedEnd -= 1;
        }
        return { start: trimmedStart, end: trimmedEnd };
      }
    }
  }

  // Fallback for browsers without Intl.Segmenter (Chrome < 87).
  let start = 0;
  for (let index = wordStart - 1; index >= 0; index -= 1) {
    const char = text.charAt(index);
    if (/[.!?…]/.test(char)) {
      const next = text.charAt(index + 1);
      if (!next || /\s/.test(next)) {
        start = index + 1;
        break;
      }
    }
  }

  let end = text.length;
  for (let index = wordEnd; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (/[.!?…]/.test(char)) {
      const next = text.charAt(index + 1);
      if (!next || /\s/.test(next)) {
        end = index + 1;
        break;
      }
    }
  }

  while (start < end && /\s/.test(text.charAt(start))) start += 1;
  while (end > start && /\s/.test(text.charAt(end - 1))) end -= 1;
  return { start, end };
}

interface SurroundingText {
  sentence: string;
  context: string;
}

function extractSurroundingText(
  range: Range,
  word: string,
  locale: string,
): SurroundingText {
  const block = findBlockContainer(range.commonAncestorContainer);

  let rawText = '';
  try {
    // innerText respects hidden elements and block line breaks; fall back to
    // textContent for non-HTML elements.
    rawText = (block as HTMLElement).innerText || block.textContent || '';
  } catch {
    rawText = block.textContent || '';
  }

  const blockText = normalizeText(rawText);
  if (!blockText) return { sentence: word, context: word };

  const lowerText = toLocaleLower(blockText, locale);
  const lowerWord = toLocaleLower(word, locale);

  // Figure out which occurrence of the word was selected by counting matching
  // words in the text from the start of the block to the start of the Range.
  let occurrence = 0;
  try {
    const prefixRange = document.createRange();
    prefixRange.selectNodeContents(block);
    prefixRange.setEnd(range.startContainer, range.startOffset);
    const prefix = toLocaleLower(normalizeText(prefixRange.toString()), locale);
    occurrence = countWholeOccurrences(prefix, lowerWord);
  } catch {
    occurrence = 0;
  }

  let wordIndex = findNthWholeOccurrence(lowerText, lowerWord, occurrence);
  if (wordIndex === -1) wordIndex = findNthWholeOccurrence(lowerText, lowerWord, 0);
  if (wordIndex === -1) wordIndex = lowerText.indexOf(lowerWord);

  if (wordIndex === -1) {
    // The block's visible text does not contain the selection verbatim.
    return { sentence: word, context: word };
  }
  wordIndex = Math.max(0, wordIndex);
  const wordEnd = Math.min(blockText.length, wordIndex + word.length);

  const span = findSentenceSpan(blockText, wordIndex, wordEnd, locale);
  let sentence = blockText.slice(span.start, span.end).trim();

  if (sentence.length > MAX_SENTENCE_CHARS) {
    // Only triggers for pathological run-on text. Keep the selected word in
    // view instead of truncating the end of the sentence.
    const windowLength = MAX_SENTENCE_CHARS - 2;
    const windowStart = Math.min(
      Math.max(0, wordIndex - Math.floor(windowLength / 3)),
      Math.max(0, blockText.length - windowLength),
    );
    const windowEnd = Math.min(blockText.length, windowStart + windowLength);
    sentence = `…${blockText.slice(windowStart, windowEnd).trim()}…`;
  }
  if (!sentence) sentence = word;

  const contextStart = Math.max(0, wordIndex - CONTEXT_WINDOW_CHARS);
  const contextEnd = Math.min(
    blockText.length,
    wordIndex + word.length + CONTEXT_WINDOW_CHARS,
  );
  let context = blockText.slice(contextStart, contextEnd).trim();
  if (contextStart > 0) context = `…${context}`;
  if (contextEnd < blockText.length) context = `${context}…`;
  if (context.length > MAX_CONTEXT_CHARS) {
    context = `${context.slice(0, MAX_CONTEXT_CHARS - 1)}…`;
  }

  return { sentence, context: context || sentence };
}

function isEditableOrSensitiveNode(node: Node): boolean {
  const el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null;
}

/**
 * Captures a valid word or phrase selection together with its containing
 * sentence, a ±120 character context window and the selection's viewport rect.
 */
export function captureSelection(preferredLang?: string): SelectionInfo | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

  const range = selection.getRangeAt(0).cloneRange();
  if (
    isEditableOrSensitiveNode(range.startContainer) ||
    isEditableOrSensitiveNode(range.endContainer)
  ) {
    return null;
  }

  const word = normalizeText(selection.toString());
  if (!isValidWord(word)) return null;

  const locale = getSelectionLocale(preferredLang);
  const anchor = toAnchorRect(range);
  const { sentence, context } = extractSurroundingText(range, word, locale);

  return {
    word,
    sentence: (sentence || word).slice(0, MAX_SENTENCE_CHARS),
    context: (context || sentence || word).slice(0, MAX_CONTEXT_CHARS),
    anchor,
  };
}

/** True for form fields and editors, where selecting text must not open a card. */
export function isEditableTarget(event: Event): boolean {
  const el = event.composedPath()[0];
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable || el.closest('input, textarea, select') !== null)
  );
}
