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
  definition_language?: string;
}

export interface Example {
  sentence: string;
  translation: string;
  /** Optional pedagogical label supplied by the backend. */
  label?: string;
  /** Optional tense label used to distinguish verb examples. */
  tense?: string;
}

export interface VerbForm {
  label: string;
  form: string;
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
  /** Structured verb forms; absent for non-verbs and older cached entries. */
  verb_forms?: VerbForm[];
  collocations: string[];
  synonyms: string[];
}

export interface SenseEvidence {
  candidateId: string;
  sourceLanguage: string;
  unit: string;
  partOfSpeech: string;
  definition: string;
  definitionLanguage: string;
  version: string;
}

export interface LexicalSense {
  lemma: string;
  unit: string;
  unitKind: 'word' | 'selected_phrase' | 'fixed_expression' | 'separable_verb';
  partOfSpeech: string;
  definition: string;
  equivalents: string[];
  candidateId: string | null;
  provenance: 'dictionary-grounded' | 'ai-generated';
  evidence?: SenseEvidence;
}

/** Shape returned by `POST /lookup` on the FastAPI backend. */
export interface LookupResult {
  word: string;
  lexical?: LexicalSense;
  senseId?: string;
  senseNote?: string;
  contractVersion?: string;
  promptVersion?: string;
  /** Optional canonical lemma / dictionary form when different from `word`. */
  lemma?: string | null;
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
  /** Fallible hint from page/selected node language or learningLanguage. */
  sourceLanguageHint?: string;
  /** Explicit lookup detail budget. Defaults to the existing five-example mode. */
  exampleCount?: 2 | 5;
}

export type BackendErrorCode =
  | 'backend_offline'
  | 'timeout'
  | 'rate_limited'
  | 'groq_not_configured'
  | 'groq_auth_failed'
  | 'groq_unreachable'
  | 'provider_not_configured'
  | 'provider_auth_failed'
  | 'provider_unreachable'
  | 'provider_unsupported'
  | 'extension_reloaded'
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

interface LookupFailureResponse {
  ok: false;
  error: LookupErrorPayload;
}

export type LookupResponse = LookupSuccessResponse | LookupFailureResponse;

export type TestConnectionResponse =
  | {
      ok: true;
      status: string;
      groq_configured?: boolean;
      model?: string;
      /** True only when a generation route was actually exercised. */
      generationValidated?: boolean;
      modelsEndpointValidated?: boolean;
      message?: string;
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
  /** v3 identity: source lang + word + target lang + sense ID. */
  identityKey?: string;
  /** Source language of the looked-up word. */
  sourceLanguage?: string;
  /** Stable sense ID for the looked-up sense. */
  senseId?: string;
}

export type OpenHistoryDrawerResponse =
  | { ok: true }
  | { ok: false; error: LookupErrorPayload; fallback?: boolean };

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

export type SpeakResponse =
  | { ok: true }
  | { ok: false; error: string };
