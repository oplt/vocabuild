import type { ReactNode, Ref } from 'react';
import {
  Box,
  Card,
  Chip,
  Divider,
  IconButton,
  Typography,
} from '@mui/material';
import { BookOpen, Languages, Sparkles, X } from 'lucide-react';

import { getTranslationLabel } from '../lib/settings';
import type { LookupResult, Meaning, TargetLang } from '../lib/types';
import { ExampleList } from './ExampleList';
import { SpeakButton } from './SpeakButton';

interface WordCardFrameProps {
  word: string;
  lang?: string;
  onClose: () => void;
  cardRef?: Ref<HTMLDivElement>;
  maxHeight: number;
  children: ReactNode;
}

/**
 * Shared card shell used for loading, error and success states. The header
 * stays put while only the body scrolls, so the close button is always visible.
 */
export function WordCardFrame({
  word,
  lang = 'nl',
  onClose,
  cardRef,
  maxHeight,
  children,
}: WordCardFrameProps) {
  return (
    <Card
      ref={cardRef}
      elevation={0}
      role="dialog"
      aria-label={`Word details for ${word}`}
      sx={{
        pointerEvents: 'auto',
        width: '100%',
        maxWidth: 360,
        maxHeight: `${Math.max(180, maxHeight)}px`,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        borderRadius: '20px',
        border: '1px solid',
        borderColor: 'divider',
        bgcolor: 'background.paper',
        color: 'text.primary',
        boxShadow:
          '0 24px 60px rgba(15, 23, 42, 0.24), 0 4px 14px rgba(15, 23, 42, 0.10)',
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
          alignItems: 'flex-start',
          gap: 1,
          px: 2.25,
          pt: 1.65,
          pb: 1.1,
          flexShrink: 0,
        }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography
            variant="h5"
            component="h2"
            lang={lang}
            sx={{ mt: 0.1, color: 'text.primary', overflowWrap: 'anywhere' }}
          >
            {word}
          </Typography>
        </Box>

        <SpeakButton text={word} label="Listen to this word" lang={lang} />
        <IconButton
          type="button"
          size="small"
          aria-label="Close word card"
          title="Close (Esc)"
          onClick={onClose}
          sx={{
            mt: -0.25,
            mr: -0.5,
            flexShrink: 0,
            color: 'text.secondary',
            '&:hover': {
              color: 'text.primary',
              bgcolor: 'action.hover',
            },
          }}
        >
          <X size={19} strokeWidth={2.2} aria-hidden="true" />
        </IconButton>
      </Box>

      <Box
        data-scroll
        sx={{
          flex: '1 1 auto',
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          px: 2.25,
          pb: 2.1,
          scrollbarWidth: 'thin',
          scrollbarColor: 'rgba(128, 128, 160, 0.4) transparent',
          '&::-webkit-scrollbar': { width: 8 },
          '&::-webkit-scrollbar-thumb': {
            bgcolor: 'rgba(128, 128, 160, 0.4)',
            borderRadius: 8,
          },
        }}
      >
        {children}
      </Box>
    </Card>
  );
}

interface MeaningGroup {
  key: string;
  partOfSpeech: string;
  definitions: string[];
}

function groupMeanings(meanings: Meaning[]): MeaningGroup[] {
  const groups: MeaningGroup[] = [];
  const indexByKey = new Map<string, number>();

  for (const meaning of meanings) {
    const partOfSpeech = meaning.part_of_speech.trim() || 'unknown';
    const definition = meaning.definition.trim();
    if (!definition) continue;

    const key = partOfSpeech.toLowerCase();
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, groups.length);
      groups.push({ key, partOfSpeech, definitions: [definition] });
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

export interface WordCardProps {
  data: LookupResult;
  targetLang: TargetLang;
  cached: boolean;
  onClose: () => void;
  cardRef?: Ref<HTMLDivElement>;
  maxHeight: number;
}

export function WordCard({
  data,
  targetLang,
  cached,
  onClose,
  cardRef,
  maxHeight,
}: WordCardProps) {
  const groups = groupMeanings(data.meanings);
  const aiInferred = groups.length === 0;
  const senseSummary = data.sense_summary?.trim() ?? '';
  const translationLabel = getTranslationLabel(targetLang);
  const sources = Array.from(
    new Set(data.meanings.map((meaning) => formatSource(meaning.source)).filter(Boolean)),
  ).join(' · ');

  return (
    <WordCardFrame
      word={data.word}
      lang={data.language}
      onClose={onClose}
      cardRef={cardRef}
      maxHeight={maxHeight}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
        {groups.map((group) => (
          <Chip
            key={group.key}
            label={group.partOfSpeech}
            size="small"
            sx={{
              height: 22,
              fontSize: '0.7rem',
              textTransform: 'capitalize',
              bgcolor: 'rgba(99, 102, 241, 0.08)',
              color: 'primary.dark',
              border: '1px solid rgba(99, 102, 241, 0.18)',
              '& .MuiChip-label': { px: 1 },
            }}
          />
        ))}

        {aiInferred ? (
          <Chip
            icon={<Sparkles size={12} strokeWidth={2.2} aria-hidden="true" />}
            label="AI-inferred sense"
            size="small"
            sx={{
              height: 22,
              fontSize: '0.7rem',
              bgcolor: 'rgba(124, 58, 237, 0.08)',
              color: '#8b5cf6',
              border: '1px solid rgba(124, 58, 237, 0.20)',
              '& .MuiChip-icon': { color: '#7c3aed', ml: 0.9 },
              '& .MuiChip-label': { px: 1 },
            }}
          />
        ) : null}

        {cached ? (
          <Chip
            label="Cached"
            size="small"
            variant="outlined"
            sx={{
              height: 22,
              fontSize: '0.68rem',
              color: 'text.secondary',
              borderColor: 'divider',
              '& .MuiChip-label': { px: 0.9 },
            }}
          />
        ) : null}
      </Box>

      {senseSummary ? (
        <Box
          sx={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 1,
            mt: 1.25,
            p: 1.25,
            borderRadius: '12px',
            bgcolor: aiInferred ? 'rgba(139, 92, 246, 0.12)' : 'rgba(99, 102, 241, 0.10)',
            border: '1px solid',
            borderColor: aiInferred
              ? 'rgba(124, 58, 237, 0.16)'
              : 'rgba(99, 102, 241, 0.14)',
          }}
        >
          <Sparkles
            size={16}
            strokeWidth={2}
            aria-hidden="true"
            style={{
              flexShrink: 0,
              marginTop: 2,
              color: aiInferred ? '#7c3aed' : '#6366f1',
            }}
          />
          <Box sx={{ minWidth: 0 }}>
            <Typography
              variant="caption"
              component="p"
              sx={{
                fontWeight: 700,
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
                lineHeight: 1.4,
                color: aiInferred ? '#8b5cf6' : 'primary.dark',
              }}
            >
              {aiInferred ? 'AI-inferred meaning' : 'In this sentence'}
            </Typography>
            <Typography
              variant="body2"
              sx={{ mt: 0.25, lineHeight: 1.5, overflowWrap: 'anywhere' }}
            >
              {senseSummary}
            </Typography>
          </Box>
        </Box>
      ) : null}

      {groups.length > 0 ? (
        <Box sx={{ mt: 1.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.75 }}>
            <BookOpen
              size={15}
              strokeWidth={2.1}
              aria-hidden="true"
              style={{ color: '#6366f1', flexShrink: 0 }}
            />
            <Typography variant="subtitle2" component="h3" sx={{ lineHeight: 1.4 }}>
              Meaning
            </Typography>
            {sources ? (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ ml: 'auto', whiteSpace: 'nowrap' }}
              >
                from {sources}
              </Typography>
            ) : null}
          </Box>

          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.9 }}>
            {groups.map((group) => (
              <Box key={group.key}>
                {groups.length > 1 ? (
                  <Typography
                    variant="caption"
                    component="p"
                    sx={{
                      mb: 0.35,
                      fontWeight: 700,
                      letterSpacing: '0.05em',
                      textTransform: 'uppercase',
                      color: 'text.secondary',
                      lineHeight: 1.4,
                    }}
                  >
                    {group.partOfSpeech}
                  </Typography>
                ) : null}

                <Box
                  component="ul"
                  sx={{
                    listStyle: 'none',
                    m: 0,
                    p: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 0.55,
                  }}
                >
                  {group.definitions.map((definition, definitionIndex) => (
                    <Box
                      component="li"
                      key={`${group.key}-${definitionIndex}`}
                      sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}
                    >
                      <Box
                        component="span"
                        aria-hidden="true"
                        sx={{
                          mt: '7px',
                          width: 5,
                          height: 5,
                          borderRadius: '50%',
                          bgcolor: 'primary.main',
                          flexShrink: 0,
                        }}
                      />
                      <Typography
                        variant="body2"
                        sx={{ lineHeight: 1.55, overflowWrap: 'anywhere' }}
                      >
                        {definition}
                      </Typography>
                    </Box>
                  ))}
                </Box>
              </Box>
            ))}
          </Box>
        </Box>
      ) : !senseSummary ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.25, lineHeight: 1.5 }}>
          No dictionary entry was found. The examples below show how the word is used in
          this sense.
        </Typography>
      ) : null}

      <Divider sx={{ my: 1.75 }} />

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.4 }}>
        <Languages
          size={16}
          strokeWidth={2.1}
          aria-hidden="true"
          style={{ color: '#6366f1', flexShrink: 0 }}
        />
        <Typography variant="subtitle2" component="h3" sx={{ lineHeight: 1.4 }}>
          Examples in context
        </Typography>
        <Chip
          label={translationLabel}
          size="small"
          variant="outlined"
          sx={{
            ml: 'auto',
            height: 21,
            fontSize: '0.68rem',
            color: 'text.secondary',
            borderColor: 'divider',
            '& .MuiChip-label': { px: 0.9 },
          }}
        />
      </Box>


      <ExampleList examples={data.examples} word={data.word} language={data.language} />

      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 0.5,
          mt: 1.5,
          color: 'text.secondary',
        }}
      >
        <Sparkles size={12} strokeWidth={2} aria-hidden="true" />
        <Typography variant="caption" sx={{ lineHeight: 1.4 }}>
          Examples generated by Groq · AI can make mistakes.
        </Typography>
      </Box>
    </WordCardFrame>
  );
}
