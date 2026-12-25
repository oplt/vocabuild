import type { Word } from './vocab-data';

export const TARGET_LANGS = [
  'en',
  'nl',
  'de',
  'fr',
  'es',
  'it',
  'pt',
  'ar',
  'zh',
  'ru',
] as const;

export type TargetLang = (typeof TARGET_LANGS)[number];

export interface Meaning {
  part_of_speech: string;
  definition: string;
  source: string;
}

export interface Example {
  sentence: string;
  translation: string;
}

/** Rich lexical profile for the word in its sentence context. */
export interface WordEntry {
  part_of_speech: string;
  cefr: string;
  mood: string;
  transitivity: string;
  register: string;
  definition: string;
  equivalents: string[];
  conjugation: string[];
  collocations: string[];
  synonyms: string[];
}

/** Shape returned by `POST /lookup` on the FastAPI backend. */
export interface LookupResult {
  word: string;
  language: string;
  meanings: Meaning[];
  examples: Example[];
  /** Short English gloss of the sense used in the original sentence. */
  sense_summary?: string | null;
  /** Optional contextual lexical profile; absent on older cached payloads. */
  entry?: WordEntry | null;
}

/** Request body accepted by `POST /lookup`. */
export interface LookupRequestPayload {
  word: string;
  sentence: string;
  context: string;
  target_lang: TargetLang;
}

export type BackendErrorCode =
  | 'backend_offline'
  | 'timeout'
  | 'rate_limited'
  | 'groq_not_configured'
  | 'groq_auth_failed'
  | 'groq_unreachable'
  | 'generation_failed'
  | 'invalid_request'
  | 'bad_response'
  | 'not_found'
  | 'unknown';

export interface LookupErrorPayload {
  code: BackendErrorCode;
  message: string;
  status?: number;
  retryAfterSeconds?: number;
}

/** Message sent from the content script to the background service worker. */
export interface LookupMessage {
  type: 'LOOKUP';
  word: string;
  sentence: string;
  context: string;
  targetLang: TargetLang;
}

export interface LookupSuccessResponse extends LookupResult {
  ok: true;
  cached: boolean;
}

export interface LookupFailureResponse {
  ok: false;
  error: LookupErrorPayload;
}

export type LookupResponse = LookupSuccessResponse | LookupFailureResponse;

export interface TestConnectionMessage {
  type: 'TEST_CONNECTION';
  /** When omitted, the service worker uses the saved backend URL. */
  apiBaseUrl?: string;
}

export type TestConnectionResponse =
  | {
      ok: true;
      status: string;
      groq_configured?: boolean;
      model?: string;
    }
  | {
      ok: false;
      error: LookupErrorPayload;
    };

export interface Settings {
  targetLang: TargetLang;
  apiBaseUrl: string;
  enabled: boolean;
}

/** A plain, serialisable rectangle captured from the selection Range. */
export interface AnchorRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SelectionInfo {
  word: string;
  sentence: string;
  context: string;
  anchor: AnchorRect;
}

export interface HistoryEntry {
  word: string;
  targetLang: TargetLang;
  lookedUpAt: number;
  result?: LookupResult;
}

export interface OpenHistoryDrawerMessage {
  type: 'OPEN_HISTORY_DRAWER';
}

export type OpenHistoryDrawerResponse =
  | { ok: true }
  | { ok: false; error: LookupErrorPayload };

export interface VocabStatusMessage {
  type: 'VOCAB_STATUS';
  identityKey: string;
}

export type VocabStatusResponse =
  | { ok: true; saved: boolean }
  | { ok: false; error: string };

export interface VocabToggleMessage {
  type: 'VOCAB_TOGGLE';
  identityKey: string;
  word: Word;
}

export type VocabToggleResponse =
  | { ok: true; saved: boolean; word?: Word }
  | { ok: false; error: string };

export interface SpeakMessage {
  type: 'SPEAK';
  text: string;
  lang?: string;
}

export interface StopSpeakMessage {
  type: 'STOP_SPEAK';
}

export type SpeakResponse =
  | { ok: true }
  | { ok: false; error: string };
