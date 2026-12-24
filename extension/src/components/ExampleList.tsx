import { useEffect, useRef, useState } from 'react';
import { Box, IconButton, List, ListItem, Typography } from '@mui/material';
import { Check, Copy, MessageSquareQuote } from 'lucide-react';

import type { Example } from '../lib/types';
import { SpeakButton } from './SpeakButton';

interface ExampleListProps {
  examples: Example[];
  word: string;
  language?: string;
}

function highlight(text: string, word: string) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.split(new RegExp(`(?<!\\p{L})(${escaped})(?!\\p{L})`, 'giu')).map((part, i) =>
    i % 2 ? (
      <mark key={i} style={{ background: 'rgba(99, 102, 241, 0.22)', color: 'inherit', borderRadius: 4 }}>
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API can be blocked on insecure origins; fall back below.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}

export function ExampleList({ examples, word, language = 'nl' }: ExampleListProps) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const resetTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    },
    [],
  );

  const handleCopy = async (index: number, example: Example) => {
    const copied = await copyTextToClipboard(`${example.sentence}\n${example.translation}`);
    if (!copied) return;

    setCopiedIndex(index);
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
    }
    resetTimer.current = window.setTimeout(() => setCopiedIndex(null), 1800);
  };

  return (
    <List
      disablePadding
      aria-label="Example sentences and translations"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1, m: 0 }}
    >
      {examples.map((example, index) => {
        const copied = copiedIndex === index;
        return (
          <ListItem
            key={`${index}`}
            disableGutters
            sx={{
              alignItems: 'flex-start',
              m: 0,
              p: 1.25,
              pr: 0.75,
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: '12px',
              bgcolor: 'action.hover',
              transition: 'border-color 120ms ease, background-color 120ms ease',
              '&:hover': {
                borderColor: 'rgba(99, 102, 241, 0.30)',
                bgcolor: 'action.selected',
              },
            }}
          >
            <MessageSquareQuote
              size={17}
              strokeWidth={2}
              aria-hidden="true"
              style={{ flexShrink: 0, marginTop: 3, marginRight: 10, color: '#6366f1' }}
            />
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography
                component="p"
                variant="body2"
                lang={language}
                sx={{
                  fontWeight: 650,
                  color: 'text.primary',
                  lineHeight: 1.5,
                  overflowWrap: 'anywhere',
                }}
              >
                {highlight(example.sentence, word)}
              </Typography>
              <Typography
                component="p"
                variant="body2"
                color="text.secondary"
                sx={{ mt: 0.5, lineHeight: 1.5, overflowWrap: 'anywhere' }}
              >
                {example.translation}
              </Typography>
            </Box>
            <SpeakButton text={example.sentence} label="Listen to this sentence" lang={language} />
            <IconButton
              size="small"
              aria-label={copied ? 'Example copied' : 'Copy example and translation'}
              title={copied ? 'Copied!' : 'Copy example + translation'}
              onClick={() => void handleCopy(index, example)}
              sx={{
                ml: 0.5,
                mt: -0.25,
                mr: -0.25,
                flexShrink: 0,
                color: copied ? 'success.main' : 'text.secondary',
                '&:hover': {
                  color: 'primary.main',
                  bgcolor: 'rgba(99, 102, 241, 0.08)',
                },
              }}
            >
              {copied ? (
                <Check size={15} strokeWidth={2.4} aria-hidden="true" />
              ) : (
                <Copy size={15} strokeWidth={2} aria-hidden="true" />
              )}
            </IconButton>
          </ListItem>
        );
      })}
    </List>
  );
}
