
import { useEffect, useRef, useState } from 'react';
import { CircularProgress, IconButton } from '@mui/material';
import { Volume2, VolumeX } from 'lucide-react';
import type { SpeakResponse } from '../lib/types';

function speakWithBrowserVoice(value: string, lang: string): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }

  const prefix = lang.toLowerCase().split('-')[0] || 'nl';
  const synth = window.speechSynthesis;
  const voices = synth
    .getVoices()
    .filter((v) => v.lang.toLowerCase().startsWith(prefix));

  if (voices.length === 0) {
    return false;
  }

  const selectedVoice =
    voices.find((v) => v.name.includes('Google')) ?? voices[0];
  if (!selectedVoice) {
    return false;
  }

  const utterance = new SpeechSynthesisUtterance(value);
  utterance.voice = selectedVoice;
  utterance.lang = selectedVoice.lang;
  utterance.rate = 0.9;

  utterance.onerror = (event) => {
    console.error('Speech synthesis failed:', event.error);
  };

  synth.cancel();
  synth.speak(utterance);
  return true;
}

export function SpeakButton({
  text,
  label,
  lang = 'nl',
}: {
  text: string;
  label: string;
  lang?: string;
}) {
  const [status, setStatus] = useState<'idle' | 'playing' | 'error'>('idle');
  const [errorText, setErrorText] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const errorTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      if (errorTimerRef.current !== null) {
        window.clearTimeout(errorTimerRef.current);
      }
    };
  }, []);

  const showError = (message: string) => {
    setStatus('error');
    setErrorText(message);
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = window.setTimeout(() => {
      setStatus('idle');
      setErrorText(null);
      errorTimerRef.current = null;
    }, 2500);
  };

  const speak = async (event: React.MouseEvent) => {
    event.stopPropagation();

    const value = text.trim();
    if (!value) return;

    const requestId = ++requestIdRef.current;
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    setStatus('playing');
    setErrorText(null);

    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'SPEAK',
        text: value,
        lang,
      })) as SpeakResponse | undefined;

      if (requestIdRef.current !== requestId) return;

      if (response?.ok) {
        setStatus('idle');
        return;
      }

      const message = response?.error ?? 'Google Translate pronunciation failed.';
      console.warn('Google TTS failed:', message);

      if (speakWithBrowserVoice(value, lang)) {
        setStatus('idle');
        return;
      }

      showError(message);
    } catch (error) {
      if (requestIdRef.current !== requestId) return;

      const message =
        error instanceof Error ? error.message : 'Google Translate pronunciation failed.';
      console.warn('Google TTS failed:', message);

      if (speakWithBrowserVoice(value, lang)) {
        setStatus('idle');
        return;
      }

      showError(message);
    }
  };

  const tooltip = status === 'error' && errorText ? errorText : label;

  return (
    <IconButton
      size="small"
      aria-label={label}
      aria-busy={status === 'playing'}
      title={tooltip}
      onClick={speak}
      sx={{
        flexShrink: 0,
        color: status === 'error' ? 'error.main' : undefined,
      }}
    >
      {status === 'playing' ? (
        <CircularProgress size={14} thickness={5} aria-hidden="true" />
      ) : status === 'error' ? (
        <VolumeX size={16} aria-hidden="true" />
      ) : (
        <Volume2 size={16} aria-hidden="true" />
      )}
    </IconButton>
  );
}
