import type {
  BackendErrorCode,
  Example,
  LookupErrorPayload,
  LookupRequestPayload,
  LookupResult,
  Meaning,
  TestConnectionResponse,
  VerbForm,
  WordEntry,
} from './types';

export const REQUEST_TIMEOUT_MS = 20_000;
export const DEFAULT_BASE_URL = 'http://localhost:8000';

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: LookupErrorPayload };

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<BackendErrorCode>([
  'backend_offline',
  'timeout',
  'rate_limited',
  'groq_not_configured',
  'groq_auth_failed',
  'groq_unreachable',
  'provider_not_configured',
  'provider_auth_failed',
  'provider_unreachable',
  'provider_unsupported',
  'generation_failed',
  'invalid_request',
  'bad_response',
  'not_found',
  'unknown',
]);

const OFFLINE_MESSAGE = 'Backend offline — is FastAPI running on :8000?';
const TIMEOUT_MESSAGE = 'Backend timed out — is FastAPI running on :8000?';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMeaning(value: unknown): value is Meaning {
  return (
    isRecord(value) &&
    typeof value.part_of_speech === 'string' &&
    typeof value.definition === 'string' &&
    typeof value.source === 'string'
  );
}

function isExample(value: unknown): value is Example {
  return (
    isRecord(value) &&
    typeof value.sentence === 'string' &&
    value.sentence.trim().length > 0 &&
    typeof value.translation === 'string' &&
    value.translation.trim().length > 0 &&
    (value.label === undefined || typeof value.label === 'string') &&
    (value.tense === undefined || typeof value.tense === 'string')
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isVerbForm(value: unknown): value is VerbForm {
  return (
    isRecord(value) &&
    typeof value.label === 'string' && value.label.trim().length > 0 &&
    typeof value.form === 'string' && value.form.trim().length > 0
  );
}

function isWordEntry(value: unknown): value is WordEntry {
  return (
    isRecord(value) &&
    typeof value.part_of_speech === 'string' &&
    typeof value.cefr === 'string' &&
    typeof value.mood === 'string' &&
    typeof value.transitivity === 'string' &&
    typeof value.register === 'string' &&
    typeof value.definition === 'string' &&
    isStringArray(value.equivalents) &&
    isStringArray(value.conjugation) &&
    (value.verb_forms === undefined ||
      (Array.isArray(value.verb_forms) && value.verb_forms.every(isVerbForm))) &&
    isStringArray(value.collocations) &&
    isStringArray(value.synonyms)
  );
}

/** Runtime guard used both for backend responses and cached values. */
export function isLookupResult(value: unknown): value is LookupResult {
  if (!isRecord(value)) return false;
  if (typeof value.word !== 'string' || value.word.length === 0) return false;
  if (typeof value.language !== 'string') return false;
  if (!Array.isArray(value.meanings) || !value.meanings.every(isMeaning)) return false;
  if (!Array.isArray(value.examples) || value.examples.length === 0) return false;
  if (!value.examples.every(isExample)) return false;
  if (
    value.lemma !== undefined &&
    value.lemma !== null &&
    typeof value.lemma !== 'string'
  ) {
    return false;
  }
  if (
    value.sense_summary !== undefined &&
    value.sense_summary !== null &&
    typeof value.sense_summary !== 'string'
  ) {
    return false;
  }
  if (value.lexical !== undefined && value.lexical !== null) {
    const lexical = value.lexical;
    if (!isRecord(lexical) ||
      typeof lexical.lemma !== 'string' || typeof lexical.unit !== 'string' ||
      typeof lexical.partOfSpeech !== 'string' || typeof lexical.definition !== 'string' ||
      !isStringArray(lexical.equivalents) ||
      !['word', 'selected_phrase', 'fixed_expression', 'separable_verb'].includes(String(lexical.unitKind)) ||
      !['dictionary-grounded', 'ai-generated'].includes(String(lexical.provenance)) ||
      (lexical.candidateId !== null && typeof lexical.candidateId !== 'string')) return false;
  }
  if (value.senseNote !== undefined && typeof value.senseNote !== 'string') return false;
  if (value.senseId !== undefined && typeof value.senseId !== 'string') return false;
  if (
    value.entry !== undefined &&
    value.entry !== null &&
    !isWordEntry(value.entry)
  ) {
    return false;
  }
  return true;
}

/**
 * Turns a user-entered base URL into a clean origin/path without a trailing
 * slash. Missing schemes default to http:// (handy for "localhost:8000").
 */
export function normalizeBaseUrl(raw: string): string {
  let value = raw.trim();
  if (!value) return '';

  const hasHttpScheme = /^https?:\/\//i.test(value);
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(value);
  const hasHostPort = /^[^/:]+:\d+(?:[\/?#]|$)/.test(value);
  if ((hasScheme && !hasHttpScheme && !hasHostPort) || (/^https?:/i.test(value) && !hasHttpScheme)) {
    return '';
  }
  if (!hasHttpScheme) value = `http://${value}`;

  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return '';
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function isValidBackendUrl(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    const normalized = normalizeBaseUrl(raw);
    const url = new URL(normalized);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function toErrorCode(value: unknown): BackendErrorCode | null {
  return typeof value === 'string' && KNOWN_ERROR_CODES.has(value)
    ? (value as BackendErrorCode)
    : null;
}

function readDetail(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  const detail = payload.detail;
  if (isRecord(detail)) return detail;
  if (typeof detail === 'string') return { message: detail };
  if (Array.isArray(detail)) {
    const first = detail[0];
    if (isRecord(first) && typeof first.msg === 'string') {
      return { code: 'invalid_request', message: first.msg };
    }
  }
  if (typeof payload.message === 'string') return { message: payload.message };
  return null;
}

function parseRetryAfter(response: Response): number | undefined {
  const header = response.headers.get('Retry-After');
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function mapHttpError(response: Response, payload: unknown): LookupErrorPayload {
  const status = response.status;
  const detail = readDetail(payload);
  const detailCode = toErrorCode(detail?.code);
  const detailMessage =
    typeof detail?.message === 'string' && detail.message.trim().length > 0
      ? detail.message.trim()
      : undefined;

  let code: BackendErrorCode;
  let fallbackMessage: string;

  if (status === 429) {
    code = 'rate_limited';
    fallbackMessage = 'Groq rate limit reached. Wait a moment and try again.';
  } else if (status === 422) {
    code = 'invalid_request';
    fallbackMessage = 'The lookup request was not valid.';
  } else if (status === 404) {
    code = 'not_found';
    fallbackMessage = 'Backend endpoint not found — check the API base URL in settings.';
  } else if (detailCode) {
    code = detailCode;
    fallbackMessage = 'The lookup could not be completed. Please try again.';
  } else {
    code = 'unknown';
    fallbackMessage = `Backend error (${status}). Please try again.`;
  }

  // A specific backend code is more useful than the HTTP-status default.
  if (detailCode && !['rate_limited', 'invalid_request', 'not_found'].includes(detailCode)) {
    code = detailCode;
  }

  return {
    code,
    message: detailMessage ?? fallbackMessage,
    status,
    retryAfterSeconds: parseRetryAfter(response),
  };
}

function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'TimeoutError'
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
): Promise<ApiResult<Response>> {
  try {
    // The signal also covers reading the body, not only the headers.
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetch(url, { ...init, signal, cache: 'no-store' });
    return { ok: true, data: response };
  } catch (error) {
    const timedOut = isTimeoutError(error);
    return {
      ok: false,
      error: timedOut
        ? { code: 'timeout', message: TIMEOUT_MESSAGE }
        : { code: 'backend_offline', message: OFFLINE_MESSAGE },
    };
  }
}

async function readJson(response: Response): Promise<ApiResult<unknown>> {
  try {
    return {ok: true, data: (await response.json()) as unknown};
  } catch (error) {
    if (isTimeoutError(error)) {
      return {ok: false, error: {code: 'timeout', message: TIMEOUT_MESSAGE}};
    }
    return {ok: true, data: null};
  }
}

/** POST /lookup — the only network call made by the background worker. */
export async function lookupWord(
  apiBaseUrl: string,
  payload: LookupRequestPayload,
): Promise<ApiResult<LookupResult>> {
  const baseUrl = normalizeBaseUrl(apiBaseUrl.trim() || DEFAULT_BASE_URL);
  if (!baseUrl) return {ok: false, error: {code: 'invalid_request', message: 'Invalid backend URL. Check settings.'}};
  const body: Record<string, unknown> = {
    word: payload.word,
    sentence: payload.sentence,
    context: payload.context,
    target_lang: payload.target_lang,
  };
  if (payload.exampleCount !== undefined) body.example_count = payload.exampleCount;
  const responseResult = await fetchWithTimeout(`${baseUrl}/lookup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!responseResult.ok) return responseResult;

  const response = responseResult.data;
  const payloadResult = await readJson(response);
  if (!payloadResult.ok) return payloadResult;
  const payloadJson = payloadResult.data;

  if (!response.ok) {
    return { ok: false, error: mapHttpError(response, payloadJson) };
  }

  if (!isLookupResult(payloadJson)) {
    return {
      ok: false,
      error: {
        code: 'bad_response',
        message: 'The backend returned an unexpected response.',
        status: response.status,
      },
    };
  }

  return { ok: true, data: payloadJson };
}

/** GET /health — used by the popup's "Test connection" button. */
export async function checkHealth(apiBaseUrl: string): Promise<TestConnectionResponse> {
  const baseUrl = normalizeBaseUrl(apiBaseUrl.trim() || DEFAULT_BASE_URL);
  if (!baseUrl) return {ok: false, error: {code: 'invalid_request', message: 'Invalid backend URL. Check settings.'}};
  const responseResult = await fetchWithTimeout(`${baseUrl}/health`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (!responseResult.ok) return responseResult;

  const response = responseResult.data;
  const payloadResult = await readJson(response);
  if (!payloadResult.ok) return payloadResult;
  const payloadJson = payloadResult.data;

  if (!response.ok) {
    return { ok: false, error: mapHttpError(response, payloadJson) };
  }

  if (!isRecord(payloadJson) || typeof payloadJson.status !== 'string') {
    return {
      ok: false,
      error: {
        code: 'bad_response',
        message: 'The backend returned an unexpected health response.',
        status: response.status,
      },
    };
  }

  return {
    ok: true,
    status: payloadJson.status,
    groq_configured:
      typeof payloadJson.groq_configured === 'boolean'
        ? payloadJson.groq_configured
        : undefined,
    model: typeof payloadJson.model === 'string' ? payloadJson.model : undefined,
  };
}
