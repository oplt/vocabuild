import type { UnifiedSettings } from './settings-repository';

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
export const AI_CONTRACT_VERSION = 'ai-contract-v2';

export type AIConfigErrorCode = 'provider_unsupported' | 'not_configured' | 'invalid_model' | 'invalid_endpoint';

/** A configuration error that is safe to show without exposing credentials. */
export class AIConfigError extends Error {
  constructor(
    public readonly code: AIConfigErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AIConfigError';
  }
}

export interface AIProviderConfig {
  provider: 'groq' | 'openai' | 'local';
  model: string;
  apiKey: string;
  baseUrl: string;
  capabilities: {
    structuredJson: 'schema' | 'object' | 'none';
    streaming: false;
    reasoning: boolean;
    tokenLimitParameter: 'max_completion_tokens' | 'max_tokens';
  };
}

export type AIProviderSettings = Pick<
  UnifiedSettings,
  'aiProvider' | 'aiModel' | 'groqApiKey' | 'providerApiKey'
> & { providerBaseUrl?: string; localApiKey?: string };

function normalizedEndpoint(raw: string, provider: AIProviderConfig['provider']): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AIConfigError('invalid_endpoint', 'The provider URL is invalid.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.host || url.username || url.password || url.search || url.hash) {
    throw new AIConfigError('invalid_endpoint', 'The provider URL is invalid.');
  }
  if (provider !== 'local' && url.protocol !== 'https:') {
    throw new AIConfigError('invalid_endpoint', 'Hosted provider URLs must use HTTPS.');
  }
  if (provider === 'local' && !/^(?:localhost|127\.0\.0\.1|\[::1\]|10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-z0-9.-]+\.local)$/iu.test(url.hostname)) {
    throw new AIConfigError('invalid_endpoint', 'Local provider URL must use a local network address.');
  }
  return url.href.replace(/\/$/u, '');
}

export function resolveAIProviderConfig(
  settings: AIProviderSettings,
  options: { requireApiKey?: boolean } = {},
): AIProviderConfig {
  if (settings.aiProvider !== 'groq' && settings.aiProvider !== 'openai' && settings.aiProvider !== 'local') {
    throw new AIConfigError(
      'provider_unsupported',
      `The selected AI provider (${settings.aiProvider}) is not implemented.`,
    );
  }

  const provider = settings.aiProvider as AIProviderConfig['provider'];
  const apiKey = (provider === 'groq'
    ? settings.groqApiKey
    : provider === 'local'
      ? settings.localApiKey ?? ''
      : settings.providerApiKey).trim();
  if (provider !== 'local' && !apiKey && options.requireApiKey !== false) {
    throw new AIConfigError(
      'not_configured',
      'No provider API key saved. Enter your key in settings and try again.',
    );
  }

  const model = settings.aiModel.trim();
  if (
    !model ||
    model.length > 200 ||
    /[\s\u0000-\u001f\u007f]/u.test(model)
  ) {
    throw new AIConfigError('invalid_model', 'The selected model identifier is invalid.');
  }

  const defaults = { groq: GROQ_BASE_URL, openai: OPENAI_BASE_URL, local: LOCAL_BASE_URL };
  const baseUrl = normalizedEndpoint(settings.providerBaseUrl || defaults[provider], provider);
  const reasoning = provider === 'groq' && model.startsWith('openai/gpt-oss');
  return {
    provider,
    model,
    apiKey,
    baseUrl,
    capabilities: {
      structuredJson: provider === 'local' ? 'none' : (reasoning || provider === 'openai' ? 'schema' : 'object'),
      streaming: false,
      reasoning,
      tokenLimitParameter: provider === 'groq' || provider === 'openai' ? 'max_completion_tokens' : 'max_tokens',
    },
  };
}

/** Durable identity for generation caches; deliberately excludes credentials. */
export function providerCacheIdentity(config: AIProviderConfig): string {
  return JSON.stringify([AI_CONTRACT_VERSION, config.provider, config.baseUrl, config.model, config.capabilities]);
}

/** Authentication errors are safe to display and never include the key or response body. */
export function providerAuthenticationMessage(config: AIProviderConfig, status: number): string {
  if (config.provider === 'local') {
    if (status === 403) {
      return 'Local endpoint denied this request (HTTP 403). For Ollama, allow the extension origin with OLLAMA_ORIGINS.';
    }
    return config.apiKey
      ? 'Local endpoint denied access. Check its configured key or proxy permissions.'
      : 'Local endpoint denied access without a key. Check its authentication or proxy settings.';
  }
  return config.provider === 'groq'
    ? 'Groq denied access. Check its API key and permissions.'
    : 'Hosted provider denied access. Check its API key and permissions.';
}

/**
 * Retry-After is returned in seconds, as defined by HTTP. HTTP dates are
 * converted relative to `now`; malformed and negative values are ignored.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  if (/^[+-]?(?:\d+(?:\.\d+)?)$/u.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
  }

  const date = Date.parse(trimmed);
  if (!Number.isFinite(date)) return undefined;
  return Math.max(0, (date - now) / 1000);
}

/** NFC + outer whitespace normalization preserves case, punctuation and internal spacing. */
export function normalizeFeedbackSentence(sentence: string): string {
  return sentence.normalize('NFC').trim();
}

export function exampleCountForMode(fastMode: boolean): 2 | 5 {
  return fastMode ? 2 : 5;
}
