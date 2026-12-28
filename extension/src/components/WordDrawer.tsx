import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Box,
  ButtonBase,
  Collapse,
  IconButton,
  Paper,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { BookmarkCheck, BookmarkPlus, ChevronDown, Info, X } from 'lucide-react';

import { getLexicalGloss } from '../lib/lookup';
import { loadUnifiedSettings } from '../lib/settings-repository';
import type { LookupErrorPayload, LookupResult, TargetLang } from '../lib/types';
import { ErrorState } from './ErrorState';
import { LoadingState } from './LoadingState';
import { SpeakButton } from './SpeakButton';
import {
  CONTENT_DISCLAIMER,
  LanguagePair,
  WordCard,
  WordCardFrame,
} from './WordCard';

const DRAWER_WIDTH_STORAGE_KEY = 'vocabuild:word-drawer-width';
const DEFAULT_DRAWER_WIDTH = 400;
const MIN_DRAWER_WIDTH = 300;
const KEYBOARD_RESIZE_STEP = 16;

function getDrawerMaxWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_DRAWER_WIDTH;
  return Math.max(1, window.innerWidth);
}

function clampDrawerWidth(width: number): number {
  const max = getDrawerMaxWidth();
  const min = Math.min(MIN_DRAWER_WIDTH, max);
  if (!Number.isFinite(width)) return Math.min(DEFAULT_DRAWER_WIDTH, max);
  return Math.min(max, Math.max(min, width));
}

function readStoredDrawerWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_DRAWER_WIDTH;
  try {
    const stored = window.localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY);
    if (stored !== null) {
      const parsed = Number(stored);
      if (Number.isFinite(parsed)) return clampDrawerWidth(parsed);
    }
  } catch {
    // Ignore storage access failures (e.g. privacy modes).
  }
  return clampDrawerWidth(DEFAULT_DRAWER_WIDTH);
}

export interface DrawerWordItem {
  key: string;
  word: string;
  targetLang: TargetLang;
  lookedUpAt: number;
  cached?: boolean;
  sentence?: string;
  context?: string;
  result?: LookupResult;
  identityKey?: string;
  /** Canonical history identity used for delete/history removal. */
  historyIdentityKey?: string;
}

export type ActiveLookupState =
  | { phase: 'idle' }
  | { phase: 'loading'; word: string; sentence: string }
  | {
      phase: 'error';
      word: string;
      sentence: string;
      error: LookupErrorPayload;
      retrying: boolean;
    }
  | { phase: 'success'; key: string };

export interface WordDrawerProps {
  items: DrawerWordItem[];
  expandedKeys: ReadonlySet<string>;
  activeLookup: ActiveLookupState;
  savedByIdentityKey: Readonly<Record<string, boolean>>;
  loadingItemKeys?: Readonly<Record<string, boolean>>;
  errorByItemKey?: Readonly<Record<string, LookupErrorPayload>>;
  moreExamplesKey?: string | null;
  onToggleExpand: (item: DrawerWordItem) => void;
  onClose: () => void;
  onRetryActive: () => void;
  onRetryItem?: (item: DrawerWordItem) => void;
  onToggleSave: (item: DrawerWordItem) => void;
  onDelete: (item: DrawerWordItem) => void;
  onMoreExamples?: (item: DrawerWordItem) => void;
}

function getItemSummary(result?: LookupResult): string {
  if (!result) return '';
  const dictionaryGloss = result.meanings
    .find((meaning) => meaning.source.trim().toLowerCase() === 'wiktionary')
    ?.definition.trim();
  const gloss = dictionaryGloss || getLexicalGloss(result);
  const pos = result.lexical?.partOfSpeech || result.entry?.part_of_speech;
  return [pos?.toLowerCase(), gloss].filter(Boolean).join(' · ');
}

/**
 * Right-side browser drawer that displays the selected word's full WordCard
 * and a persistent, expandable list of all looked-up words.
 */
export function WordDrawer({
  items,
  expandedKeys,
  activeLookup,
  savedByIdentityKey,
  loadingItemKeys = {},
  errorByItemKey = {},
  moreExamplesKey = null,
  onToggleExpand,
  onClose,
  onRetryActive,
  onRetryItem,
  onToggleSave,
  onDelete,
  onMoreExamples,
}: WordDrawerProps) {
  const titleId = useId();
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const maxCardHeight =
    typeof window !== 'undefined' ? Math.max(360, window.innerHeight - 140) : 640;
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const itemElementRefs = useRef(new Map<string, HTMLDivElement>());
  const previousExpandedKeysRef = useRef(expandedKeys);
  const pendingScrollKeyRef = useRef<string | null>(null);
  const [pronunciationRate, setPronunciationRate] = useState(1);
  const [autoPlayPronunciation, setAutoPlayPronunciation] = useState(false);
  const [pronunciationReady, setPronunciationReady] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState(readStoredDrawerWidth);
  const [isResizing, setIsResizing] = useState(false);
  const resizeDragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);
  const drawerMaxWidth = typeof window !== 'undefined' ? getDrawerMaxWidth() : DEFAULT_DRAWER_WIDTH;
  const effectiveDrawerWidth = Math.min(drawerWidth, drawerMaxWidth);

  useEffect(() => {
    try {
      window.localStorage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(Math.round(drawerWidth)));
    } catch {
      // Ignore storage access failures (e.g. privacy modes).
    }
  }, [drawerWidth]);

  useEffect(() => {
    if (!isResizing) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
  }, [isResizing]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const startWidth = Math.min(drawerWidth, getDrawerMaxWidth());
      resizeDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setIsResizing(true);
    },
    [drawerWidth],
  );

  const handleResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = resizeDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      setDrawerWidth(
        clampDrawerWidth(drag.startWidth + (drag.startX - event.clientX)),
      );
    },
    [],
  );

  const finishResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    resizeDragRef.current = null;
    setIsResizing(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  }, []);

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      let delta = 0;
      if (event.key === 'ArrowLeft') delta = KEYBOARD_RESIZE_STEP;
      else if (event.key === 'ArrowRight') delta = -KEYBOARD_RESIZE_STEP;
      else return;
      event.preventDefault();
      event.stopPropagation();
      setDrawerWidth((previous) =>
        clampDrawerWidth(Math.min(previous, getDrawerMaxWidth()) + delta),
      );
    },
    [],
  );

  useEffect(() => {
    let active = true;
    void loadUnifiedSettings()
      .then((settings) => {
        if (!active) return;
        setPronunciationRate(settings.pronunciationRate);
        setAutoPlayPronunciation(settings.pronunciationAutoPlay);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setPronunciationReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const scrollItemToTop = useCallback(
    (key: string) => {
      const container = scrollContainerRef.current;
      const itemElement = itemElementRefs.current.get(key);
      if (!container || !itemElement) return;

      const containerRect = container.getBoundingClientRect();
      const itemRect = itemElement.getBoundingClientRect();
      const paddingTop =
        Number.parseFloat(window.getComputedStyle(container).paddingTop) || 0;
      const targetTop = Math.max(
        0,
        container.scrollTop + (itemRect.top - containerRect.top) - paddingTop,
      );
      if (Math.abs(container.scrollTop - targetTop) < 1) return;

      if (typeof container.scrollTo === 'function') {
        container.scrollTo({
          top: targetTop,
          behavior: reduceMotion ? 'auto' : 'smooth',
        });
      } else {
        container.scrollTop = targetTop;
      }
    },
    [reduceMotion],
  );

  // When an item expands, slide it to the top of the list so the full
  // WordCard is visible, similar to a carousel moving the selected slide up.
  useEffect(() => {
    const previousExpandedKeys = previousExpandedKeysRef.current;
    previousExpandedKeysRef.current = expandedKeys;

    let newlyExpandedKey: string | null = null;
    for (const key of expandedKeys) {
      if (!previousExpandedKeys.has(key)) {
        newlyExpandedKey = key;
        break;
      }
    }
    if (!newlyExpandedKey) {
      if (
        pendingScrollKeyRef.current &&
        !expandedKeys.has(pendingScrollKeyRef.current)
      ) {
        pendingScrollKeyRef.current = null;
      }
      return;
    }

    pendingScrollKeyRef.current = newlyExpandedKey;
    // The list may not yet have enough scrollable height below the clicked
    // item while its Collapse is still at height 0, so the browser may clamp
    // this scroll. Retry once the Collapse finishes expanding (onEntered).
    scrollItemToTop(newlyExpandedKey);
  }, [expandedKeys, scrollItemToTop]);

  const activeItem =
    activeLookup.phase === 'success'
      ? items.find((item) => item.key === activeLookup.key)
      : undefined;
  const headerSourceLang =
    activeItem?.result?.language ??
    items.find((item) => item.result?.language)?.result?.language ??
    'nl';
  const headerTargetLang = activeItem?.targetLang ?? items[0]?.targetLang ?? 'en';

  return (
    <Paper
      elevation={0}
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
      sx={{
        pointerEvents: 'auto',
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        width: `${drawerWidth}px`,
        maxWidth: '100vw',
        height: '100dvh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        borderRadius: 0,
        borderLeft: '1px solid',
        borderColor: 'divider',
        bgcolor: 'background.paper',
        color: 'text.primary',
        boxShadow: '-12px 0 40px rgba(0, 0, 0, 0.24)',
        '& .MuiButtonBase-root.Mui-focusVisible': {
          outline: '2px solid',
          outlineColor: 'primary.main',
          outlineOffset: -2,
        },
        '@media (prefers-reduced-motion: reduce)': {
          '& *, & *::before, & *::after': {
            transition: 'none !important',
            animation: 'none !important',
          },
        },
      }}
    >
      <Box
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize word drawer"
        aria-valuemin={Math.min(MIN_DRAWER_WIDTH, drawerMaxWidth)}
        aria-valuemax={Math.round(drawerMaxWidth)}
        aria-valuenow={Math.round(effectiveDrawerWidth)}
        tabIndex={0}
        data-resizing={isResizing ? 'true' : undefined}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onKeyDown={handleResizeKeyDown}
        sx={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: 8,
          zIndex: 2,
          cursor: 'col-resize',
          touchAction: 'none',
          userSelect: 'none',
          outline: 'none',
          '&::after': {
            content: '""',
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: 2,
            bgcolor: 'transparent',
            transition: 'background-color 120ms ease',
          },
          '&:hover::after, &:focus-visible::after, &[data-resizing="true"]::after':
            {
              bgcolor: 'primary.main',
            },
          '&:focus-visible': {
            outline: '2px solid',
            outlineColor: 'primary.main',
            outlineOffset: -2,
          },
        }}
      />
      <Box
        sx={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          px: 2,
          py: 1.25,
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}>
          <Typography
            id={titleId}
            variant="subtitle1"
            component="h1"
            sx={{ fontWeight: 700, lineHeight: 1.3 }}
          >
            Vocabuild
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {items.length} {items.length === 1 ? 'word' : 'words'}
          </Typography>
        </Box>

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
            flexShrink: 0,
          }}
        >
          <LanguagePair from={headerSourceLang} to={headerTargetLang} />

          <Tooltip
            title={CONTENT_DISCLAIMER}
            arrow
            PopperProps={{ disablePortal: true }}
          >
            <IconButton
              type="button"
              size="small"
              aria-label="Content disclaimer"
              sx={{
                flexShrink: 0,
                width: 32,
                height: 32,
                borderRadius: '1px',
                color: 'text.secondary',
                '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
              }}
            >
              <Info size={16} strokeWidth={2} aria-hidden="true" />
            </IconButton>
          </Tooltip>

          <IconButton
            type="button"
            size="small"
            aria-label="Close word drawer"
            title="Close (Esc)"
            onClick={onClose}
            sx={{
              flexShrink: 0,
              width: 36,
              height: 36,
              borderRadius: '1px',
              color: 'text.primary',
              '&:hover': { bgcolor: 'action.hover' },
            }}
          >
            <X size={18} strokeWidth={2.2} aria-hidden="true" />
          </IconButton>
        </Box>
      </Box>

      <Box
        ref={scrollContainerRef}
        data-scroll
        tabIndex={0}
        role="region"
        aria-label="Saved words list"
        sx={{
          flex: '1 1 auto',
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          p: 1.5,
          display: 'flex',
          flexDirection: 'column',
          gap: 1.5,
          scrollbarWidth: 'thin',
          scrollbarColor: 'rgba(160, 160, 160, 0.35) transparent',
          '&::-webkit-scrollbar': { width: 8 },
          '&::-webkit-scrollbar-thumb': {
            bgcolor: 'rgba(160, 160, 160, 0.35)',
            borderRadius: 1,
          },
        }}
      >
        {activeLookup.phase === 'loading' ? (
          <WordCardFrame
            word={activeLookup.word}
            onClose={onClose}
            maxHeight={maxCardHeight}
          >
            <LoadingState word={activeLookup.word} />
          </WordCardFrame>
        ) : activeLookup.phase === 'error' ? (
          <WordCardFrame
            word={activeLookup.word}
            onClose={onClose}
            maxHeight={maxCardHeight}
          >
            <ErrorState
              error={activeLookup.error}
              onRetry={onRetryActive}
              retrying={activeLookup.retrying}
            />
          </WordCardFrame>
        ) : activeItem?.result ? (
          <WordCard
            data={activeItem.result}
            targetLang={activeItem.targetLang}
            cached={Boolean(activeItem.cached)}
            saved={Boolean(
              activeItem.identityKey && savedByIdentityKey[activeItem.identityKey],
            )}
            onToggleSave={() => onToggleSave(activeItem)}
            onMoreExamples={
              activeItem.result.examples.length < 5 && onMoreExamples
                ? () => onMoreExamples(activeItem)
                : undefined
            }
            moreExamplesLoading={moreExamplesKey === activeItem.key}
            onClose={onClose}
            maxHeight={maxCardHeight}
          />
        ) : null}

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>


          {items.length === 0 && activeLookup.phase === 'idle' ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
              Select any word on the page to look it up and add it to this drawer.
            </Typography>
          ) : null}

          {items.map((item) => {
            const isExpanded = expandedKeys.has(item.key);
            const isSaved = Boolean(
              item.identityKey && savedByIdentityKey[item.identityKey],
            );
            const summary = getItemSummary(item.result);
            const itemError = errorByItemKey[item.key];
            const isItemLoading = Boolean(loadingItemKeys[item.key]);

            return (
              <Box
                key={item.key}
                ref={(node: HTMLDivElement | null) => {
                  if (node) {
                    itemElementRefs.current.set(item.key, node);
                  } else {
                    itemElementRefs.current.delete(item.key);
                  }
                }}
                sx={{
                  borderRadius: '1px',
                  border: '1px solid',
                  borderColor: isExpanded ? 'primary.main' : 'divider',
                  bgcolor: 'background.paper',
                  overflow: 'hidden',
                }}
              >
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.5,
                    pr: 1,
                    '&:hover': { bgcolor: 'action.hover' },
                  }}
                >
                  <ButtonBase
                    type="button"
                    onClick={() => onToggleExpand(item)}
                    aria-expanded={isExpanded}
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 1,
                      pl: 1.5,
                      pr: 0.5,
                      py: 1.25,
                      textAlign: 'left',
                    }}
                  >
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography
                        variant="subtitle2"
                        component="span"
                        sx={{
                          display: 'block',
                          fontWeight: 700,
                          fontSize: '0.95rem',
                          lineHeight: 1.3,
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {item.word}
                      </Typography>
                      {summary ? (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: 'block',
                            mt: 0.25,
                            lineHeight: 1.35,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {summary}
                        </Typography>
                      ) : null}
                    </Box>

                    <ChevronDown
                      size={18}
                      aria-hidden="true"
                      style={{
                        flexShrink: 0,
                        transition: reduceMotion ? 'none' : 'transform 180ms ease',
                        transform: isExpanded ? 'rotate(180deg)' : 'none',
                      }}
                    />
                  </ButtonBase>

                  {item.result ? (
                    <SpeakButton
                      text={item.word}
                      label="Listen to this word"
                      lang={item.result.language}
                      rate={pronunciationRate}
                      autoPlay={
                        autoPlayPronunciation && pronunciationReady && isExpanded
                      }
                    />
                  ) : null}

                  <IconButton
                    type="button"
                    size="small"
                    aria-pressed={isSaved}
                    aria-label={isSaved ? 'Remove saved word' : 'Save word'}
                    title={
                      isSaved
                        ? 'Remove this word from saved vocabulary'
                        : 'Save to your vocabulary'
                    }
                    onClick={() => onToggleSave(item)}
                    sx={{
                      flexShrink: 0,
                      width: 32,
                      height: 32,
                      borderRadius: '1px',
                      color: isSaved ? 'primary.main' : 'text.secondary',
                      '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
                    }}
                  >
                    {isSaved ? (
                      <BookmarkCheck size={16} strokeWidth={2.2} aria-hidden="true" />
                    ) : (
                      <BookmarkPlus size={16} strokeWidth={2} aria-hidden="true" />
                    )}
                  </IconButton>

                  <IconButton
                    type="button"
                    size="small"
                    aria-label="Delete word"
                    title="Delete this word"
                    onClick={() => onDelete(item)}
                    sx={{
                      flexShrink: 0,
                      width: 32,
                      height: 32,
                      borderRadius: '1px',
                      color: 'text.secondary',
                      '&:hover': { color: 'error.main', bgcolor: 'action.hover' },
                    }}
                  >
                    <X size={16} strokeWidth={2} aria-hidden="true" />
                  </IconButton>
                </Box>

                <Collapse
                  in={isExpanded}
                  timeout={reduceMotion ? 0 : 180}
                  unmountOnExit
                  onEntered={() => {
                    if (pendingScrollKeyRef.current !== item.key) return;
                    pendingScrollKeyRef.current = null;
                    requestAnimationFrame(() => {
                      if (pendingScrollKeyRef.current === null) {
                        scrollItemToTop(item.key);
                      }
                    });
                  }}
                >
                  <Box
                    sx={{
                      px: 1.5,
                      pb: 1.5,
                      pt: 0.5,
                      borderTop: '1px solid',
                      borderColor: 'divider',
                    }}
                  >
                    {item.result ? (
                      <WordCard
                        data={item.result}
                        targetLang={item.targetLang}
                        cached={Boolean(item.cached)}
                        onClose={onClose}
                        maxHeight={maxCardHeight}
                        saved={isSaved}
                        onToggleSave={() => onToggleSave(item)}
                        onMoreExamples={
                          item.result.examples.length < 5 && onMoreExamples
                            ? () => onMoreExamples(item)
                            : undefined
                        }
                        moreExamplesLoading={moreExamplesKey === item.key}
                        embedded
                        showHeadwordSpeak={false}
                      />
                    ) : isItemLoading ? (
                      <LoadingState word={item.word} />
                    ) : itemError ? (
                      <ErrorState
                        error={itemError}
                        onRetry={() => onRetryItem?.(item)}
                      />
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        Loading word details…
                      </Typography>
                    )}
                  </Box>
                </Collapse>
              </Box>
            );
          })}
        </Box>
      </Box>
    </Paper>
  );
}
