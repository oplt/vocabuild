// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { captureSelection } from '../src/content/selection';

function selectTextRange(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
): void {
  const selection = window.getSelection();
  if (!selection) throw new Error('window.getSelection() unavailable');
  selection.removeAllRanges();
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  selection.addRange(range);
}

describe('captureSelection', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
    document.documentElement.lang = '';
  });

  it('captures space-separated phrases and normalizes whitespace', () => {
    const p = document.createElement('p');
    p.textContent = 'We ordered   ice   cream after dinner.';
    document.body.appendChild(p);

    const textNode = p.firstChild!;
    const start = textNode.textContent!.indexOf('ice');
    const end = textNode.textContent!.indexOf(' after');
    selectTextRange(textNode, start, textNode, end);

    const result = captureSelection();
    expect(result).not.toBeNull();
    expect(result?.word).toBe('ice cream');
    expect(result?.sentence).toBe('We ordered ice cream after dinner.');
  });

  it('rejects selections with surrounding punctuation and accepts apostrophes/hyphens', () => {
    const p = document.createElement('p');
    p.textContent = "Well-known, don't!";
    document.body.appendChild(p);
    const textNode = p.firstChild!;

    // Trailing comma -> rejected
    selectTextRange(textNode, 0, textNode, 'Well-known,'.length);
    expect(captureSelection()).toBeNull();

    // Hyphenated word -> accepted
    selectTextRange(textNode, 0, textNode, 'Well-known'.length);
    expect(captureSelection()?.word).toBe('Well-known');

    // Apostrophe word -> accepted
    const dontStart = textNode.textContent!.indexOf("don't");
    selectTextRange(textNode, dontStart, textNode, dontStart + "don't".length);
    expect(captureSelection()?.word).toBe("don't");
  });

  it('captures cross-node selections', () => {
    const p = document.createElement('p');
    p.innerHTML = 'Visit <b>New</b> <i>York</i> soon.';
    document.body.appendChild(p);

    const boldText = p.querySelector('b')!.firstChild!;
    const italicText = p.querySelector('i')!.firstChild!;
    selectTextRange(boldText, 0, italicText, 'York'.length);

    const result = captureSelection();
    expect(result).not.toBeNull();
    expect(result?.word).toBe('New York');
    expect(result?.sentence).toBe('Visit New York soon.');
  });

  it('supports Arabic, CJK, and decomposed accents (NFD)', () => {
    const p = document.createElement('p');
    p.textContent = 'مرحبا 東京 cafe\u0301';
    document.body.appendChild(p);
    const textNode = p.firstChild!;

    // Arabic
    selectTextRange(textNode, 0, textNode, 'مرحبا'.length);
    expect(captureSelection()?.word).toBe('مرحبا');

    // CJK
    const cjkStart = textNode.textContent!.indexOf('東京');
    selectTextRange(textNode, cjkStart, textNode, cjkStart + '東京'.length);
    expect(captureSelection()?.word).toBe('東京');

    // Decomposed accent (NFD)
    const nfdStart = textNode.textContent!.indexOf('cafe\u0301');
    selectTextRange(textNode, nfdStart, textNode, nfdStart + 'cafe\u0301'.length);
    expect(captureSelection()?.word).toBe('cafe\u0301');
  });

  it('uses document or preferred language for Turkish case folding with safe fallback', () => {
    document.documentElement.lang = 'tr';
    const p = document.createElement('p');
    p.textContent = 'İstanbul çok güzel. Burada istanbul var.';
    document.body.appendChild(p);
    const textNode = p.firstChild!;

    const secondStart = textNode.textContent!.indexOf('istanbul');
    selectTextRange(textNode, secondStart, textNode, secondStart + 'istanbul'.length);

    const result = captureSelection();
    expect(result).not.toBeNull();
    expect(result?.sentence).toBe('Burada istanbul var.');

    // Invalid preferred locale falls back safely without throwing.
    const fallback = captureSelection('not-a-valid-locale-tag-!!!');
    expect(fallback).not.toBeNull();
  });

  it('excludes editable and sensitive elements before extracting context', () => {
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.textContent = 'secret token';
    document.body.appendChild(editable);

    const textNode = editable.firstChild!;
    selectTextRange(textNode, 0, textNode, 'secret'.length);
    expect(captureSelection()).toBeNull();
  });
});
