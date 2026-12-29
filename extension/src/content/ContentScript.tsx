import { useCallback, useEffect, useRef, useState } from 'react';
import createCache from '@emotion/cache';
import { CacheProvider } from '@emotion/react';
import { Box } from '@mui/material';
import { createRoot, type Root } from 'react-dom/client';

import { AppThemeProvider } from '../components/AppThemeProvider';
import {
  WordDrawer,
  type ActiveLookupState,
  type DrawerWordItem,
} from '../components/WordDrawer';
import { extensionStorage } from '../lib/extension-storage';
import { VOCAB_REVISION_KEY } from '../lib/revision';
import { loadSettings } from '../lib/settings';
import { isHostExcluded, loadUnifiedSettings } from '../lib/settings-repository';
import type {
  HistoryEntry,
  LookupErrorPayload,
  LookupMessage,
  LookupResponse,
  SelectionInfo,
  TargetLang,
  VocabStatusMessage,
  VocabStatusResponse,
  VocabToggleMessage,
  VocabToggleResponse,
} from '../lib/types';
import {
  buildLookupIdentityKey,
  historyEntryIdentity,
  lookupResultToWord,
} from '../lib/word-identity';
import { captureSelection, isEditableTarget } from './selection';

interface SelectionRequest {
  id: number;
  word: string;
  sentence: string;
  context: string;
}

interface ContentDrawerProps {
  selection: SelectionRequest | null;
  onClose: () => void;
}

function historyEntryToDrawerItem(entry: HistoryEntry): DrawerWordItem {
  const historyIdentityKey = historyEntryIdentity(entry);
  const identityKey = entry.result
    ? buildLookupIdentityKey(entry.result, entry.targetLang)
    : historyIdentityKey;
  const key =
    identityKey ?? `${entry.word}:${entry.targetLang}:${entry.lookedUpAt}`;
  return {
    key,
    word: entry.word,
    targetLang: entry.targetLang,
    lookedUpAt: entry.lookedUpAt,
    result: entry.result,
    identityKey,
    historyIdentityKey,
  };
}

function formatLookupFailure(error: unknown): LookupErrorPayload {
  const detail = error instanceof Error ? error.message : String(error);
  const reloaded = /Extension context invalidated/i.test(detail);
  return {
    code: reloaded ? 'extension_reloaded' : 'unknown',
    message: reloaded
      ? 'The extension was reloaded. Refresh this page and try again.'
      : 'Could not reach the extension background worker. Try reloading the page.',
  };
}

/**
 * The in-page React tree running inside the drawer's Shadow DOM.
 * Owns the active lookup flow, the persistent expandable word list,
 * and vocabulary save state synchronization.
 */
function ContentDrawer({ selection, onClose }: ContentDrawerProps) {
  const [items, setItems] = useState<DrawerWordItem[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [activeLookup, setActiveLookup] = useState<ActiveLookupState>(() =>
    selection
      ? {
          phase: 'loading',
          word: selection.word,
          sentence: selection.sentence,
        }
      : { phase: 'idle' },
  );
  const [savedByIdentityKey, setSavedByIdentityKey] = useState<
    Record<string, boolean>
  >({});
  const [loadingItemKeys, setLoadingItemKeys] = useState<Record<string, boolean>>(
    {},
  );
  const [errorByItemKey, setErrorByItemKey] = useState<
    Record<string, LookupErrorPayload>
  >({});
  const [moreExamplesKey, setMoreExamplesKey] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const requestSeq = useRef(0);
  const historyGenerationRef = useRef(0);
  const targetLangRef = useRef<TargetLang>('en');
  const itemsRef = useRef<DrawerWordItem[]>(items);
  itemsRef.current = items;
  const expandedKeysRef = useRef<Set<string>>(expandedKeys);
  expandedKeysRef.current = expandedKeys;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeq.current += 1;
    };
  }, []);

  const checkVocabStatus = useCallback(async (identityKey: string) => {
    if (!identityKey) return;
    const message: VocabStatusMessage = { type: 'VOCAB_STATUS', identityKey };
    try {
      const response = (await chrome.runtime.sendMessage(message)) as
        | VocabStatusResponse
        | undefined;
      if (!mountedRef.current || !response?.ok) return;
      setSavedByIdentityKey((prev) =>
        prev[identityKey] === response.saved
          ? prev
          : { ...prev, [identityKey]: response.saved },
      );
    } catch (error) {
      console.warn('[Vocabuild] Could not read saved vocabulary status.', error);
    }
  }, []);

  // Load saved lookup history into the drawer list on mount.
  useEffect(() => {
    let cancelled = false;
    const generation = historyGenerationRef.current;
    void (async () => {
      try {
        const response = (await chrome.runtime.sendMessage({
          type: 'HISTORY_LIST',
          count: 50,
        })) as
          | { ok: true; entries: HistoryEntry[] }
          | { ok: false; error?: string }
          | undefined;
        if (
          cancelled ||
          !mountedRef.current ||
          generation !== historyGenerationRef.current ||
          !response?.ok
        ) {
          return;
        }
        const historyItems = response.entries.map(historyEntryToDrawerItem);
        setItems((prev) => {
          const seen = new Set(prev.map((item) => item.key));
          const merged = [...prev];
          for (const entry of historyItems) {
            if (!seen.has(entry.key)) {
              seen.add(entry.key);
              merged.push(entry);
            }
          }
          return merged;
        });
      } catch (error) {
        console.warn('[Vocabuild] Could not load lookup history.', error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Keep saved status synced when vocabulary changes elsewhere (e.g. dashboard).
  useEffect(() => {
    const unsubscribe = extensionStorage.subscribe((changedKey) => {
      if (changedKey !== VOCAB_REVISION_KEY) return;
      const keysToRefresh = new Set<string>();
      for (const item of itemsRef.current) {
        if (item.identityKey && expandedKeysRef.current.has(item.key)) {
          keysToRefresh.add(item.identityKey);
        }
      }
      keysToRefresh.forEach((key) => {
        void checkVocabStatus(key);
      });
    });
    return unsubscribe;
  }, [checkVocabStatus]);

  const performLookup = useCallback(
    async (
      req: SelectionRequest,
      targetLang: TargetLang,
    ): Promise<void> => {
      const requestId = ++requestSeq.current;
      const message: LookupMessage = {
        type: 'LOOKUP',
        word: req.word,
        sentence: req.sentence,
        context: req.context,
        targetLang,
      };

      let response: LookupResponse | undefined;
      try {
        response = (await chrome.runtime.sendMessage(message)) as
          | LookupResponse
          | undefined;
      } catch (error) {
        if (!mountedRef.current || requestId !== requestSeq.current) return;
        setActiveLookup({
          phase: 'error',
          word: req.word,
          sentence: req.sentence,
          error: formatLookupFailure(error),
          retrying: false,
        });
        return;
      }

      if (!mountedRef.current || requestId !== requestSeq.current) return;

      if (!response) {
        setActiveLookup({
          phase: 'error',
          word: req.word,
          sentence: req.sentence,
          error: {
            code: 'unknown',
            message: 'The extension background worker returned no response.',
          },
          retrying: false,
        });
        return;
      }

      if (response.ok) {
        const { ok: _ok, cached, ...data } = response;
        const identityKey = buildLookupIdentityKey(data, targetLang);
        const word = data.word || req.word;
        const newItem: DrawerWordItem = {
          key: identityKey,
          word,
          targetLang,
          lookedUpAt: Date.now(),
          cached,
          sentence: req.sentence,
          context: req.context,
          result: data,
          identityKey,
          historyIdentityKey: historyEntryIdentity({
            word,
            targetLang,
            result: data,
          }),
        };

        setItems((prev) => [
          newItem,
          ...prev.filter((item) => item.key !== identityKey),
        ]);
        // Show the freshly looked-up word as the single expanded list item.
        setExpandedKeys(new Set([identityKey]));
        setActiveLookup({ phase: 'success', key: identityKey });
        void checkVocabStatus(identityKey);
      } else {
        setActiveLookup({
          phase: 'error',
          word: req.word,
          sentence: req.sentence,
          error: response.error ?? {
            code: 'unknown',
            message: 'The lookup failed without an error message.',
          },
          retrying: false,
        });
      }
    },
    [checkVocabStatus],
  );

  useEffect(() => {
    let cancelled = false;
    if (!selection) {
      setActiveLookup({ phase: 'idle' });
      return () => {
        cancelled = true;
      };
    }
    setActiveLookup({
      phase: 'loading',
      word: selection.word,
      sentence: selection.sentence,
    });

    void (async () => {
      const settings = await loadSettings();
      if (cancelled) return;
      targetLangRef.current = settings.targetLang;
      await performLookup(selection, settings.targetLang);
    })();

    return () => {
      cancelled = true;
    };
  }, [selection, performLookup]);

  const handleRetryActive = useCallback(() => {
    if (!selection) return;
    if (
      activeLookup.phase === 'error' &&
      activeLookup.error.code === 'extension_reloaded'
    ) {
      window.location.reload();
      return;
    }
    if (activeLookup.phase === 'error' && activeLookup.retrying) return;
    setActiveLookup({
      phase: 'error',
      word: selection.word,
      sentence: selection.sentence,
      error:
        activeLookup.phase === 'error'
          ? activeLookup.error
          : { code: 'unknown', message: 'Retrying…' },
      retrying: true,
    });

    void (async () => {
      try {
        const settings = await loadSettings();
        if (!mountedRef.current) return;
        targetLangRef.current = settings.targetLang;
        await performLookup(selection, settings.targetLang);
      } catch (error) {
        if (!mountedRef.current) return;
        console.warn('[Vocabuild] Could not reload lookup settings.', error);
        setActiveLookup({
          phase: 'error',
          word: selection.word,
          sentence: selection.sentence,
          error: {
            code: 'unknown',
            message: 'Could not reload settings. Try again.',
          },
          retrying: false,
        });
      }
    })();
  }, [activeLookup, performLookup, selection]);

  const loadItemDetails = useCallback(
    async (item: DrawerWordItem) => {
      if (item.result || loadingItemKeys[item.key]) return;
      setLoadingItemKeys((prev) => ({ ...prev, [item.key]: true }));
      setErrorByItemKey((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });

      try {
        const response = (await chrome.runtime.sendMessage({
          type: 'LOOKUP',
          word: item.word,
          sentence: item.sentence ?? '',
          context: item.context ?? '',
          targetLang: item.targetLang,
        } satisfies LookupMessage)) as LookupResponse | undefined;

        if (!mountedRef.current) return;

        if (!response) {
          setErrorByItemKey((prev) => ({
            ...prev,
            [item.key]: {
              code: 'unknown',
              message: 'The extension background worker returned no response.',
            },
          }));
          return;
        }

        if (response.ok) {
          const { ok: _ok, cached, ...data } = response;
          const identityKey = buildLookupIdentityKey(data, item.targetLang);
          setItems((prev) =>
            prev.map((entry) =>
              entry.key === item.key
                ? {
                    ...entry,
                    result: data,
                    cached,
                    identityKey,
                    historyIdentityKey:
                      entry.historyIdentityKey ??
                      historyEntryIdentity({
                        word: data.word || entry.word,
                        targetLang: entry.targetLang,
                        result: data,
                      }),
                  }
                : entry,
            ),
          );
          void checkVocabStatus(identityKey);
        } else {
          setErrorByItemKey((prev) => ({
            ...prev,
            [item.key]: response.error,
          }));
        }
      } catch (error) {
        if (!mountedRef.current) return;
        setErrorByItemKey((prev) => ({
          ...prev,
          [item.key]: formatLookupFailure(error),
        }));
      } finally {
        if (mountedRef.current) {
          setLoadingItemKeys((prev) => {
            const next = { ...prev };
            delete next[item.key];
            return next;
          });
        }
      }
    },
    [checkVocabStatus, loadingItemKeys],
  );

  const handleToggleExpand = useCallback(
    (item: DrawerWordItem) => {
      const willExpand = !expandedKeysRef.current.has(item.key);
      // Only one word card stays open at a time; clicking the open word closes it.
      setExpandedKeys(willExpand ? new Set([item.key]) : new Set());

      if (willExpand) {
        // Carousel rotation: the clicked word becomes the first item and the
        // words above it wrap around to the bottom, keeping their order.
        setItems((prev) => {
          const clickedIndex = prev.findIndex((entry) => entry.key === item.key);
          if (clickedIndex <= 0) return prev;
          return [...prev.slice(clickedIndex), ...prev.slice(0, clickedIndex)];
        });
        if (item.identityKey && savedByIdentityKey[item.identityKey] === undefined) {
          void checkVocabStatus(item.identityKey);
        }
        if (!item.result) {
          void loadItemDetails(item);
        }
      }
    },
    [checkVocabStatus, loadItemDetails, savedByIdentityKey],
  );

  const handleToggleSave = useCallback(async (item: DrawerWordItem) => {
    if (!item.result) return;
    const identityKey =
      item.identityKey ?? buildLookupIdentityKey(item.result, item.targetLang);
    const source = window.location.hostname || 'Web lookup';
    const message: VocabToggleMessage = {
      type: 'VOCAB_TOGGLE',
      identityKey,
      word: lookupResultToWord(item.result, item.targetLang, source),
    };

    try {
      const response = (await chrome.runtime.sendMessage(message)) as
        | VocabToggleResponse
        | undefined;
      if (!response?.ok) {
        if (response) {
          console.warn(
            `[Vocabuild] Could not update saved vocabulary: ${response.error}`,
          );
        }
        return;
      }
      if (mountedRef.current) {
        setSavedByIdentityKey((prev) => ({
          ...prev,
          [identityKey]: response.saved,
        }));
      }
    } catch (error) {
      console.warn('[Vocabuild] Could not update saved vocabulary.', error);
    }
  }, []);

  const handleDelete = useCallback(async (item: DrawerWordItem) => {
    const identityKey =
      item.historyIdentityKey ??
      (item.result
        ? historyEntryIdentity({
            word: item.word,
            targetLang: item.targetLang,
            result: item.result,
          })
        : item.identityKey);

    setItems((prev) => prev.filter((entry) => entry.key !== item.key));
    setExpandedKeys((prev) => {
      if (!prev.has(item.key)) return prev;
      const next = new Set(prev);
      next.delete(item.key);
      return next;
    });
    setLoadingItemKeys((prev) => {
      if (!(item.key in prev)) return prev;
      const next = { ...prev };
      delete next[item.key];
      return next;
    });
    setErrorByItemKey((prev) => {
      if (!(item.key in prev)) return prev;
      const next = { ...prev };
      delete next[item.key];
      return next;
    });
    setMoreExamplesKey((prev) => (prev === item.key ? null : prev));
    setActiveLookup((prev) =>
      prev.phase === 'success' && prev.key === item.key
        ? { phase: 'idle' }
        : prev,
    );

    if (!identityKey) return;
    try {
      await chrome.runtime.sendMessage({
        type: 'HISTORY_REMOVE',
        identityKey,
      });
    } catch (error) {
      console.warn('[Vocabuild] Could not delete lookup history entry.', error);
    }
  }, []);

  const handleClearAll = useCallback(async () => {
    historyGenerationRef.current += 1;
    requestSeq.current += 1;
    setItems([]);
    setExpandedKeys(new Set());
    setLoadingItemKeys({});
    setErrorByItemKey({});
    setMoreExamplesKey(null);
    setActiveLookup({ phase: 'idle' });

    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'HISTORY_CLEAR',
      })) as { ok: boolean; error?: string } | undefined;
      if (response && !response.ok) {
        console.warn(
          `[Vocabuild] Could not clear lookup history: ${response.error ?? 'unknown error'}`,
        );
      }
    } catch (error) {
      console.warn('[Vocabuild] Could not clear lookup history.', error);
    }
  }, []);

  const handleMoreExamples = useCallback(
    async (item: DrawerWordItem) => {
      if (moreExamplesKey || !item.result) return;
      setMoreExamplesKey(item.key);
      try {
        const response = (await chrome.runtime.sendMessage({
          type: 'MORE_EXAMPLES',
          word: item.word,
          sentence: item.sentence ?? '',
          context: item.context ?? '',
          targetLang: item.targetLang,
          result: item.result,
        })) as LookupResponse | undefined;
        if (!mountedRef.current) return;
        if (response?.ok) {
          const { ok: _ok, cached, ...data } = response;
          setItems((prev) =>
            prev.map((entry) =>
              entry.key === item.key
                ? { ...entry, result: data, cached }
                : entry,
            ),
          );
        }
      } catch (error) {
        console.warn('[Vocabuild] Could not generate more examples.', error);
      } finally {
        if (mountedRef.current) {
          setMoreExamplesKey(null);
        }
      }
    },
    [moreExamplesKey],
  );

  return (
    <Box
      sx={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
      }}
    >
      <WordDrawer
        items={items}
        expandedKeys={expandedKeys}
        activeLookup={activeLookup}
        savedByIdentityKey={savedByIdentityKey}
        loadingItemKeys={loadingItemKeys}
        errorByItemKey={errorByItemKey}
        moreExamplesKey={moreExamplesKey}
        onToggleExpand={handleToggleExpand}
        onClose={onClose}
        onRetryActive={handleRetryActive}
        onRetryItem={(item) => void loadItemDetails(item)}
        onToggleSave={(item) => void handleToggleSave(item)}
        onDelete={(item) => void handleDelete(item)}
        onClearAll={() => void handleClearAll()}
        onMoreExamples={(item) => void handleMoreExamples(item)}
      />
    </Box>
  );
}

/* -------------------------------------------------------------------------- */
/*                        Shadow DOM mount + page events                       */
/* -------------------------------------------------------------------------- */

const HOST_TAG = 'vocabuild-root';
const MOUNTED_FLAG = '__vocabuildContentScriptMounted__';
const DEDUPE_WINDOW_MS = 900;

interface ShadowMount {
  host: HTMLElement;
  root: Root;
  emotionCache: ReturnType<typeof createCache>;
}

interface ActiveDrawer extends ShadowMount {
  signature: string;
}

let activeDrawer: ActiveDrawer | null = null;
let selectionSeq = 0;
let lastShownAt = 0;
let listenersBound = false;
let lookupEnabled = true;
let enabledSettingsReady: Promise<void> | null = null;
let enabledSettingsGeneration = 0;

function ensureEnabledState(): Promise<void> {
  if (!enabledSettingsReady) {
    const generation = ++enabledSettingsGeneration;
    const pending = loadUnifiedSettings()
      .then((settings) => {
        if (generation !== enabledSettingsGeneration) return;
        lookupEnabled =
          settings.enabled &&
          !isHostExcluded(window.location.hostname, settings.excludedDomains);
        if (!lookupEnabled) closeActiveDrawer();
      })
      .catch((error: unknown) => {
        // Keep the last known state, but allow the next selection to retry.
        if (generation === enabledSettingsGeneration) {
          if (
            !(
              error instanceof Error &&
              /Extension context invalidated/i.test(error.message)
            )
          ) {
            console.warn('[Vocabuild] Could not refresh lookup settings.', error);
          }
        }
      })
      .finally(() => {
        if (generation === enabledSettingsGeneration) {
          enabledSettingsReady = null;
        }
      });
    enabledSettingsReady = pending;
  }
  return enabledSettingsReady;
}

function invalidateEnabledState(): Promise<void> {
  const previous = enabledSettingsReady;
  const generation = ++enabledSettingsGeneration;
  const refreshed = (previous ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => {
      if (generation !== enabledSettingsGeneration) return;
      enabledSettingsReady = null;
      return ensureEnabledState();
    });
  enabledSettingsReady = refreshed;
  return refreshed;
}

const HOST_STYLE = [
  'all: initial',
  'position: fixed !important',
  'inset: 0 !important',
  'display: block !important',
  'width: 100vw !important',
  'height: 100vh !important',
  'z-index: 2147483647 !important',
  'pointer-events: none !important',
  'overflow: hidden !important',
  'visibility: visible !important',
  'opacity: 1 !important',
].join('; ');

const SHADOW_BASE_CSS = `
  #vocabuild-mount,
  #vocabuild-mount * {
    box-sizing: border-box;
  }
  #vocabuild-mount {
    font-family: "Inter", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont,
      "Helvetica Neue", Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    animation: vb-in 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  @keyframes vb-in { from { opacity: 0; translate: 16px 0; } }
  @media (prefers-reduced-motion: reduce) { #vocabuild-mount { animation: none; } }
`;

function createShadowMount(
  hostTag: string,
  attribute: string,
  emotionKey: string,
): ShadowMount {
  const host = document.createElement(hostTag);
  host.setAttribute(attribute, 'true');
  host.style.cssText = HOST_STYLE;

  const shadowRoot = host.attachShadow({ mode: 'open' });

  const baseStyle = document.createElement('style');
  baseStyle.textContent = SHADOW_BASE_CSS;
  shadowRoot.appendChild(baseStyle);

  const mountNode = document.createElement('div');
  mountNode.id = 'vocabuild-mount';
  mountNode.style.cssText =
    'position: fixed; inset: 0; pointer-events: none; overflow: visible;';
  shadowRoot.appendChild(mountNode);

  // Point Emotion at the shadow root so MUI styles never leak into the host
  // page (and the host page's CSS never reaches the UI).
  const emotionCache = createCache({
    key: emotionKey,
    container: shadowRoot,
    prepend: true,
  });

  const root = createRoot(mountNode);
  (document.body ?? document.documentElement).appendChild(host);

  return { host, root, emotionCache };
}

function unmountShadowMount(mount: ShadowMount | null): void {
  if (!mount) return;
  try {
    mount.root.unmount();
  } catch (error) {
    console.warn('[Vocabuild] Could not unmount overlay cleanly.', error);
  }
  mount.host.remove();
}

function closeActiveDrawer(): void {
  const drawer = activeDrawer;
  if (!drawer) return;
  activeDrawer = null;
  unmountShadowMount(drawer);
}

const HISTORY_DRAWER_SIGNATURE = '\u0000history';

function showDrawer(info: SelectionInfo | null): void {
  const signature = info
    ? `${info.word}\u0000${info.sentence}`
    : HISTORY_DRAWER_SIGNATURE;
  const now = Date.now();

  // A double-click fires mouseup and then dblclick for the same selection.
  // Keep the first lookup instead of re-triggering it.
  if (
    info &&
    activeDrawer &&
    activeDrawer.signature === signature &&
    now - lastShownAt < DEDUPE_WINDOW_MS
  ) {
    return;
  }

  const request: SelectionRequest | null = info
    ? {
        id: ++selectionSeq,
        word: info.word,
        sentence: info.sentence,
        context: info.context,
      }
    : null;

  if (!activeDrawer) {
    const mount = createShadowMount(
      HOST_TAG,
      'data-vocabuild-root',
      'vocabuild',
    );
    activeDrawer = { ...mount, signature };
  } else {
    activeDrawer.signature = signature;
  }

  lastShownAt = now;

  activeDrawer.root.render(
    <CacheProvider value={activeDrawer.emotionCache}>
      <AppThemeProvider>
        <ContentDrawer selection={request} onClose={closeActiveDrawer} />
      </AppThemeProvider>
    </CacheProvider>,
  );
}

function isEventInsideOverlay(event: Event): boolean {
  const path = event.composedPath();
  if (activeDrawer && path.includes(activeDrawer.host)) return true;
  return false;
}

export function lookupSelection(): void {
  const info = captureSelection();
  const selection = window.getSelection();
  if (!info || !selection || selection.rangeCount === 0) return;

  void ensureEnabledState().then(() => {
    if (!lookupEnabled) return;
    showDrawer(info);
  });
}

/** Open the drawer with lookup history and no active selection. */
export function openWordDrawer(): Promise<boolean> {
  return ensureEnabledState().then(() => {
    if (!lookupEnabled) return false;
    showDrawer(null);
    return true;
  });
}

function handleMouseUp(event: MouseEvent): void {
  if (event.button !== 0 || isEventInsideOverlay(event) || isEditableTarget(event))
    return;
  // Wait a tick: a click on selected text collapses it only after mouseup.
  window.setTimeout(lookupSelection, 0);
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (activeDrawer) {
    closeActiveDrawer();
  }
}

function bindPageListeners(): void {
  if (listenersBound) return;
  listenersBound = true;

  document.addEventListener('mouseup', handleMouseUp, true);
  document.addEventListener('keydown', handleKeyDown, true);

  window.addEventListener('pagehide', closeActiveDrawer);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes['vocabuild:settings']) {
      void invalidateEnabledState();
      return;
    }
    if (areaName !== 'sync' || !changes.enabled) return;
    const nextEnabled =
      typeof changes.enabled.newValue === 'boolean'
        ? changes.enabled.newValue
        : true;
    lookupEnabled = nextEnabled;
    if (!nextEnabled) {
      closeActiveDrawer();
    }
    void invalidateEnabledState();
  });
}

/** Entry point called once by the content-script bundle. */
export function mountContentScript(): void {
  const globalWindow = window as unknown as Record<string, unknown>;
  if (globalWindow[MOUNTED_FLAG]) return;
  globalWindow[MOUNTED_FLAG] = true;

  // Remove stale hosts left behind by an earlier hot reload/injection.
  document.querySelectorAll(HOST_TAG).forEach((node) => node.remove());

  void ensureEnabledState();
  bindPageListeners();
}
