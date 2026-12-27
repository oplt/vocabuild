import { useEffect, useId, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import {
  Box,
  Button,
  Card,
  Collapse,
  IconButton,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import {
  BookmarkCheck,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Pin,
  PinOff,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';

import { getLexicalGloss } from '../lib/lookup';
import { getTranslationLabel } from '../lib/settings';
import { loadUnifiedSettings } from '../lib/settings-repository';
import { normalizePartOfSpeech } from '../lib/word-identity';
import type { LookupResult, Meaning, TargetLang, VerbForm } from '../lib/types';
import { SpeakButton } from './SpeakButton';

const LANGUAGE_META: Record<string, { flag: string; name: string }> = {
  nl: { flag: '🇳🇱', name: 'Dutch' },
  en: { flag: '🇬🇧', name: 'English' },
  de: { flag: '🇩🇪', name: 'German' },
  fr: { flag: '🇫🇷', name: 'French' },
  es: { flag: '🇪🇸', name: 'Spanish' },
  it: { flag: '🇮🇹', name: 'Italian' },
  pt: { flag: '🇵🇹', name: 'Portuguese' },
  pl: { flag: '🇵🇱', name: 'Polish' },
  tr: { flag: '🇹🇷', name: 'Turkish' },
  uk: { flag: '🇺🇦', name: 'Ukrainian' },
  ru: { flag: '🇷🇺', name: 'Russian' },
};

function languageMeta(code: string | undefined, fallbackName?: string) {
  const key = (code ?? '').toLowerCase().split('-')[0] ?? '';
  return (
    LANGUAGE_META[key] ?? { flag: '', name: fallbackName ?? key.toUpperCase() }
  );
}

function LanguagePair({ from, to }: { from: string; to: string }) {
  const source = languageMeta(from);
  const target = languageMeta(to, to);
  return (
    <Typography
      variant="body2"
      component="p"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 0.75,
        color: 'text.secondary',
        lineHeight: 1.4,
        minWidth: 0,
      }}
    >
      <span>
        {source.flag ? <span aria-hidden="true">{source.flag} </span> : null}
        {source.name}
      </span>
      <span aria-label="to">→</span>
      <span>
        {target.flag ? <span aria-hidden="true">{target.flag} </span> : null}
        {target.name}
      </span>
    </Typography>
  );
}

const iconButtonSx = {
  flexShrink: 0,
  color: 'text.secondary',
  '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
} as const;

interface WordCardFrameProps {
  word: string;
  lang?: string;
  targetLang?: string;
  /** Small line under the headword, e.g. "verb · B2 · /ˌoːvərˈʋeːɣə(n)/". */
  meta?: ReactNode;
  onClose: () => void;
  saved?: boolean;
  onToggleSave?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  cardRef?: Ref<HTMLDivElement>;
  maxHeight: number;
  /** Fixed action row rendered below the scrollable body. */
  footer?: ReactNode;
  pronunciationRate?: number;
  autoPlayPronunciation?: boolean;
  children: ReactNode;
}

/**
 * Shared card shell used for loading, error and success states. The header
 * and footer stay put while only the body scrolls, so close and the primary
 * actions are always reachable.
 */
export function WordCardFrame({
  word,
  lang = 'nl',
  targetLang = 'en',
  meta,
  onClose,
  saved = false,
  onToggleSave,
  pinned = false,
  onTogglePin,
  cardRef,
  maxHeight,
  footer,
  pronunciationRate = 1,
  autoPlayPronunciation = false,
  children,
}: WordCardFrameProps) {
  const titleId = useId();

  return (
    <Card
      ref={cardRef}
      elevation={0}
      role="dialog"
      aria-labelledby={titleId}
      sx={{
        pointerEvents: 'auto',
        width: '100%',
        maxWidth: 380,
        maxHeight: `${Math.max(200, maxHeight)}px`,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        borderRadius: '14px',
        border: '1px solid',
        borderColor: 'divider',
        bgcolor: 'background.paper',
        color: 'text.primary',
        boxShadow:
          '0 20px 50px rgba(0, 0, 0, 0.35), 0 2px 8px rgba(0, 0, 0, 0.18)',
      }}
    >
      <Box sx={{ flexShrink: 0, px: 2, pt: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <LanguagePair from={lang} to={targetLang} />
          </Box>

          {onToggleSave ? (
            <IconButton
              type="button"
              size="small"
              aria-label={saved ? 'Remove saved word' : 'Save word'}
              aria-pressed={saved}
              title={saved ? 'Saved' : 'Save word'}
              onClick={onToggleSave}
              sx={{ ...iconButtonSx, color: saved ? 'text.primary' : 'text.secondary' }}
            >
              {saved ? (
                <BookmarkCheck size={17} strokeWidth={2} aria-hidden="true" />
              ) : (
                <BookmarkPlus size={17} strokeWidth={2} aria-hidden="true" />
              )}
            </IconButton>
          ) : null}

          {onTogglePin ? (
            <IconButton
              type="button"
              size="small"
              aria-label={pinned ? 'Unpin word card' : 'Pin word card'}
              aria-pressed={pinned}
              title={pinned ? 'Unpin' : 'Pin'}
              onClick={onTogglePin}
              sx={{ ...iconButtonSx, color: pinned ? 'text.primary' : 'text.secondary' }}
            >
              {pinned ? (
                <PinOff size={17} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Pin size={17} strokeWidth={2} aria-hidden="true" />
              )}
            </IconButton>
          ) : null}

          <IconButton
            type="button"
            size="small"
            aria-label="Close word card"
            title="Close (Esc)"
            onClick={onClose}
            sx={{ ...iconButtonSx, mr: -0.75 }}
          >
            <X size={18} strokeWidth={2.2} aria-hidden="true" />
          </IconButton>
        </Box>

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            mt: 1.5,
            pb: 1.25,
          }}
        >
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography
              id={titleId}
              variant="h4"
              component="h2"
              lang={lang}
              sx={{
                fontSize: '1.75rem',
                fontWeight: 700,
                lineHeight: 1.15,
                letterSpacing: '-0.01em',
                overflowWrap: 'anywhere',
              }}
            >
              {word}
            </Typography>
            {meta ? (
              <Typography
                variant="body2"
                component="p"
                sx={{ mt: 0.25, color: 'text.secondary', lineHeight: 1.4 }}
              >
                {meta}
              </Typography>
            ) : null}
          </Box>

          <SpeakButton
            text={word}
            label="Listen to this word"
            lang={lang}
            rate={pronunciationRate}
            autoPlay={autoPlayPronunciation}
          />
        </Box>
      </Box>

      <Box
        data-scroll
        sx={{
          flex: '1 1 auto',
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          px: 2,
          pb: footer ? 1.5 : 2,
          scrollbarWidth: 'thin',
          scrollbarColor: 'rgba(160, 160, 160, 0.35) transparent',
          '&::-webkit-scrollbar': { width: 8 },
          '&::-webkit-scrollbar-thumb': {
            bgcolor: 'rgba(160, 160, 160, 0.35)',
            borderRadius: 8,
          },
        }}
      >
        {children}
      </Box>

      {footer ? (
        <Box sx={{ flexShrink: 0, px: 2, pb: 2, pt: 0.5 }}>{footer}</Box>
      ) : null}
    </Card>
  );
}

interface MeaningGroup {
  key: string;
  partOfSpeech: string;
  definitionLanguage?: string;
  definitions: string[];
}

function groupMeanings(meanings: Meaning[]): MeaningGroup[] {
  const groups: MeaningGroup[] = [];
  const indexByKey = new Map<string, number>();

  for (const meaning of meanings) {
    const partOfSpeech = meaning.part_of_speech.trim() || 'unknown';
    const definition = meaning.definition.trim();
    if (!definition) continue;

    const definitionLanguage = meaning.definition_language?.trim().toLowerCase();
    const key = `${partOfSpeech.toLowerCase()}|${definitionLanguage ?? ''}`;
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, groups.length);
      groups.push({ key, partOfSpeech, definitionLanguage, definitions: [definition] });
      continue;
    }

    const existing = groups[existingIndex];
    if (
      existing &&
      !existing.definitions.some(
        (item) => item.toLowerCase() === definition.toLowerCase(),
      )
    ) {
      existing.definitions.push(definition);
    }
  }

  return groups;
}

function formatSource(source: string): string {
  const trimmed = source.trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Bolds the looked-up form (e.g. "overweeg") inside the original sentence. */
function HighlightedSentence({ sentence, term }: { sentence: string; term?: string }) {
  const needle = term?.trim();
  if (!needle) return <>{sentence}</>;

  const parts = sentence.split(new RegExp(`(${escapeRegExp(needle)})`, 'i'));
  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === needle.toLowerCase() ? (
          <Box component="strong" key={index} sx={{ fontWeight: 700, color: 'text.primary' }}>
            {part}
          </Box>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

const sectionLabelSx = {
  color: 'text.secondary',
  lineHeight: 1.4,
} as const;

const sectionHeaderSx = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 1,
} as const;

type Provenance = 'ai' | 'dictionary';

/**
 * Marks where a piece of content comes from. Dictionary entries use a neutral
 * outline with a book icon; AI output uses a tinted chip with a sparkle so the
 * two are distinguishable by colour, shape and wording.
 */
function SourceTag({ kind, label }: { kind: Provenance; label?: string }) {
  const isAi = kind === 'ai';
  const Icon = isAi ? Sparkles : BookOpen;
  return (
    <Box
      component="span"
      title={
        isAi
          ? 'Generated by AI. It may contain mistakes.'
          : 'Taken from a dictionary source.'
      }
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        flexShrink: 0,
        px: 0.875,
        py: 0.25,
        borderRadius: 999,
        border: '1px solid',
        fontSize: '0.75rem',
        fontWeight: 600,
        lineHeight: 1.4,
        whiteSpace: 'nowrap',
        ...(isAi
          ? {
              color: 'info.light',
              borderColor: (theme) => alpha(theme.palette.info.main, 0.4),
              bgcolor: (theme) => alpha(theme.palette.info.main, 0.12),
            }
          : {
              color: 'text.secondary',
              borderColor: 'divider',
              bgcolor: 'transparent',
            }),
      }}
    >
      <Icon size={12} strokeWidth={2.2} aria-hidden="true" />
      {label ?? (isAi ? 'AI-generated' : 'Dictionary')}
    </Box>
  );
}

type Example = LookupResult['examples'][number];

/** Reads the source sentence and its translation regardless of the exact field names. */
function readExample(example: Example): { sentence: string; translation: string; tense?: string } {
  if (typeof example === 'string') return { sentence: example, translation: '' };
  const record = example as unknown as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  };
  const tense = typeof record.tense === 'string' && record.tense.trim()
    ? record.tense.trim()
    : undefined;
  return {
    sentence: pick('sentence', 'source', 'text', 'example', 'original'),
    translation: pick('translation', 'target', 'translated', 'meaning'),
    ...(tense ? { tense } : {}),
  };
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <IconButton
      type="button"
      size="small"
      aria-label={copied ? 'Copied' : 'Copy sentence'}
      title={copied ? 'Copied' : 'Copy'}
      onClick={handleCopy}
      sx={iconButtonSx}
    >
      {copied ? (
        <Check size={16} strokeWidth={2} aria-hidden="true" />
      ) : (
        <Copy size={16} strokeWidth={2} aria-hidden="true" />
      )}
    </IconButton>
  );
}

/**
 * Example sentence followed by its translation. Listen and copy sit at the end
 * of the translation line instead of leading the sentence.
 */
function ExampleSentences({
  examples,
  word,
  language,
  rate = 1,
}: {
  examples: Example[];
  word: string;
  language: string;
  rate?: number;
}) {
  return (
    <Box
      component="ul"
      sx={{ listStyle: 'none', m: 0, mt: 0.75, p: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      {examples.map((example, index) => {
        const { sentence, translation, tense } = readExample(example);
        if (!sentence) return null;
        return (
          <Box component="li" key={`${index}-${sentence}`}>
            {tense ? (
              <Typography
                variant="caption"
                component="p"
                sx={{
                  mt: 0.25,
                  color: 'text.secondary',
                  fontSize: '0.75rem',
                  lineHeight: 1.4,
                  textTransform: 'capitalize',
                }}
              >
                {tense}
              </Typography>
            ) : null}
            <Typography
              variant="body1"
              component="p"
              lang={language}
              sx={{ lineHeight: 1.6, overflowWrap: 'anywhere' }}
            >
              <HighlightedSentence sentence={sentence} term={word} />
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, mt: 0.25 }}>
              <Typography
                variant="body2"
                component="p"
                sx={{ flex: 1, minWidth: 0, color: 'text.secondary', lineHeight: 1.5, overflowWrap: 'anywhere' }}
              >
                {translation}
              </Typography>
              <SpeakButton text={sentence} label="Listen to this example" lang={language} rate={rate} />
              <CopyButton text={sentence} />
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

function VerbForms({ forms }: { forms: readonly VerbForm[] }) {
  if (forms.length === 0) return null;
  return (
    <Box component="section" aria-label="Verb forms" sx={{ mt: 1.25 }}>
      <Typography variant="caption" component="h3" sx={sectionLabelSx}>
        Verb forms
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.25 }}>
        {forms.map(({ label, form }) => (
          <Typography
            key={label}
            variant="caption"
            component="span"
            sx={{ fontSize: '0.75rem', lineHeight: 1.5, color: 'text.secondary' }}
          >
            <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
              {label}:
            </Box>{' '}
            <Box component="span">{form}</Box>
          </Typography>
        ))}
      </Box>
    </Box>
  );
}

function DiagnosticsRow({ term, value }: { term: string; value: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
      <Typography component="dt" variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
        {term}
      </Typography>
      <Typography
        component="dd"
        variant="caption"
        sx={{ m: 0, lineHeight: 1.5, fontFamily: 'monospace', textAlign: 'right' }}
      >
        {value}
      </Typography>
    </Box>
  );
}

interface WordContext {
  /** Sentence the word was selected from, in the source language. */
  sentence: string;
  /** Exact surface form selected by the user (e.g. "overweeg"). */
  selectedText?: string;
  /** Translation of the full sentence into the target language. */
  translation?: string;
}

export interface WordCardProps {
  data: LookupResult;
  targetLang: TargetLang;
  cached: boolean;
  onClose: () => void;
  cardRef?: Ref<HTMLDivElement>;
  maxHeight: number;
  /** Short gloss of the word as used in context, e.g. "to consider". */
  contextTranslation?: string;
  context?: WordContext;
  cefrLevel?: string;
  pronunciation?: string;
  saved?: boolean;
  onToggleSave?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onMoreExamples?: () => void;
  moreExamplesLoading?: boolean;
}

export function WordCard({
  data,
  targetLang,
  cached,
  onClose,
  cardRef,
  maxHeight,
  contextTranslation,
  context,
  cefrLevel,
  pronunciation,
  saved = false,
  onToggleSave,
  pinned,
  onTogglePin,
  onMoreExamples,
  moreExamplesLoading = false,
}: WordCardProps) {
  const [exploreOpen, setExploreOpen] = useState(false);
  const exploreId = useId();
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const diagnosticsId = useId();
  const [pronunciationRate, setPronunciationRate] = useState(1);
  const [autoPlayPronunciation, setAutoPlayPronunciation] = useState(false);
  const [pronunciationReady, setPronunciationReady] = useState(false);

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

  // Fall back to local state so Save and Pin are always present, even when the
  // parent does not control them yet.
  const [localSaved, setLocalSaved] = useState(false);
  const [localPinned, setLocalPinned] = useState(false);
  const isSaved = onToggleSave ? saved : localSaved;
  const handleToggleSave = onToggleSave ?? (() => setLocalSaved((value) => !value));
  const isPinned = onTogglePin ? Boolean(pinned) : localPinned;
  const handleTogglePin = onTogglePin ?? (() => setLocalPinned((value) => !value));

  const groups = groupMeanings(data.meanings);
  const senseSummary = data.sense_summary?.trim() ?? '';
  const translationLabel = getTranslationLabel(targetLang);
  const sources = Array.from(
    new Set(data.meanings.map((meaning) => formatSource(meaning.source)).filter(Boolean)),
  ).join(' · ');

  const primaryPartOfSpeech = data.lexical?.partOfSpeech || groups[0]?.partOfSpeech;
  const verbForms = normalizePartOfSpeech(primaryPartOfSpeech) === 'verb'
    ? data.entry?.verb_forms ?? []
    : [];
  const meta = [
    primaryPartOfSpeech?.toLowerCase(),
    cefrLevel?.toUpperCase(),
    pronunciation ? `/${pronunciation.replace(/^\/|\/$/g, '')}/` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  const contextGloss = data.lexical ? getLexicalGloss(data) : contextTranslation?.trim() || getLexicalGloss(data);
  const dictionaryGloss = groups[0]?.definitions[0] ?? '';
  const gloss = contextGloss || dictionaryGloss;
  const glossProvenance: Provenance = data.lexical?.provenance === 'dictionary-grounded' ? 'dictionary' : 'ai';
  const entryDefinition = data.entry?.definition?.trim() ?? '';
  const explanationSource = data.lexical ? data.lexical.definition : senseSummary || entryDefinition;
  const explanation = explanationSource && explanationSource !== gloss ? explanationSource : '';
  const [firstExample, ...moreExamples] = data.examples;
  const hasMoreExamples = moreExamples.length > 0;

  const footer = (
    <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
      <Button
        type="button"
        variant="outlined"
        onClick={() => setExploreOpen((open) => !open)}
        aria-expanded={exploreOpen}
        aria-controls={exploreId}
        endIcon={
          <ChevronDown
            size={18}
            strokeWidth={2}
            aria-hidden="true"
            style={{
              transition: 'transform 180ms ease',
              transform: exploreOpen ? 'rotate(180deg)' : 'none',
            }}
          />
        }
        sx={{
          flex: '0 0 auto',
          minWidth: 100,
          height: 30,
          px: 1.5,
          borderRadius: 1,
          textTransform: 'none',
          fontSize: '0.75rem',
          fontWeight: 500,
          color: 'text.primary',
          borderColor: 'divider',
          '&:hover': { borderColor: 'text.secondary', bgcolor: 'action.hover' },
        }}
      >
        Explore
      </Button>
    </Box>
  );

  return (
    <WordCardFrame
      word={data.word}
      lang={data.language}
      targetLang={targetLang}
      meta={meta || undefined}
      onClose={onClose}
      saved={isSaved}
      onToggleSave={handleToggleSave}
      pinned={isPinned}
      onTogglePin={handleTogglePin}
      cardRef={cardRef}
      maxHeight={maxHeight}
      footer={footer}
      pronunciationRate={pronunciationRate}
      autoPlayPronunciation={autoPlayPronunciation && pronunciationReady}
    >
      <Box component="section" aria-label="Meaning in context">
        <Box sx={sectionHeaderSx}>
          <Typography variant="body2" component="p" sx={sectionLabelSx}>
            {data.lexical ? 'Meaning' : 'Meaning in context · unverified history'}
          </Typography>
          {gloss ? (
            <SourceTag
              kind={glossProvenance}
              label={glossProvenance === 'ai' ? 'AI translation' : sources || 'Dictionary'}
            />
          ) : null}
        </Box>

        {gloss ? (
          <Typography
            variant="h6"
            component="p"
            sx={{
              mt: 0.75,
              fontSize: '1.15rem',
              fontWeight: 700,
              lineHeight: 1.35,
              overflowWrap: 'anywhere',
            }}
          >
            {gloss}
          </Typography>
        ) : null}

        {explanation ? (
          <Box sx={{ mt: 1.25 }}>
            <Typography
              variant="body1"
              component="p"
              sx={{ lineHeight: 1.6, overflowWrap: 'anywhere' }}
            >
              {explanation}
            </Typography>
          </Box>
        ) : null}

        <VerbForms forms={verbForms} />

        {!gloss && !explanation ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, lineHeight: 1.5 }}>
            No dictionary entry was found. Open Explore to see how the word is used.
          </Typography>
        ) : null}
      </Box>

      {!data.lexical ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Select this word on a page to refresh its meaning with context.</Typography>
      ) : null}
      {data.lexical?.lemma && data.lexical.lemma.normalize('NFC').toLocaleLowerCase() !== data.word.normalize('NFC').toLocaleLowerCase() ? (
        <Typography variant="body2" sx={{ mt: 1 }}>Lemma: {data.lexical.lemma}</Typography>
      ) : null}
      {data.senseNote?.trim() ? (
        <Box component="section" aria-label="Usage in this sentence" sx={{ mt: 1.5 }}>
          <Typography variant="body2" sx={sectionLabelSx}>Usage in this sentence</Typography>
          <Typography variant="body2">{data.senseNote}</Typography>
        </Box>
      ) : null}

      {context?.sentence ? (
        <Box
          component="figure"
          sx={{
            m: 0,
            mt: 2,
            p: 1.75,
            borderRadius: '10px',
            bgcolor: 'background.default',
          }}
        >
          <Typography variant="body2" component="figcaption" sx={sectionLabelSx}>
            Original context
          </Typography>
          <Typography
            variant="body1"
            component="blockquote"
            lang={data.language}
            sx={{
              m: 0,
              mt: 0.75,
              lineHeight: 1.6,
              fontSize: '1.05rem',
              color: 'text.primary',
              overflowWrap: 'anywhere',
            }}
          >
            <HighlightedSentence
              sentence={context.sentence}
              term={context.selectedText ?? data.word}
            />
          </Typography>
          {context.translation ? (
            <Typography
              variant="body2"
              component="p"
              sx={{ mt: 0.75, color: 'text.secondary', lineHeight: 1.5 }}
            >
              {context.translation}
            </Typography>
          ) : null}
        </Box>
      ) : null}

      {firstExample ? (
        <Box component="section" aria-label="Example sentence" sx={{ mt: 2 }}>
          <Typography variant="body2" component="h3" sx={sectionLabelSx}>
            Example
          </Typography>
          <ExampleSentences examples={[firstExample]} word={data.word} language={data.language} rate={pronunciationRate} />
        </Box>
      ) : null}

      {onMoreExamples && data.examples.length < 5 ? (
        <Button
          type="button"
          variant="outlined"
          size="small"
          disabled={moreExamplesLoading}
          onClick={onMoreExamples}
          sx={{ mt: 1.5, alignSelf: 'flex-start', textTransform: 'none' }}
        >
          {moreExamplesLoading ? 'Generating examples…' : 'More examples'}
        </Button>
      ) : null}

      <Collapse in={exploreOpen} timeout={200} unmountOnExit>
        <Box id={exploreId} sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {groups.length > 0 ? (
            <Box component="section" aria-label="Dictionary meanings">
              <Box sx={{ ...sectionHeaderSx, mb: 0.75 }}>
                <Typography variant="subtitle2" component="h3" sx={{ lineHeight: 1.4 }}>
                  Dictionary definitions
                </Typography>
                <SourceTag kind="dictionary" label={sources || 'Dictionary'} />
              </Box>

              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                {groups.map((group) => (
                  <Box key={group.key}>
                    <Typography
                      variant="caption"
                      component="p"
                      sx={{
                        mb: 0.35,
                        color: 'text.secondary',
                        lineHeight: 1.4,
                        textTransform: 'lowercase',
                      }}
                    >
                      {group.partOfSpeech}
                      {group.definitionLanguage ? ` · ${group.definitionLanguage === 'en' ? 'English definition' : `${group.definitionLanguage.toUpperCase()} definition`}` : ''}
                    </Typography>
                    <Box
                      component="ol"
                      sx={{
                        m: 0,
                        pl: 2.25,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 0.5,
                        '& li::marker': { color: 'text.secondary' },
                      }}
                    >
                      {group.definitions.map((definition, index) => (
                        <Typography
                          component="li"
                          variant="body2"
                          key={`${group.key}-${index}`}
                          sx={{ lineHeight: 1.55, overflowWrap: 'anywhere' }}
                        >
                          {definition}
                        </Typography>
                      ))}
                    </Box>
                  </Box>
                ))}
              </Box>
            </Box>
          ) : null}

          {hasMoreExamples ? (
            <Box component="section" aria-label="More examples">
              <Typography variant="subtitle2" component="h3" sx={{ lineHeight: 1.4 }}>
                More examples
                <Typography
                  component="span"
                  variant="caption"
                  color="text.secondary"
                  sx={{ ml: 0.75, fontWeight: 400 }}
                >
                  {translationLabel}
                </Typography>
              </Typography>
              <ExampleSentences examples={moreExamples} word={data.word} language={data.language} rate={pronunciationRate} />
            </Box>
          ) : null}

          {groups.length === 0 && !hasMoreExamples ? (
            <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.5 }}>
              Nothing more to explore for this word yet.
            </Typography>
          ) : null}

          <Typography variant="caption" component="p" color="text.secondary" sx={{ lineHeight: 1.5 }}>
            Examples and explanations are AI-generated and may contain mistakes. Dictionary definitions are quoted from their source.
          </Typography>

          <Box
            component="section"
            aria-label="Technical diagnostics"
            sx={{ borderTop: '1px solid', borderColor: 'divider', pt: 1 }}
          >
            <Button
              type="button"
              size="small"
              onClick={() => setDiagnosticsOpen((open) => !open)}
              aria-expanded={diagnosticsOpen}
              aria-controls={diagnosticsId}
              startIcon={<Wrench size={14} strokeWidth={2} aria-hidden="true" />}
              endIcon={
                <ChevronDown
                  size={14}
                  strokeWidth={2}
                  aria-hidden="true"
                  style={{
                    transition: 'transform 180ms ease',
                    transform: diagnosticsOpen ? 'rotate(180deg)' : 'none',
                  }}
                />
              }
              sx={{
                px: 0.75,
                ml: -0.75,
                textTransform: 'none',
                fontSize: '0.8rem',
                fontWeight: 500,
                color: 'text.secondary',
                '&:hover': { color: 'text.primary', bgcolor: 'action.hover' },
              }}
            >
              Technical diagnostics
            </Button>
            <Collapse in={diagnosticsOpen} timeout={160} unmountOnExit>
              <Box
                id={diagnosticsId}
                component="dl"
                sx={{
                  m: 0,
                  mt: 0.75,
                  p: 1.25,
                  borderRadius: '8px',
                  bgcolor: 'background.default',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 0.5,
                }}
              >
                <DiagnosticsRow term="Lookup cache" value={cached ? 'hit (cached)' : 'miss (fresh)'} />
                <DiagnosticsRow term="Dictionary sources" value={sources || 'none'} />
                <DiagnosticsRow term="Dictionary senses" value={data.meanings.length} />
                <DiagnosticsRow
                  term="Meaning provenance"
                  value={gloss ? (glossProvenance === 'ai' ? 'AI' : 'dictionary') : 'none'}
                />
                <DiagnosticsRow term="AI examples" value={data.examples.length} />
                <DiagnosticsRow term="Languages" value={`${data.language} → ${targetLang}`} />
              </Box>
            </Collapse>
          </Box>
        </Box>
      </Collapse>
    </WordCardFrame>
  );
}
