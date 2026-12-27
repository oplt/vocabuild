import { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  Typography,
} from '@mui/material';
import { BookmarkCheck, BookmarkPlus, History, Trash2, X } from 'lucide-react';

import { WordCard, WordCardFrame } from '../components/WordCard';
import { buildLookupIdentityKey, lookupResultToWord } from '../lib/word-identity';
import {
  clearHistory as clearHistoryLocally,
  HISTORY_STORAGE_KEY,
  HISTORY_REVISION_KEY,
  historyEntryIdentity,
  loadHistoryPage as loadHistoryPageLocally,
  loadHistoryWindow as loadHistoryWindowLocally,
  parseHistoryEntries,
  removeHistoryEntry as removeHistoryEntryLocally,
} from '../lib/history';
import type {
  HistoryEntry,
  LookupResponse,
  LookupResult,
  VocabStatusMessage,
  VocabStatusResponse,
  VocabToggleMessage,
  VocabToggleResponse,
} from '../lib/types';

const DRAWER_WIDTH = 300;
const CARD_MAX_WIDTH = 360;
const VIEWPORT_GAP = 16;

interface HistoryOverlayProps {
  onClose: () => void;
  registerEscapeHandler: (handler: (() => boolean) | null) => void;
}

interface HistoryResponse {
  ok?: boolean;
  entries?: HistoryEntry[];
  error?: string;
}

function canUseHistoryWorker(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function';
}

async function historyRequest(message: Record<string, unknown>): Promise<HistoryResponse> {
  const response = await chrome.runtime.sendMessage(message) as HistoryResponse | undefined;
  if (!response?.ok) throw new Error(response?.error ?? 'The history request failed.');
  return response;
}

async function fetchHistoryWindow(count: number): Promise<HistoryEntry[]> {
  if (!canUseHistoryWorker()) return loadHistoryWindowLocally(count);
  const response = await historyRequest({ type: 'HISTORY_LIST', mode: 'window', count });
  if (!Array.isArray(response.entries)) throw new Error('The history response was invalid.');
  return response.entries;
}

async function fetchHistoryPage(limit: number, offset: number): Promise<HistoryEntry[]> {
  if (!canUseHistoryWorker()) return loadHistoryPageLocally(limit, offset);
  const response = await historyRequest({ type: 'HISTORY_LIST', mode: 'page', limit, offset });
  if (!Array.isArray(response.entries)) throw new Error('The history response was invalid.');
  return response.entries;
}

async function clearHistoryThroughWorker(): Promise<void> {
  if (!canUseHistoryWorker()) return clearHistoryLocally();
  await historyRequest({ type: 'HISTORY_CLEAR' });
}

async function removeHistoryEntryThroughWorker(identityKey: string): Promise<void> {
  if (!canUseHistoryWorker()) return removeHistoryEntryLocally(identityKey);
  await historyRequest({ type: 'HISTORY_REMOVE', identityKey });
}

/**
 * Right-side drawer listing previously looked-up words (newest first).
 * Clicking any word replays its saved lookup card beside the drawer.
 */
export function HistoryOverlay({
  onClose,
  registerEscapeHandler,
}: HistoryOverlayProps) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [visibleCount, setVisibleCount] = useState(50);
  const [hasMore, setHasMore] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [replayResult, setReplayResult] = useState<LookupResult | null>(null);
  const [moreExamplesLoading, setMoreExamplesLoading] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [savedByKey, setSavedByKey] = useState<Record<string, boolean | null>>({});
  const [savingKeys, setSavingKeys] = useState<Set<string>>(() => new Set());
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const next = await fetchHistoryWindow(visibleCount);
      if (!active) return;
      setEntries(next);
      setHasMore(next.length === visibleCount);
      setLoading(false);
      setSelectedKey((previous) => previous && next.some((entry) => historyEntryIdentity(entry) === previous) ? previous : null);
    };
    void refresh().catch((error: unknown) => {
      if (!active) return;
      console.warn('[Vocabuild] Could not load lookup history.', error);
      setEntries([]);
      setLoading(false);
    });
    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>, areaName: string,
    ) => {
      if (areaName !== 'local' || !(HISTORY_REVISION_KEY in changes || HISTORY_STORAGE_KEY in changes)) return;
      if (HISTORY_STORAGE_KEY in changes && !(HISTORY_REVISION_KEY in changes)) {
        const next = parseHistoryEntries(changes[HISTORY_STORAGE_KEY]?.newValue);
        setEntries(next.slice(0, visibleCount));
        setHasMore(next.length > visibleCount);
        setLoading(false);
      } else void refresh();
    };
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    chrome.storage.onChanged.addListener(onStorageChanged);
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(onStorageChanged);
      window.removeEventListener('resize', onResize);
    };
  }, [visibleCount]);

  const handleLoadMore = async () => {
    const next = await fetchHistoryPage(50, entries.length);
    setEntries((current) => [...current, ...next]);
    setVisibleCount((count) => count + next.length);
    setHasMore(next.length === 50);
  };

  const selectedEntry = useMemo(
    () =>
      selectedKey
        ? entries.find((entry) => historyEntryIdentity(entry) === selectedKey) ?? null
        : null,
    [entries, selectedKey],
  );

  useEffect(() => {
    registerEscapeHandler(() => {
      if (selectedKey !== null) {
        setSelectedKey(null);
        return true;
      }
      return false;
    });
    return () => registerEscapeHandler(null);
  }, [registerEscapeHandler, selectedKey]);

  const handleClear = async () => {
    try {
      await clearHistoryThroughWorker();
      setEntries([]);
      setSelectedKey(null);
    } catch (error) {
      console.warn('[Vocabuild] Could not clear lookup history.', error);
    }
  };

  const handleRemove = async (entry: HistoryEntry) => {
    const key = historyEntryIdentity(entry);
    try {
      await removeHistoryEntryThroughWorker(key);
      setEntries((previous) => previous.filter((item) => historyEntryIdentity(item) !== key));
      setSelectedKey((previous) => (previous === key ? null : previous));
    } catch (error) {
      console.warn('[Vocabuild] Could not remove lookup history entry.', error);
    }
  };

  const handleSave = async (entry: HistoryEntry) => {
    if (!entry.result) return;
    const key = historyEntryIdentity(entry);
    if (savedByKey[key] || savingKeys.has(key)) return;

    setSavingKeys((previous) => new Set(previous).add(key));
    const identityKey = buildLookupIdentityKey(entry.result, entry.targetLang);
    const statusMessage: VocabStatusMessage = {
      type: 'VOCAB_STATUS',
      identityKey,
    };
    const message: VocabToggleMessage = {
      type: 'VOCAB_TOGGLE',
      identityKey,
      word: lookupResultToWord(entry.result, entry.targetLang, 'Lookup history'),
    };

    try {
      const status = (await chrome.runtime.sendMessage(statusMessage)) as
        | VocabStatusResponse
        | undefined;
      if (!status?.ok) {
        if (status) {
          console.warn(`[Vocabuild] Could not read saved vocabulary status: ${status.error}`);
        }
        return;
      }
      if (status.saved) {
        setSavedByKey((previous) => ({ ...previous, [key]: true }));
        return;
      }

      const response = (await chrome.runtime.sendMessage(message)) as
        | VocabToggleResponse
        | undefined;
      if (!response?.ok) {
        if (response) {
          console.warn(`[Vocabuild] Could not update saved vocabulary: ${response.error}`);
        }
        return;
      }
      setSavedByKey((previous) => ({ ...previous, [key]: response.saved }));
    } catch (error) {
      console.warn('[Vocabuild] Could not update saved vocabulary.', error);
    } finally {
      setSavingKeys((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }
  };

  useEffect(() => {
    setReplayResult(null);
    setReplayError(null);
    setMoreExamplesLoading(false);
  }, [selectedKey]);

  const displayedResult = replayResult ?? selectedEntry?.result;

  const handleMoreExamples = async () => {
    if (!selectedEntry || !displayedResult || moreExamplesLoading) return;
    setMoreExamplesLoading(true);
    setReplayError(null);
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'MORE_EXAMPLES',
        word: selectedEntry.word,
        sentence: '',
        context: '',
        targetLang: selectedEntry.targetLang,
        sourceLanguage: selectedEntry.sourceLanguage ?? displayedResult.language,
        result: displayedResult,
      })) as LookupResponse | undefined;
      if (!response?.ok) {
        setReplayError(response?.error.message ?? 'Could not generate more examples.');
        return;
      }
      const { ok: _ok, cached: _cached, ...result } = response;
      setReplayResult(result);
    } catch (error) {
      setReplayError(error instanceof Error ? error.message : 'Could not generate more examples.');
    } finally {
      setMoreExamplesLoading(false);
    }
  };

  const drawerWidth = Math.min(DRAWER_WIDTH, Math.max(240, viewport.width));
  const cardRight =
    viewport.width >= drawerWidth + CARD_MAX_WIDTH + VIEWPORT_GAP * 2
      ? drawerWidth + VIEWPORT_GAP
      : VIEWPORT_GAP;
  const cardWidth = Math.min(
    CARD_MAX_WIDTH,
    Math.max(240, viewport.width - VIEWPORT_GAP * 2),
  );
  const cardMaxHeight = Math.max(220, viewport.height - VIEWPORT_GAP * 2);

  return (
    <Box sx={{ position: 'fixed', inset: 0, pointerEvents: 'none' }}>
      {selectedEntry ? (
        <Box
          sx={{
            position: 'fixed',
            top: `${VIEWPORT_GAP}px`,
            right: `${cardRight}px`,
            width: `${cardWidth}px`,
            pointerEvents: 'none',
            zIndex: 1,
          }}
        >
          {displayedResult ? (
            <>
              {replayError ? (
                <Typography role="alert" color="error" variant="body2" sx={{ mb: 1 }}>
                  {replayError}
                </Typography>
              ) : null}
              <WordCard
                data={displayedResult}
                targetLang={selectedEntry.targetLang}
                cached={false}
                onMoreExamples={displayedResult.examples.length < 5 ? () => void handleMoreExamples() : undefined}
                moreExamplesLoading={moreExamplesLoading}
                onClose={() => setSelectedKey(null)}
                maxHeight={cardMaxHeight}
              />
            </>
          ) : (
            <WordCardFrame
              word={selectedEntry.word}
              onClose={() => setSelectedKey(null)}
              maxHeight={cardMaxHeight}
            >
              <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                No saved details are available for this entry. Select the word on a page
                to look it up again.
              </Typography>
            </WordCardFrame>
          )}
        </Box>
      ) : null}

      <Box
        component="aside"
        role="dialog"
        aria-label="Lookup history"
        sx={{
          pointerEvents: 'auto',
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          width: `${drawerWidth}px`,
          display: 'flex',
          flexDirection: 'column',
          bgcolor: 'background.paper',
          color: 'text.primary',
          borderLeft: '1px solid',
          borderColor: 'divider',
          boxShadow: '-12px 0 40px rgba(15, 23, 42, 0.20)',
          animation: 'vb-drawer-in 0.18s cubic-bezier(0.2, 0.8, 0.2, 1)',
          '@keyframes vb-drawer-in': {
            from: { opacity: 0, transform: 'translateX(20px)' },
            to: { opacity: 1, transform: 'translateX(0)' },
          },
        }}
      >
        <Box
          aria-hidden="true"
          sx={{
            height: 4,
            flexShrink: 0,
            background:
              'linear-gradient(90deg, #4f46e5 0%, #8b5cf6 55%, #2dd4bf 100%)',
          }}
        />

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 2,
            py: 1.5,
            flexShrink: 0,
          }}
        >
          <History
            size={18}
            strokeWidth={2.2}
            aria-hidden="true"
            style={{ color: '#6366f1', flexShrink: 0 }}
          />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="h6" component="h2" sx={{ lineHeight: 1.2 }}>
              History
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {entries.length} {entries.length === 1 ? 'word' : 'words'}
            </Typography>
          </Box>
          <IconButton
            type="button"
            size="small"
            aria-label="Close history drawer"
            title="Close (Esc)"
            onClick={onClose}
            sx={{
              mr: -0.5,
              color: 'text.secondary',
              '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
            }}
          >
            <X size={19} strokeWidth={2.2} aria-hidden="true" />
          </IconButton>
        </Box>

        <Divider />

        <Box
          sx={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            scrollbarWidth: 'thin',
            scrollbarColor: 'rgba(128, 128, 160, 0.4) transparent',
            '&::-webkit-scrollbar': { width: 8 },
            '&::-webkit-scrollbar-thumb': {
              bgcolor: 'rgba(128, 128, 160, 0.4)',
              borderRadius: 8,
            },
          }}
        >
          {loading ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
              Loading history…
            </Typography>
          ) : entries.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2, lineHeight: 1.5 }}>
              No words looked up yet. Select a word on any page to see it here.
            </Typography>
          ) : (
            <List disablePadding aria-label="Looked-up words">
              {entries.map((entry) => {
                const key = historyEntryIdentity(entry);
                const selected = key === selectedKey;
                return (
                  <ListItem
                    key={key}
                    disablePadding
                    secondaryAction={
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                        <IconButton
                          type="button"
                          size="small"
                          aria-label={`Save ${entry.word}`}
                          title={
                            !entry.result
                              ? 'No saved details available'
                              : !entry.result.lexical
                                ? 'Refresh this legacy lookup in context before saving'
                              : savedByKey[key]
                                ? 'Saved'
                                : 'Save word'
                          }
                          disabled={!entry.result?.lexical || savedByKey[key] === true || savingKeys.has(key)}
                          onClick={() => void handleSave(entry)}
                          sx={{
                            color: savedByKey[key] ? 'primary.main' : 'text.secondary',
                            '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
                          }}
                        >
                          {savedByKey[key] ? (
                            <BookmarkCheck size={17} aria-hidden="true" />
                          ) : (
                            <BookmarkPlus size={17} aria-hidden="true" />
                          )}
                        </IconButton>
                        <IconButton
                          type="button"
                          size="small"
                          aria-label={`Delete ${entry.word} from history`}
                          title="Remove from history"
                          onClick={() => void handleRemove(entry)}
                          sx={{
                            color: 'text.secondary',
                            '&:hover': { color: 'error.main', bgcolor: 'action.hover' },
                          }}
                        >
                          <X size={17} aria-hidden="true" />
                        </IconButton>
                      </Box>
                    }
                  >
                    <ListItemButton
                      selected={selected}
                      onClick={() => setSelectedKey(selected ? null : key)}
                      sx={{
                        px: 2,
                        pr: 10,
                        py: 1,
                        borderBottom: '1px solid',
                        borderColor: 'divider',
                        '&.Mui-selected': {
                          bgcolor: 'rgba(99, 102, 241, 0.10)',
                          color: 'primary.dark',
                        },
                        '&.Mui-selected:hover': {
                          bgcolor: 'rgba(99, 102, 241, 0.15)',
                        },
                      }}
                    >
                      <ListItemText
                        primary={entry.word}
                        secondary={`${(entry.sourceLanguage || entry.result?.language || '?').toUpperCase()} → ${entry.targetLang.toUpperCase()} · ${entry.result?.lexical?.equivalents.join(', ') || 'Legacy meaning'}`}
                        primaryTypographyProps={{
                          lang: 'nl',
                          variant: 'body2',
                          fontWeight: selected ? 700 : 500,
                          noWrap: true,
                        }}
                      />
                    </ListItemButton>
                  </ListItem>
                );
              })}
            </List>
          )}
          {hasMore ? (
            <Button fullWidth onClick={() => void handleLoadMore()}>Load more</Button>
          ) : null}
        </Box>

        <Divider />

        <Box sx={{ p: 1.5, flexShrink: 0 }}>
          <Button
            type="button"
            fullWidth
            size="small"
            variant="outlined"
            color="inherit"
            disabled={entries.length === 0}
            startIcon={<Trash2 size={15} aria-hidden="true" />}
            onClick={() => void handleClear()}
            sx={{ color: 'text.secondary', borderColor: 'divider' }}
          >
            Clear history
          </Button>
        </Box>
      </Box>
    </Box>
  );
}
