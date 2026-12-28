import { aiMetrics, type AITask, type AIUsageMetric } from './ai-metrics';
import { AI_CONTRACT_VERSION, parseRetryAfter, providerAuthenticationMessage, providerCacheIdentity, type AIProviderConfig } from './ai-policy';
import { routeProviderCompletion } from './provider-router';
import type { BackendErrorCode } from './types';

type AIPriority = 'interactive' | 'background';

export interface AIRequestOptions {
  task: AITask;
  config: AIProviderConfig;
  systemPrompt: string;
  userPayload: unknown;
  schema?: unknown;
  schemaName?: string;
  timeoutMs?: number;
  queueTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxCompletionTokens?: number;
  reasoningEffort?: 'low' | 'medium';
  includeReasoning?: boolean;
  priority?: AIPriority;
  signal?: AbortSignal;
  /** Number of retries after the initial attempt; defaults to one. */
  maxRetries?: number;
  retryServerErrors?: boolean;
  retryDelayMs?: number;
}

export interface AICompletion {
  content: string;
  finishReason?: string;
  refusal?: string;
  usage: AIUsageMetric;
}

export interface AIRequestErrorOptions {
  status?: number;
  retryAfterSeconds?: number;
  truncated?: boolean;
  schemaFailure?: boolean;
}

export class AIRequestError extends Error {
  public readonly status?: number;
  public readonly retryAfterSeconds?: number;
  public readonly truncated: boolean;
  public readonly schemaFailure: boolean;

  constructor(
    public readonly code: BackendErrorCode,
    message: string,
    options: AIRequestErrorOptions = {},
  ) {
    super(message);
    this.name = 'AIRequestError';
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.truncated = options.truncated ?? false;
    this.schemaFailure = options.schemaFailure ?? false;
  }
}

interface QueueJob {
  priority: AIPriority;
  signal?: AbortSignal;
  resolve: (release: () => void) => void;
  reject: (error: AIRequestError) => void;
  cleanup: () => void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
}

function abortError(): AIRequestError {
  return new AIRequestError('unknown', 'AI request was cancelled.');
}

function timeoutError(message = 'AI request timed out. Please try again.'): AIRequestError {
  return new AIRequestError('timeout', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimeoutError(error: unknown): boolean {
  return isRecord(error) && error.name === 'TimeoutError';
}

/** A small priority scheduler. One background slot is reserved for interactive work. */
class PriorityLimiter {
  private active = 0;
  private activeBackground = 0;
  private queue: QueueJob[] = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxBackgroundConcurrent: number,
    private readonly maxQueue: number,
  ) {}

  acquire(
    signal: AbortSignal | undefined,
    priority: AIPriority,
    timeoutMs: number,
  ): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(
        new AIRequestError('generation_failed', 'The AI request queue is full. Please try again.'),
      );
    }

    return new Promise<() => void>((resolve, reject) => {
      const job: QueueJob = {
        priority,
        signal,
        resolve,
        reject,
        cleanup: () => undefined,
      };
      const remove = () => {
        const index = this.queue.indexOf(job);
        if (index >= 0) this.queue.splice(index, 1);
        job.cleanup();
      };
      job.cleanup = () => {
        if (job.timer !== undefined) clearTimeout(job.timer);
        if (signal && job.onAbort) signal.removeEventListener('abort', job.onAbort);
      };
      job.onAbort = () => {
        remove();
        reject(abortError());
      };
      signal?.addEventListener('abort', job.onAbort, { once: true });
      if (Number.isFinite(timeoutMs) && timeoutMs >= 0) {
        job.timer = setTimeout(() => {
          remove();
          reject(timeoutError('AI request queue deadline exceeded. Please try again.'));
        }, timeoutMs);
      }
      this.queue.push(job);
      this.drain();
    });
  }

  private drain(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      // Interactive work always wins over queued background work. Background
      // work additionally cannot occupy the reserved interactive slot.
      let index = this.queue.findIndex((job) => job.priority === 'interactive');
      if (index < 0 && this.activeBackground < this.maxBackgroundConcurrent) {
        index = this.queue.findIndex((job) => job.priority === 'background');
      }
      if (index < 0) return;
      const [job] = this.queue.splice(index, 1);
      if (!job) return;
      job.cleanup();
      this.active += 1;
      if (job.priority === 'background') this.activeBackground += 1;
      let released = false;
      job.resolve(() => {
        if (released) return;
        released = true;
        this.active -= 1;
        if (job.priority === 'background') this.activeBackground -= 1;
        this.drain();
      });
    }
  }
}

interface Flight {
  key: string;
  task: AITask;
  controller: AbortController;
  promise: Promise<AICompletion>;
  consumers: number;
  settled: boolean;
  trace: {
    queueWaitMs: number;
    providerLatencyMs: number;
    retries: number;
    usage?: AIUsageMetric;
    usageReported: boolean;
    truncated: boolean;
    schemaFailure: boolean;
  };
}

function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function flightKey(options: AIRequestOptions): string {
  return stableStringify({
    contract: AI_CONTRACT_VERSION,
    task: options.task,
    provider: providerCacheIdentity(options.config),
    credentialScope: credentialScopeId(options.config.apiKey),
    systemPrompt: options.systemPrompt,
    userPayload: options.userPayload,
    schema: options.schema,
    schemaName: options.schemaName,
    maxCompletionTokens: options.maxCompletionTokens,
    reasoningEffort: options.reasoningEffort,
    includeReasoning: options.includeReasoning,
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
  });
}

const credentialScopes = new Map<string, string>();

function credentialScopeId(apiKey: string): string {
  if (!apiKey) return 'no-credential';
  let scope = credentialScopes.get(apiKey);
  if (!scope) {
    scope = crypto.randomUUID();
    credentialScopes.set(apiKey, scope);
  }
  return scope;
}

function readNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readUsage(data: unknown): AIUsageMetric {
  const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {};
  const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const completionDetails = isRecord(usage.completion_tokens_details)
    ? usage.completion_tokens_details
    : {};
  return {
    promptTokens: readNonNegative(usage.prompt_tokens) ?? 0,
    completionTokens: readNonNegative(usage.completion_tokens) ?? 0,
    reasoningTokens:
      readNonNegative(completionDetails.reasoning_tokens) ??
      readNonNegative(usage.reasoning_tokens) ??
      0,
    cachedTokens:
      readNonNegative(promptDetails.cached_tokens) ?? readNonNegative(usage.cached_tokens) ?? 0,
    totalTokens: readNonNegative(usage.total_tokens) ?? 0,
  };
}

function mapHttpError(response: Response, config: AIProviderConfig): AIRequestError {
  const retryAfterSeconds = parseRetryAfter(response.headers?.get('Retry-After'));
  if (response.status === 401 || response.status === 403) {
    return new AIRequestError(config.provider === 'groq' ? 'groq_auth_failed' : 'provider_auth_failed', providerAuthenticationMessage(config, response.status), {
      status: response.status,
    });
  }
  if (response.status === 429) {
    return new AIRequestError('rate_limited', 'Provider rate limit reached. Wait and try again.', {
      status: response.status,
      retryAfterSeconds,
    });
  }
  if (response.status === 404) {
    return new AIRequestError(
      'generation_failed',
      'The selected model or route was not found. Check the model setting.',
      { status: response.status },
    );
  }
  return new AIRequestError(response.status >= 500 ? 'provider_unreachable' : 'generation_failed', `Provider returned HTTP ${response.status}.`, {
    status: response.status,
    retryAfterSeconds,
  });
}

function mapCaughtError(error: unknown, signal: AbortSignal, provider: AIProviderConfig['provider']): AIRequestError {
  if (error instanceof AIRequestError) return error;
  if (isTimeoutError(error) || (signal.aborted && isRecord(signal.reason) && signal.reason.name === 'TimeoutError')) {
    return timeoutError();
  }
  if (signal.aborted) return abortError();
  return new AIRequestError(
    provider === 'groq' ? 'groq_unreachable' : 'provider_unreachable',
    provider === 'local'
      ? 'Could not reach the local endpoint. For Ollama, check that it is running and allows the extension origin in OLLAMA_ORIGINS.'
      : 'Could not reach the provider. Check your connection.',
  );
}

function combineSignals(internal: AbortSignal, timeout: AbortSignal): AbortSignal {
  if (internal.aborted) return internal;
  const any = (AbortSignal as unknown as {
    any?: (signals: AbortSignal[]) => AbortSignal;
  }).any;
  if (any) return any.call(AbortSignal, [internal, timeout]);
  const controller = new AbortController();
  internal.addEventListener('abort', () => controller.abort(internal.reason), { once: true });
  timeout.addEventListener('abort', () => controller.abort(timeout.reason), { once: true });
  if (timeout.aborted) controller.abort(timeout.reason);
  return controller.signal;
}

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (milliseconds <= 0) {
    return signal.aborted ? Promise.reject(abortError()) : Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class AIClient {
  private readonly limiter: PriorityLimiter;
  private readonly flights = new Map<string, Flight>();

  constructor(
    limits: { maxConcurrent?: number; maxBackgroundConcurrent?: number; maxQueue?: number } = {},
  ) {
    this.limiter = new PriorityLimiter(
      limits.maxConcurrent ?? 2,
      limits.maxBackgroundConcurrent ?? 1,
      limits.maxQueue ?? 32,
    );
  }

  request(options: AIRequestOptions): Promise<AICompletion> {
    const key = flightKey(options);
    const existing = this.flights.get(key);
    if (existing && !existing.controller.signal.aborted) {
      existing.consumers += 1;
      return this.waitForFlight(existing, options.signal, false);
    }

    const controller = new AbortController();
    const started = Date.now();
    const flight = {
      key,
      task: options.task,
      controller,
      consumers: 1,
      settled: false,
      trace: {
        queueWaitMs: 0,
        providerLatencyMs: 0,
        retries: 0,
        usageReported: false,
        truncated: false,
        schemaFailure: false,
      },
    } as Flight;
    flight.promise = this.executeFlight(options, controller.signal, flight.trace)
      .then(
        (result) => {
          this.recordFlightMetrics(flight, true, Date.now() - started);
          return result;
        },
        (error: unknown) => {
          if (error instanceof AIRequestError) {
            if (error.truncated) flight.trace.truncated = true;
            if (error.schemaFailure) flight.trace.schemaFailure = true;
          }
          this.recordFlightMetrics(flight, false, Date.now() - started);
          throw error;
        },
      ).finally(() => {
        flight.settled = true;
        if (this.flights.get(key) === flight) this.flights.delete(key);
      });
    this.flights.set(key, flight);
    return this.waitForFlight(flight, options.signal, true);
  }

  private async waitForFlight(
    flight: Flight,
    signal: AbortSignal | undefined,
    owner: boolean,
  ): Promise<AICompletion> {
    const started = Date.now();
    try {
      const result = await this.waitWithCancellation(flight, signal);
      if (!owner) aiMetrics.recordRequest({ totalLatencyMs: Date.now() - started });
      return result;
    } catch (error) {
      if (!owner) aiMetrics.recordRequest({ totalLatencyMs: Date.now() - started });
      throw error;
    }
  }

  private recordFlightMetrics(flight: Flight, success: boolean, totalLatencyMs: number): void {
    aiMetrics.recordRequest({
      task: flight.task,
      success,
      queueWaitMs: flight.trace.queueWaitMs,
      providerLatencyMs: flight.trace.providerLatencyMs,
      totalLatencyMs,
      usage: flight.trace.usage,
      usageReported: flight.trace.usageReported,
      retries: flight.trace.retries,
      truncated: flight.trace.truncated,
      schemaFailure: flight.trace.schemaFailure,
    });
  }

  private waitWithCancellation(
    flight: Flight,
    signal: AbortSignal | undefined,
  ): Promise<AICompletion> {
    return new Promise<AICompletion>((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', onAbort);
        flight.consumers = Math.max(0, flight.consumers - 1);
        if (flight.consumers === 0 && !flight.settled) {
          flight.controller.abort(abortError());
        }
      };
      const onAbort = () => {
        finish();
        reject(abortError());
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      flight.promise.then(
        (value) => {
          if (done) return;
          flight.settled = true;
          finish();
          resolve(value);
        },
        (error: unknown) => {
          if (done) return;
          flight.settled = true;
          finish();
          reject(error);
        },
      );
    });
  }

  private async executeFlight(
    options: AIRequestOptions,
    signal: AbortSignal,
    trace: Flight['trace'],
  ): Promise<AICompletion> {
    const started = Date.now();
    const totalTimeoutMs = options.totalTimeoutMs ?? 30_000;
    const deadline = started + totalTimeoutMs;
    const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 1));
    let retries = 0;

    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeoutError('The AI request deadline exceeded.');
      const queueStarted = Date.now();
      let release: () => void;
      try {
        release = await this.limiter.acquire(
          signal,
          options.priority ?? 'interactive',
          Math.min(options.queueTimeoutMs ?? 5_000, remaining),
        );
      } catch (error) {
        throw error instanceof AIRequestError ? error : mapCaughtError(error, signal, options.config.provider);
      }
      trace.queueWaitMs += Date.now() - queueStarted;

      const providerStarted = Date.now();
      aiMetrics.recordProviderRequest(options.task);
      const attempt = await (async (): Promise<{
        response?: Response;
        data?: unknown;
        error?: AIRequestError;
      }> => {
        try {
          const timeoutMs = Math.max(1, Math.min(options.timeoutMs ?? 15_000, remaining));
          const timeoutSignal = AbortSignal.timeout(timeoutMs);
          const response = await routeProviderCompletion(options, combineSignals(signal, timeoutSignal));
          if (!response.ok) return { error: mapHttpError(response, options.config), response };
          const data: unknown = await response.json();
          return { response, data };
        } catch (error) {
          return { error: mapCaughtError(error, signal, options.config.provider) };
        } finally {
          trace.providerLatencyMs += Date.now() - providerStarted;
          release();
        }
      })();

      if (attempt.error) {
        const error = attempt.error;
        const retryableRateLimit = error.code === 'rate_limited';
        // Some OpenAI-compatible providers use HTTP 400 for transient
        // word-lookup failures. Retry only lookup tasks with rate-limit bounds.
        const retryableBadRequest =
          error.status === 400 &&
          (options.task === 'lookup' || options.task === 'lookup_examples');
        const retryableServer =
          options.retryServerErrors === true &&
          error.status !== undefined &&
          error.status >= 500;
        if ((retryableRateLimit || retryableBadRequest || retryableServer) && retries < maxRetries) {
          const retryAfterMs =
            error.retryAfterSeconds === undefined
              ? Math.min((options.retryDelayMs ?? 250) * 2 ** retries, 2_000)
              : error.retryAfterSeconds * 1000;
          if (retryAfterMs + 1_000 < deadline - Date.now()) {
            retries += 1;
            trace.retries += 1;
            await sleep(retryAfterMs, signal);
            continue;
          }
        }
        throw error;
      }

      const data = attempt.data;
      const choices = isRecord(data) && Array.isArray(data.choices) ? data.choices : undefined;
      const first: unknown = choices?.[0];
      const message = isRecord(first) ? first.message : undefined;
      const finishReason = isRecord(first) ? first.finish_reason : undefined;
      const refusal = isRecord(message) ? message.refusal : undefined;
      const content = isRecord(message) ? message.content : undefined;
      if (typeof refusal === 'string' && refusal) {
        throw new AIRequestError('generation_failed', 'Provider refused the request.');
      }
      if (typeof content !== 'string' || !content.trim()) {
        throw new AIRequestError('bad_response', 'Provider returned an empty response.', {
          schemaFailure: true,
        });
      }
      const usage = readUsage(data);
      trace.usage = usage;
      trace.usageReported = isRecord(data) && isRecord(data.usage);
      if (finishReason === 'length') trace.truncated = true;
      return {
        content,
        ...(typeof finishReason === 'string' ? { finishReason } : {}),
        ...(typeof refusal === 'string' ? { refusal } : {}),
        usage,
      };
    }
  }

}

const aiClient = new AIClient();

export function requestAICompletion(options: AIRequestOptions): Promise<AICompletion> {
  return aiClient.request(options);
}
