import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import createCache from '@emotion/cache';
import { CacheProvider } from '@emotion/react';
import { Box } from '@mui/material';
import { createRoot, type Root } from 'react-dom/client';

import { AppThemeProvider } from '../components/AppThemeProvider';
import { ErrorState } from '../components/ErrorState';
import { LoadingState } from '../components/LoadingState';
import { WordCard, WordCardFrame } from '../components/WordCard';
import { extensionStorage } from '../lib/extension-storage';
import { buildLookupIdentityKey, lookupResultToWord } from '../lib/word-identity';
import { loadSettings } from '../lib/settings';
import { isHostExcluded, loadUnifiedSettings } from '../lib/settings-repository';
import { VOCAB_REVISION_KEY } from '../lib/revision';
import type {
  AnchorRect,
  LookupErrorPayload,
  LookupMessage,
  LookupResponse,
  LookupResult,
  SelectionInfo,
  TargetLang,
  VocabStatusMessage,
  VocabStatusResponse,
  VocabToggleMessage,
  VocabToggleResponse,
} from '../lib/types';
import { HistoryOverlay } from './HistoryOverlay';
import {
  computeCardLayout,
  sameAnchor,
  sameLayout,
  type CardLayout,
} from './layout';
import { captureSelection, getAnchorFromRange, isEditableTarget } from './selection';

type LookupStatus =
  | { phase: 'loading' }
  | { phase: 'success'; data: LookupResult; cached: boolean; targetLang: TargetLang }
  | { phase: 'error'; error: LookupErrorPayload; targetLang: TargetLang };

interface ContentScriptProps {
  word: string;
  sentence: string;
  context: string;
  initialAnchor: AnchorRect;
  sourceRange: Range;
  onClose: () => void;
}

/**
 * The in-page React tree. It runs inside the card's Shadow DOM and owns the
 * loading → success/error state machine, viewport placement and retry flow.
 */
function ContentScript({
  word,
  sentence,
  context,
  initialAnchor,
  sourceRange,
  onClose,
}: ContentScriptProps) {
  const [status, setStatus] = useState<LookupStatus>({ phase: 'loading' });
  const [retrying, setRetrying] = useState(false);
  const [moreExamplesLoading, setMoreExamplesLoading] = useState(false);
  const [isWordSaved, setIsWordSaved] = useState(false);
  const [layout, setLayout] = useState<CardLayout>(() =>
    computeCardLayout(initialAnchor, 0, window.innerWidth, window.innerHeight),
  );

  const cardRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<AnchorRect>(initialAnchor);
  const mountedRef = useRef(true);
  const requestSeq = useRef(0);
  const targetLangRef = useRef<TargetLang>('en');

  const measure = useCallback(() => {
    const card = cardRef.current;
    if (!card) return;
    // Use the unclipped height, so a card that grows can still flip above.
    const body = card.querySelector('[data-scroll]');
    const hiddenHeight = body ? body.scrollHeight - body.clientHeight : 0;
    const next = computeCardLayout(
      anchorRef.current,
      card.offsetHeight + hiddenHeight,
      window.innerWidth,
      window.innerHeight,
    );
    setLayout((previous) => (sameLayout(previous, next) ? previous : next));
  }, []);

  // Keep the card glued to the selected word while the page scrolls/resizes.
  // If the anchor leaves the viewport, computeCardLayout hides the card.
  useEffect(() => {
    let frame = 0;

    const updateAnchor = () => {
      frame = 0;
      const next = getAnchorFromRange(sourceRange);
      if (!next || sameAnchor(anchorRef.current, next)) return;
      anchorRef.current = next;
      measure();
    };

    const handleViewportChange = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(updateAnchor);
    };

    window.addEventListener('scroll', handleViewportChange, { capture: true, passive: true });
    window.addEventListener('resize', handleViewportChange, { passive: true });

    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [sourceRange, measure]);

  // Re-measure after every render and whenever the card changes size.
  useLayoutEffect(() => {
    measure();
    const card = cardRef.current;
    if (!card) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [measure, status.phase]);

  const performLookup = useCallback(
    async (targetLang: TargetLang): Promise<void> => {
      const requestId = ++requestSeq.current;
      setMoreExamplesLoading(false);
      const message: LookupMessage = {
        type: 'LOOKUP',
        word,
        sentence,
        context,
        targetLang,
      };

      let response: LookupResponse | undefined;
      try {
        response = (await chrome.runtime.sendMessage(message)) as
          | LookupResponse
          | undefined;
      } catch (error) {
        if (!mountedRef.current || requestId !== requestSeq.current) return;
        const detail = error instanceof Error ? error.message : String(error);
        const messageText = /Extension context invalidated/i.test(detail)
          ? 'The extension was reloaded. Refresh this page and try again.'
          : 'Could not reach the extension background worker. Try reloading the page.';
        setStatus({
          phase: 'error',
          targetLang,
          error: {
            code: /Extension context invalidated/i.test(detail) ? 'extension_reloaded' : 'unknown',
            message: messageText,
          },
        });
        setRetrying(false);
        return;
      }

      if (!mountedRef.current || requestId !== requestSeq.current) return;

      if (!response) {
        setStatus({
          phase: 'error',
          targetLang,
          error: {
            code: 'unknown',
            message: 'The extension background worker returned no response.',
          },
        });
        setRetrying(false);
        return;
      }

      if (response.ok) {
        const { ok: _ok, cached, ...data } = response;
        setStatus({
          phase: 'success',
          targetLang,
          cached,
          data,
        });
      } else {
        setStatus({
          phase: 'error',
          targetLang,
          error: response.error ?? {
            code: 'unknown',
            message: 'The lookup failed without an error message.',
          },
        });
      }
      setRetrying(false);
    },
    [word, sentence, context],
  );

  const handleMoreExamples = useCallback(async () => {
    if (moreExamplesLoading || status.phase !== 'success') return;
    const targetLang = status.targetLang;
    setMoreExamplesLoading(true);
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'MORE_EXAMPLES',
        word,
        sentence,
        context,
        targetLang,
      })) as LookupResponse | undefined;
      if (!mountedRef.current) return;
      if (!response) {
        throw new Error('The extension returned no additional-examples response.');
      }
      if (response.ok) {
        const { ok: _ok, cached, ...data } = response;
        setStatus({ phase: 'success', data, cached, targetLang });
      } else {
        setStatus({ phase: 'error', error: response.error, targetLang });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setStatus({
        phase: 'error',
        targetLang,
        error: {
          code: 'unknown',
          message: error instanceof Error ? error.message : 'Could not generate more examples.',
        },
      });
    } finally {
      if (mountedRef.current) setMoreExamplesLoading(false);
    }
  }, [context, sentence, moreExamplesLoading, status, word]);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;

    void (async () => {
      const settings = await loadSettings();
      if (cancelled) return;
      targetLangRef.current = settings.targetLang;
      await performLookup(settings.targetLang);
    })();

    return () => {
      cancelled = true;
      mountedRef.current = false;
      requestSeq.current += 1;
    };
  }, [performLookup]);

  const handleRetry = () => {
    if (status.phase === 'error' && status.error.code === 'extension_reloaded') {
      window.location.reload();
      return;
    }
    if (retrying) return;
    setRetrying(true);
    void (async () => {
      try {
        const settings = await loadSettings();
        if (!mountedRef.current) return;
        targetLangRef.current = settings.targetLang;
        await performLookup(settings.targetLang);
      } catch (error) {
        if (!mountedRef.current) return;
        console.warn('[Vocabuild] Could not reload lookup settings.', error);
        setStatus({
          phase: 'error',
          targetLang: targetLangRef.current,
          error: {
            code: 'unknown',
            message: 'Could not reload settings. Try again.',
          },
        });
        setRetrying(false);
      }
    })();
  };

  let card: JSX.Element;
  useEffect(() => {
    if (status.phase !== 'success') return;
    const identityKey = buildLookupIdentityKey(status.data, status.targetLang);
    let cancelled = false;

    const refresh = async () => {
      const message: VocabStatusMessage = { type: 'VOCAB_STATUS', identityKey };
      try {
        const response = (await chrome.runtime.sendMessage(message)) as
          | VocabStatusResponse
          | undefined;
        if (cancelled || !mountedRef.current) return;
        if (response?.ok) {
          setIsWordSaved(response.saved);
        }
      } catch (error) {
        console.warn('[Vocabuild] Could not read saved vocabulary status.', error);
      }
    };

    void refresh();
    const unsubscribe = extensionStorage.subscribe((changedKey) => {
      if (changedKey === VOCAB_REVISION_KEY) void refresh();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [status]);

  const handleToggleSave = useCallback(async () => {
    if (status.phase !== 'success') return;
    const identityKey = buildLookupIdentityKey(status.data, status.targetLang);
    const source = window.location.hostname || 'Web lookup';
    const message: VocabToggleMessage = {
      type: 'VOCAB_TOGGLE',
      identityKey,
      word: lookupResultToWord(status.data, status.targetLang, source),
    };

    try {
      const response = (await chrome.runtime.sendMessage(message)) as
        | VocabToggleResponse
        | undefined;
      if (!response?.ok) {
        if (response) {
          console.warn(`[Vocabuild] Could not update saved vocabulary: ${response.error}`);
        }
        return;
      }
      if (mountedRef.current) {
        setIsWordSaved(response.saved);
      }
    } catch (error) {
      console.warn('[Vocabuild] Could not update saved vocabulary.', error);
    }
  }, [status]);

  if (status.phase === 'success') {
    card = (
      <WordCard
        data={status.data}
        targetLang={status.targetLang}
        cached={status.cached}
        saved={isWordSaved}
        onToggleSave={() => void handleToggleSave()}
        onMoreExamples={status.data.examples.length < 5 ? () => void handleMoreExamples() : undefined}
        moreExamplesLoading={moreExamplesLoading}
        onClose={onClose}
        cardRef={cardRef}
        maxHeight={layout.maxHeight}
      />
    );
  } else {
    card = (
      <WordCardFrame
        word={word}
        onClose={onClose}
        cardRef={cardRef}
        maxHeight={layout.maxHeight}
      >
        {status.phase === 'loading' ? (
          <LoadingState word={word} />
        ) : (
          <ErrorState error={status.error} onRetry={handleRetry} retrying={retrying} />
        )}
      </WordCardFrame>
    );
  }

  return (
    <Box
      sx={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        visibility: layout.hidden ? 'hidden' : 'visible',
      }}
    >
      <Box
        sx={{
          position: 'fixed',
          left: `${layout.left}px`,
          top: `${layout.top}px`,
          width: `${layout.width}px`,
          pointerEvents: 'none',
        }}
      >
        {card}
      </Box>
    </Box>
  );
}

/* -------------------------------------------------------------------------- */
/*                        Shadow DOM mount + page events                       */
/* -------------------------------------------------------------------------- */

const HOST_TAG = 'vocabuild-root';
const HISTORY_HOST_TAG = 'vocabuild-history-root';
const MOUNTED_FLAG = '__vocabuildContentScriptMounted__';
const DEDUPE_WINDOW_MS = 900;

interface ShadowMount {
  host: HTMLElement;
  root: Root;
}

interface ActiveCard extends ShadowMount {
  signature: string;
}

interface ActiveHistoryDrawer extends ShadowMount {
  handleEscape: (() => boolean) | null;
}

let activeCard: ActiveCard | null = null;
let activeHistory: ActiveHistoryDrawer | null = null;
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
        if (!lookupEnabled) closeActiveCard();
      })
      .catch((error: unknown) => {
        // Keep the last known state, but allow the next selection to retry.
        if (generation === enabledSettingsGeneration) {
          if (!(error instanceof Error && /Extension context invalidated/i.test(error.message))) {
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
    animation: vb-in 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  @keyframes vb-in { from { opacity: 0; translate: 0 6px; } }
  @media (prefers-reduced-motion: reduce) { #vocabuild-mount { animation: none; } }
`;

function createShadowMount(
  hostTag: string,
  attribute: string,
  emotionKey: string,
): { host: HTMLElement; root: Root; emotionCache: ReturnType<typeof createCache> } {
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

function closeActiveCard(): void {
  const card = activeCard;
  if (!card) return;
  activeCard = null;
  unmountShadowMount(card);
}

function closeHistoryDrawer(): void {
  const drawer = activeHistory;
  if (!drawer) return;
  activeHistory = null;
  unmountShadowMount(drawer);
}

function closeAllOverlays(): void {
  closeActiveCard();
  closeHistoryDrawer();
}

export function openHistoryDrawer(): void {
  closeActiveCard();
  if (activeHistory) return;

  const { host, root, emotionCache } = createShadowMount(
    HISTORY_HOST_TAG,
    'data-vocabuild-history-root',
    'vocabuild-history',
  );

  const drawerState: ActiveHistoryDrawer = { host, root, handleEscape: null };
  activeHistory = drawerState;

  root.render(
    <CacheProvider value={emotionCache}>
      <AppThemeProvider>
        <HistoryOverlay
          onClose={closeHistoryDrawer}
          registerEscapeHandler={(handler) => {
            drawerState.handleEscape = handler;
          }}
        />
      </AppThemeProvider>
    </CacheProvider>,
  );
}

function showCard(info: SelectionInfo, range: Range): void {
  const signature = `${info.word}\u0000${info.sentence}`;
  const now = Date.now();

  // A double-click fires mouseup and then dblclick for the same selection.
  // Keep the first card instead of tearing it down and remounting it.
  if (
    activeCard &&
    activeCard.signature === signature &&
    now - lastShownAt < DEDUPE_WINDOW_MS
  ) {
    return;
  }

  closeHistoryDrawer();
  closeActiveCard();

  const { host, root, emotionCache } = createShadowMount(
    HOST_TAG,
    'data-vocabuild-root',
    'vocabuild',
  );

  activeCard = { host, root, signature };
  lastShownAt = now;

  root.render(
    <CacheProvider value={emotionCache}>
      <AppThemeProvider>
        <ContentScript
          word={info.word}
          sentence={info.sentence}
          context={info.context}
          initialAnchor={info.anchor}
          sourceRange={range}
          onClose={closeActiveCard}
        />
      </AppThemeProvider>
    </CacheProvider>,
  );
}

function isEventInsideOverlay(event: Event): boolean {
  const path = event.composedPath();
  if (activeCard && path.includes(activeCard.host)) return true;
  if (activeHistory && path.includes(activeHistory.host)) return true;
  return false;
}

export function lookupSelection(): void {
  const info = captureSelection();
  const selection = window.getSelection();
  if (!info || !selection || selection.rangeCount === 0) return;
  // A live Range clone lets the card follow the word on scroll and resize.
  const range = selection.getRangeAt(0).cloneRange();

  void ensureEnabledState().then(() => {
    if (!lookupEnabled) return;
    showCard(info, range);
  });
}

function handlePointerDown(event: PointerEvent): void {
  const path = event.composedPath();
  if (activeCard && !path.includes(activeCard.host)) {
    closeActiveCard();
  }
  if (activeHistory && !path.includes(activeHistory.host)) {
    closeHistoryDrawer();
  }
}

function handleMouseUp(event: MouseEvent): void {
  if (event.button !== 0 || isEventInsideOverlay(event) || isEditableTarget(event)) return;
  // Wait a tick: a click on selected text collapses it only after mouseup.
  window.setTimeout(lookupSelection, 0);
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (activeCard) {
    closeActiveCard();
  }
  if (activeHistory) {
    if (!activeHistory.handleEscape?.()) {
      closeHistoryDrawer();
    }
  }
}

function bindPageListeners(): void {
  if (listenersBound) return;
  listenersBound = true;

  document.addEventListener('pointerdown', handlePointerDown, true);
  document.addEventListener('mouseup', handleMouseUp, true);
  document.addEventListener('keydown', handleKeyDown, true);

  window.addEventListener('pagehide', closeAllOverlays);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes['vocabuild:settings']) {
      void invalidateEnabledState();
      return;
    }
    if (areaName !== 'sync' || !changes.enabled) return;
    const nextEnabled =
      typeof changes.enabled.newValue === 'boolean' ? changes.enabled.newValue : true;
    lookupEnabled = nextEnabled;
    if (!nextEnabled) {
      closeActiveCard();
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
  document.querySelectorAll(`${HOST_TAG}, ${HISTORY_HOST_TAG}`).forEach((node) => node.remove());

  void ensureEnabledState();
  bindPageListeners();
}
