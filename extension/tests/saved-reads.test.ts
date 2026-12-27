import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extensionStorage } from '../src/lib/extension-storage';
import { READ_DRAFT_KEY, SAVED_READS_KEY, normalizeReadDraft, saveRead, updateSavedRead, validSavedReads } from '../src/lib/saved-reads';
import { captureReadablePage } from '../src/content/read-capture';

const draft = { title: 'An article', url: 'https://example.com/article', text: 'A useful paragraph about learning a language. '.repeat(5) };

beforeEach(() => {
  vi.stubGlobal('chrome', undefined);
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('Saved Reads pilot', () => {
  it('keeps bounded, validated local readings and preserves progress on resave', async () => {
    expect(() => normalizeReadDraft({ ...draft, url: 'javascript:alert(1)' })).toThrow();
    expect(() => normalizeReadDraft({ ...draft, text: 'short' })).toThrow();
    const saved = await saveRead(draft);
    await updateSavedRead(saved.id, 'word');
    await updateSavedRead(saved.id, 'complete');
    const updated = await saveRead({ ...draft, title: 'Edited title' });
    expect(updated.id).toBe(saved.id);
    expect(updated.savedWords).toBe(1);
    expect(updated.completedAt).toBeDefined();
    expect(validSavedReads(await extensionStorage.get(SAVED_READS_KEY, []))).toHaveLength(1);
    await updateSavedRead(saved.id, 'remove');
    expect(validSavedReads(await extensionStorage.get(SAVED_READS_KEY, []))).toEqual([]);
  });

  it('retains at most twenty readings', async () => {
    for (let index = 0; index < 21; index++) {
      await saveRead({ ...draft, url: `https://example.com/${index}` });
    }
    const reads = validSavedReads(await extensionStorage.get(SAVED_READS_KEY, []));
    expect(reads).toHaveLength(20);
    expect(reads.some((read) => read.url === 'https://example.com/0')).toBe(false);
  });

  it('captures visible article blocks only after an explicit request', async () => {
    document.title = 'Learning article';
    document.body.innerHTML = '<nav><p>Navigation with enough words to be filtered out from article capture entirely.</p></nav><article><p>First useful article paragraph with enough detail to read and practice several target vocabulary words.</p><p>Second paragraph adds more content so a saved reading is meaningful for practice.</p></article>';
    const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(() => ({ length: 1 }) as DOMRectList);
    const result = await captureReadablePage();
    expect(result.title).toBe('Learning article');
    expect(result.text).toContain('First useful article');
    expect(result.text).not.toContain('Navigation with enough');
    expect(result.text.length).toBeLessThanOrEqual(12_000);
    rects.mockRestore();
    expect(await extensionStorage.get(READ_DRAFT_KEY, null)).toBeNull();
  });
});
