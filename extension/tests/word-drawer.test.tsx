import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WordDrawer, type DrawerWordItem } from '../src/components/WordDrawer';
import type { LookupResult } from '../src/lib/types';
import { historyEntryIdentity } from '../src/lib/word-identity';

const mocks = vi.hoisted(() => ({
  loadUnifiedSettings: vi.fn(),
  loadSettings: vi.fn(),
  captureSelection: vi.fn(),
}));

vi.mock('../src/lib/settings-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/settings-repository')>()),
  loadUnifiedSettings: mocks.loadUnifiedSettings,
  isHostExcluded: vi.fn(() => false),
}));

vi.mock('../src/lib/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/settings')>()),
  loadSettings: mocks.loadSettings,
}));

vi.mock('../src/content/selection', () => ({
  captureSelection: mocks.captureSelection,
  getAnchorFromRange: vi.fn(),
  isEditableTarget: vi.fn(() => false),
}));

function makeResult(word: string, gloss: string): LookupResult {
  return {
    word,
    language: 'nl',
    lexical: {
      lemma: word,
      unit: word,
      unitKind: 'word',
      partOfSpeech: 'noun',
      definition: gloss,
      equivalents: [gloss],
      candidateId: null,
      provenance: 'ai-generated',
    },
    meanings: [{ part_of_speech: 'noun', definition: gloss, source: 'AI' }],
    examples: [
      {
        sentence: `Een voorbeeld met ${word}.`,
        translation: `An example with ${word}.`,
      },
    ],
  };
}

function makeItem(word: string, gloss: string, lookedUpAt = 1000): DrawerWordItem {
  const result = makeResult(word, gloss);
  return {
    key: `key:${word}`,
    word,
    targetLang: 'en',
    lookedUpAt,
    cached: false,
    sentence: `De zin met ${word}.`,
    result,
    identityKey: `id:${word}`,
  };
}

describe('WordDrawer', () => {
  beforeEach(() => {
    mocks.loadUnifiedSettings.mockResolvedValue({
      enabled: true,
      excludedDomains: [],
      pronunciationRate: 1,
      pronunciationAutoPlay: false,
    });
    mocks.loadSettings.mockResolvedValue({
      targetLang: 'en',
      apiBaseUrl: '',
      enabled: true,
    });
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).__vocabuildContentScriptMounted__;
    document.querySelectorAll('vocabuild-root').forEach((node) => node.remove());
    window.localStorage.removeItem('vocabuild:word-drawer-width');
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders as a right-side drawer with expandable word items', async () => {
    const items = [makeItem('gezellig', 'cosy', 2000), makeItem('fiets', 'bicycle', 1000)];
    const onToggleExpand = vi.fn();
    const onToggleSave = vi.fn();
    const onDelete = vi.fn();
    const onClearAll = vi.fn();
    const onClose = vi.fn();

    render(
      <WordDrawer
        items={items}
        expandedKeys={new Set(['key:gezellig'])}
        activeLookup={{ phase: 'success', key: 'key:gezellig' }}
        savedByIdentityKey={{ 'id:gezellig': true }}
        onToggleExpand={onToggleExpand}
        onClose={onClose}
        onRetryActive={vi.fn()}
        onToggleSave={onToggleSave}
        onDelete={onDelete}
        onClearAll={onClearAll}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const dialog = screen.getByRole('dialog', { name: 'Vocabuild' });
    expect(dialog).toHaveStyle({ position: 'fixed', right: '0px', top: '0px', bottom: '0px' });

    // Active selected word is rendered once as the expanded list item
    const gezelligRows = screen.getAllByRole('button', { name: /gezellig/i });
    expect(gezelligRows).toHaveLength(1);
    expect(gezelligRows[0]).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('noun · cosy')).toBeInTheDocument();
    expect(screen.getByLabelText('Example sentence')).toHaveTextContent('An example with gezellig.');
    expect(screen.getAllByRole('button', { name: 'Remove saved word' }).length).toBeGreaterThanOrEqual(1);

    // Language pair and content disclaimer tooltip live in the drawer header
    expect(dialog).toHaveTextContent('Dutch');
    expect(dialog).toHaveTextContent('English');
    const disclaimerButtons = screen.getAllByRole('button', { name: 'Content disclaimer' });
    expect(disclaimerButtons).toHaveLength(1);
    fireEvent.mouseOver(disclaimerButtons[0]);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(
      'Examples and explanations are AI-generated and may contain mistakes. Dictionary definitions are quoted from their source.',
    );

    // Delete-all icon sits to the right of the disclaimer icon, before close.
    const clearAllButton = screen.getByRole('button', { name: 'Delete all words' });
    const closeButton = screen.getByRole('button', { name: 'Close word drawer' });
    expect(
      disclaimerButtons[0].compareDocumentPosition(clearAllButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(clearAllButton.nextElementSibling).toBe(closeButton);
    fireEvent.click(clearAllButton);
    // First click enters confirm mode, second click confirms
    expect(onClearAll).not.toHaveBeenCalled();
    const confirmButton = screen.getByRole('button', { name: 'Confirm delete all words' });
    fireEvent.click(confirmButton);
    expect(onClearAll).toHaveBeenCalledTimes(1);

    // Unexpanded item exposes a save/unsave icon button
    const saveButtons = screen.getAllByRole('button', { name: 'Save word' });
    expect(saveButtons).toHaveLength(1);
    fireEvent.click(saveButtons[0]);
    expect(onToggleSave).toHaveBeenCalledWith(items[1]);

    // Collapsed item is visible in the list and expands when clicked
    const fietsButton = screen.getByRole('button', { name: /fiets/i });
    expect(fietsButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('An example with fiets.')).not.toBeInTheDocument();

    fireEvent.click(fietsButton);
    expect(onToggleExpand).toHaveBeenCalledWith(items[1]);

    // Delete icon sits next to save in the item header and removes that word
    const fietsItem = fietsButton.parentElement!.parentElement!;
    const deleteButton = fietsItem.querySelector(
      'button[aria-label="Delete word"]',
    ) as HTMLButtonElement | null;
    expect(deleteButton).not.toBeNull();
    const saveButton = fietsItem.querySelector(
      'button[aria-label="Save word"]',
    ) as HTMLButtonElement | null;
    expect(saveButton).not.toBeNull();
    expect(deleteButton!.previousElementSibling).toBe(saveButton);
    fireEvent.click(deleteButton!);
    expect(onDelete).toHaveBeenCalledWith(items[1]);

    // Close button works
    fireEvent.click(screen.getByRole('button', { name: 'Close word drawer' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('resizes the drawer by dragging its left border or with arrow keys', async () => {
    const items = [makeItem('gezellig', 'cosy', 2000)];
    render(
      <WordDrawer
        items={items}
        expandedKeys={new Set()}
        activeLookup={{ phase: 'success', key: 'key:gezellig' }}
        savedByIdentityKey={{}}
        onToggleExpand={vi.fn()}
        onClose={vi.fn()}
        onRetryActive={vi.fn()}
        onToggleSave={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const handle = screen.getByRole('separator', { name: 'Resize word drawer' });
    expect(handle).toHaveAttribute('aria-valuenow', '400');

    fireEvent.pointerDown(handle, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: 300,
    });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 200 });
    expect(handle).toHaveAttribute('aria-valuenow', '500');
    fireEvent.pointerUp(handle, { pointerId: 1 });

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle).toHaveAttribute('aria-valuenow', '484');

    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(handle).toHaveAttribute('aria-valuenow', '500');
  });

  it('opens the drawer on selection, preserves history words, and expands clicked words', async () => {
    vi.resetModules();

    const historyItem = makeResult('boek', 'book');
    const firstLookup = makeResult('huis', 'house');
    const secondLookup = makeResult('boom', 'tree');

    let currentSelection = {
      word: 'huis',
      sentence: 'Het huis is groot.',
      context: 'Het huis is groot.',
      anchor: { top: 10, left: 10, right: 40, bottom: 25, width: 30, height: 15 },
    };

    const range = { cloneRange: vi.fn(() => range) } as unknown as Range;
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 1,
      getRangeAt: vi.fn(() => range),
    } as unknown as Selection);
    mocks.captureSelection.mockImplementation(() => currentSelection);

    const sendMessage = vi.fn(async (msg: { type: string; word?: string }) => {
      if (msg.type === 'HISTORY_LIST') {
        return {
          ok: true,
          entries: [
            {
              word: 'boek',
              targetLang: 'en',
              lookedUpAt: 500,
              result: historyItem,
              identityKey: 'history-boek',
            },
          ],
        };
      }
      if (msg.type === 'LOOKUP') {
        const result = msg.word === 'boom' ? secondLookup : firstLookup;
        return { ok: true, cached: false, ...result };
      }
      if (msg.type === 'VOCAB_STATUS') {
        return { ok: true, saved: false };
      }
      if (msg.type === 'HISTORY_CLEAR') {
        return { ok: true };
      }
      return { ok: false };
    });

    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) },
        sync: { get: vi.fn(async () => ({})) },
      },
    });

    const { mountContentScript, lookupSelection } = await import('../src/content/ContentScript');
    mountContentScript();
    lookupSelection();

    await waitFor(() => {
      const host = document.querySelector('vocabuild-root');
      expect(host?.shadowRoot?.textContent).toContain('house');
      expect(host?.shadowRoot?.textContent).toContain('boek');
    });

    // The freshly selected word appears once, expanded as the active list item.
    const initialShadow = document.querySelector('vocabuild-root')!.shadowRoot!;
    const huisRows = Array.from(initialShadow.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.includes('huis'),
    );
    expect(huisRows).toHaveLength(1);
    expect(huisRows[0].getAttribute('aria-expanded')).toBe('true');
    expect(
      Array.from(initialShadow.querySelectorAll('button')).filter(
        (btn) => btn.getAttribute('aria-expanded') === 'true',
      ),
    ).toHaveLength(1);

    // Select a second word: drawer stays open and both words remain in the list
    currentSelection = {
      word: 'boom',
      sentence: 'De boom is hoog.',
      context: 'De boom is hoog.',
      anchor: { top: 40, left: 10, right: 40, bottom: 55, width: 30, height: 15 },
    };
    lookupSelection();

    await waitFor(() => {
      const host = document.querySelector('vocabuild-root');
      expect(host?.shadowRoot?.textContent).toContain('tree');
      expect(host?.shadowRoot?.textContent).toContain('huis');
      expect(host?.shadowRoot?.textContent).toContain('boek');
    });

    const shadow = document.querySelector('vocabuild-root')!.shadowRoot!;
    const getDrawerRowWords = () =>
      Array.from(
        shadow.querySelectorAll<HTMLButtonElement>(
          'button[aria-expanded]',
        ),
      )
        .map((btn) => btn.querySelector('span')?.textContent?.trim())
        .filter((word): word is string => Boolean(word));
    const boomRows = Array.from(shadow.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.includes('boom'),
    );
    expect(boomRows).toHaveLength(1);
    expect(boomRows[0].getAttribute('aria-expanded')).toBe('true');
    expect(
      Array.from(shadow.querySelectorAll('button')).filter(
        (btn) => btn.getAttribute('aria-expanded') === 'true',
      ),
    ).toHaveLength(1);
    expect(getDrawerRowWords()).toEqual(['boom', 'huis', 'boek']);

    // Clicking the collapsed history word "boek" expands its details and
    // rotates it to the front while the words above it wrap below.
    const boekBtn = Array.from(shadow.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('boek'),
    );
    expect(boekBtn).toBeDefined();
    expect(boekBtn?.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(boekBtn!);

    await waitFor(() => {
      expect(boekBtn?.getAttribute('aria-expanded')).toBe('true');
      expect(shadow.textContent).toContain('An example with boek.');
    });
    expect(getDrawerRowWords()).toEqual(['boek', 'boom', 'huis']);
    expect(
      Array.from(shadow.querySelectorAll('button')).filter(
        (btn) => btn.getAttribute('aria-expanded') === 'true',
      ),
    ).toHaveLength(1);

    // Opening another word closes the previously open word card and rotates
    // the clicked word to the front as well.
    const huisBtn = Array.from(shadow.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('huis'),
    );
    expect(huisBtn).toBeDefined();
    fireEvent.click(huisBtn!);
    await waitFor(() => {
      expect(huisBtn?.getAttribute('aria-expanded')).toBe('true');
      expect(boekBtn?.getAttribute('aria-expanded')).toBe('false');
    });
    expect(getDrawerRowWords()).toEqual(['huis', 'boek', 'boom']);

    // Deleting the word removes it from the drawer and lookup history
    const boekItem = boekBtn!.parentElement!.parentElement!;
    const boekDelete = boekItem.querySelector(
      'button[aria-label="Delete word"]',
    ) as HTMLButtonElement | null;
    expect(boekDelete).not.toBeNull();
    fireEvent.click(boekDelete!);

    await waitFor(() => {
      expect(shadow.textContent).not.toContain('boek');
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'HISTORY_REMOVE',
        identityKey: historyEntryIdentity({
          word: 'boek',
          targetLang: 'en',
          result: historyItem,
        }),
      });
    });

    // Fresh lookup deletions also use the canonical history identity.
    const boomBtn = Array.from(shadow.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('boom'),
    );
    expect(boomBtn).toBeDefined();
    const boomItem = boomBtn!.parentElement!.parentElement!;
    const boomDelete = boomItem.querySelector(
      'button[aria-label="Delete word"]',
    ) as HTMLButtonElement | null;
    expect(boomDelete).not.toBeNull();
    fireEvent.click(boomDelete!);

    await waitFor(() => {
      expect(shadow.textContent).not.toContain('boom');
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'HISTORY_REMOVE',
        identityKey: historyEntryIdentity({
          word: 'boom',
          targetLang: 'en',
          result: secondLookup,
        }),
      });
    });

    // Deleting all words clears the remaining list and lookup history.
    const clearAllButton = shadow.querySelector(
      'button[aria-label="Delete all words"]',
    ) as HTMLButtonElement | null;
    expect(clearAllButton).not.toBeNull();
    expect(clearAllButton).not.toBeDisabled();
    fireEvent.click(clearAllButton!);
    // First click enters confirm mode
    expect(sendMessage).not.toHaveBeenCalledWith({ type: 'HISTORY_CLEAR' });
    // Second click on the confirm button confirms
    const confirmButton = shadow.querySelector(
      'button[aria-label="Confirm delete all words"]',
    ) as HTMLButtonElement | null;
    expect(confirmButton).not.toBeNull();
    fireEvent.click(confirmButton!);

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({ type: 'HISTORY_CLEAR' });
      expect(getDrawerRowWords()).toEqual([]);
      expect(shadow.textContent).not.toContain('huis');
      expect(shadow.textContent).toContain(
        'Select any word on the page to look it up and add it to this drawer.',
      );
    });
    expect(clearAllButton).toBeDisabled();
  });

  it('opens the drawer with lookup history and no active lookup', async () => {
    vi.resetModules();

    const historyItem = makeResult('boek', 'book');
    const sendMessage = vi.fn(async (msg: { type: string }) => {
      if (msg.type === 'HISTORY_LIST') {
        return {
          ok: true,
          entries: [
            {
              word: 'boek',
              targetLang: 'en',
              lookedUpAt: 500,
              result: historyItem,
              identityKey: 'history-boek',
            },
          ],
        };
      }
      if (msg.type === 'VOCAB_STATUS') {
        return { ok: true, saved: false };
      }
      return { ok: false };
    });

    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) },
        sync: { get: vi.fn(async () => ({})) },
      },
    });

    const { mountContentScript, openWordDrawer } = await import('../src/content/ContentScript');
    mountContentScript();

    await expect(openWordDrawer()).resolves.toBe(true);

    await waitFor(() => {
      const host = document.querySelector('vocabuild-root');
      expect(host?.shadowRoot?.textContent).toContain('boek');
      expect(host?.shadowRoot?.textContent).toContain('book');
    });
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'LOOKUP' }),
    );
  });

  it('slides a newly expanded word to the top of the list', async () => {
    const items = [makeItem('gezellig', 'cosy', 2000), makeItem('fiets', 'bicycle', 1000)];

    const { rerender } = render(
      <WordDrawer
        items={items}
        expandedKeys={new Set()}
        activeLookup={{ phase: 'idle' }}
        savedByIdentityKey={{}}
        onToggleExpand={vi.fn()}
        onClose={vi.fn()}
        onRetryActive={vi.fn()}
        onToggleSave={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const list = screen.getByRole('region', { name: 'Saved words list' });
    const scrollTo = vi.fn();
    list.scrollTo = scrollTo;
    Object.defineProperty(list, 'scrollTop', {
      value: 50,
      configurable: true,
      writable: true,
    });
    list.getBoundingClientRect = () =>
      ({ top: 100, bottom: 700, left: 0, right: 400, width: 400, height: 600 }) as DOMRect;

    const fietsButton = screen.getByRole('button', { name: /fiets/i });
    const fietsItem = fietsButton.parentElement!.parentElement!;
    fietsItem.getBoundingClientRect = () =>
      ({ top: 600, bottom: 650, left: 0, right: 390, width: 390, height: 50 }) as DOMRect;

    const getComputedStyleSpy = vi
      .spyOn(window, 'getComputedStyle')
      .mockReturnValue({ paddingTop: '12px' } as CSSStyleDeclaration);

    rerender(
      <WordDrawer
        items={items}
        expandedKeys={new Set(['key:fiets'])}
        activeLookup={{ phase: 'idle' }}
        savedByIdentityKey={{}}
        onToggleExpand={vi.fn()}
        onClose={vi.fn()}
        onRetryActive={vi.fn()}
        onToggleSave={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(scrollTo).toHaveBeenCalledWith({
      top: 538,
      behavior: 'smooth',
    });
    getComputedStyleSpy.mockRestore();
  });

  it('re-aligns a newly expanded word after expansion adds enough scroll room', async () => {
    const items = [makeItem('gezellig', 'cosy', 2000), makeItem('fiets', 'bicycle', 1000)];

    const { rerender } = render(
      <WordDrawer
        items={items}
        expandedKeys={new Set()}
        activeLookup={{ phase: 'idle' }}
        savedByIdentityKey={{}}
        onToggleExpand={vi.fn()}
        onClose={vi.fn()}
        onRetryActive={vi.fn()}
        onToggleSave={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const list = screen.getByRole('region', { name: 'Saved words list' });
    let scrollTop = 400;
    let maxScroll = 500;
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      scrollTop = Math.max(0, Math.min(top ?? 0, maxScroll));
    });
    Object.defineProperty(list, 'scrollTop', {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, maxScroll));
      },
      configurable: true,
    });
    list.scrollTo = scrollTo;
    list.getBoundingClientRect = () =>
      ({ top: 100, bottom: 700, left: 0, right: 400, width: 400, height: 600 }) as DOMRect;

    const fietsButton = screen.getByRole('button', { name: /fiets/i });
    const fietsItem = fietsButton.parentElement!.parentElement!;
    fietsItem.getBoundingClientRect = () =>
      ({
        top: 1100 - scrollTop,
        bottom: 1150 - scrollTop,
        left: 0,
        right: 390,
        width: 390,
        height: 50,
      }) as DOMRect;

    const getComputedStyleSpy = vi
      .spyOn(window, 'getComputedStyle')
      .mockReturnValue({ paddingTop: '12px' } as CSSStyleDeclaration);

    try {
      rerender(
        <WordDrawer
          items={items}
          expandedKeys={new Set(['key:fiets'])}
          activeLookup={{ phase: 'idle' }}
          savedByIdentityKey={{}}
          onToggleExpand={vi.fn()}
          onClose={vi.fn()}
          onRetryActive={vi.fn()}
          onToggleSave={vi.fn()}
          onDelete={vi.fn()}
        />,
      );

      // The first attempt is clamped because the Collapse has not grown yet.
      expect(scrollTo).toHaveBeenCalledWith({ top: 988, behavior: 'smooth' });
      expect(scrollTop).toBe(500);

      // Once the Collapse finishes, the retry reaches the real target.
      maxScroll = 1200;
      await waitFor(() => {
        expect(scrollTop).toBe(988);
      });
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 988, behavior: 'smooth' });
    } finally {
      getComputedStyleSpy.mockRestore();
    }
  });

  it('omits duplicate grammatical context, meaning, language pair, and disclaimer when expanded in the drawer', async () => {
    const items = [makeItem('fiets', 'bicycle', 1000)];

    render(
      <WordDrawer
        items={items}
        expandedKeys={new Set(['key:fiets'])}
        activeLookup={{ phase: 'idle' }}
        savedByIdentityKey={{}}
        onToggleExpand={vi.fn()}
        onClose={vi.fn()}
        onRetryActive={vi.fn()}
        onToggleSave={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Summary under the unexpanded header shows POS and meaning once
    expect(screen.getByText('noun · bicycle')).toBeInTheDocument();
    // Expanded embedded card does not duplicate "Meaning in context" or language pair
    expect(screen.queryByLabelText('Meaning in context')).not.toBeInTheDocument();
    expect(screen.getAllByText('Dutch')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Content disclaimer' })).toHaveLength(1);
    // Sound button and example remain available in the expanded card
    expect(screen.getByRole('button', { name: 'Listen to this word' })).toBeInTheDocument();
    expect(screen.getByLabelText('Example sentence')).toHaveTextContent('An example with fiets.');
  });
});
