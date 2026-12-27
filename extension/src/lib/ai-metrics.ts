interface TimingSummary {
  count: number;
  totalMs: number;
  maxMs: number;
  p95Ms: number;
}

export interface AIUsageMetric {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

interface AIRequestMetric {
  queueWaitMs?: number;
  providerLatencyMs?: number;
  totalLatencyMs?: number;
  timeToFirstUsefulMeaningMs?: number;
  usage?: Partial<AIUsageMetric>;
  retries?: number;
  truncated?: boolean;
  schemaFailure?: boolean;
}

interface AIMetricsSnapshot {
  requestCount: number;
  providerRequestCount: number;
  cacheHits: number;
  cacheMisses: number;
  cacheMemoryHits: number;
  cachePersistentHits: number;
  queueWait: TimingSummary;
  providerLatency: TimingSummary;
  totalLatency: TimingSummary;
  timeToFirstUsefulMeaning: TimingSummary;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  totalTokens: number;
  retries: number;
  truncations: number;
  schemaFailures: number;
  semanticEvalScore: number | null;
  analyticsEnabled: boolean;
}

interface MutableTiming {
  count: number;
  totalMs: number;
  maxMs: number;
  // Timing samples contain no prompts, page text, or credentials. The bound
  // keeps diagnostics small while allowing a useful p95 estimate.
  samples: number[];
}

function emptyTiming(): MutableTiming {
  return { count: 0, totalMs: 0, maxMs: 0, samples: [] };
}

function timingSummary(timing: MutableTiming): TimingSummary {
  if (timing.count === 0) return { count: 0, totalMs: 0, maxMs: 0, p95Ms: 0 };
  const sorted = [...timing.samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    count: timing.count,
    totalMs: timing.totalMs,
    maxMs: timing.maxMs,
    p95Ms: sorted[index] ?? timing.maxMs,
  };
}

/**
 * Process-local, aggregate diagnostics. It deliberately has no network or
 * storage dependency; exporting is left to an explicit analytics-enabled
 * caller, and no raw request payload is retained.
 */
class AIMetrics {
  private requestCount = 0;
  private providerRequestCount = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private cacheMemoryHits = 0;
  private cachePersistentHits = 0;
  private queueWait = emptyTiming();
  private providerLatency = emptyTiming();
  private totalLatency = emptyTiming();
  private timeToFirstUsefulMeaning = emptyTiming();
  private promptTokens = 0;
  private completionTokens = 0;
  private reasoningTokens = 0;
  private cachedTokens = 0;
  private totalTokens = 0;
  private retries = 0;
  private truncations = 0;
  private schemaFailures = 0;
  private semanticEvalTotal = 0;
  private semanticEvalCount = 0;
  private analyticsEnabled = false;

  private addTiming(timing: MutableTiming, value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    timing.count += 1;
    timing.totalMs += value;
    timing.maxMs = Math.max(timing.maxMs, value);
    timing.samples.push(value);
    if (timing.samples.length > 200) timing.samples.shift();
  }

  setAnalyticsEnabled(enabled: boolean): void {
    this.analyticsEnabled = enabled;
  }

  recordProviderRequest(): void {
    this.providerRequestCount += 1;
  }

  recordRequest(metric: AIRequestMetric = {}): void {
    this.requestCount += 1;
    if (metric.queueWaitMs !== undefined) this.addTiming(this.queueWait, metric.queueWaitMs);
    if (metric.providerLatencyMs !== undefined) {
      this.addTiming(this.providerLatency, metric.providerLatencyMs);
    }
    if (metric.totalLatencyMs !== undefined) {
      this.addTiming(this.totalLatency, metric.totalLatencyMs);
    }
    if (metric.timeToFirstUsefulMeaningMs !== undefined) {
      this.addTiming(this.timeToFirstUsefulMeaning, metric.timeToFirstUsefulMeaningMs);
    }
    if (metric.usage) {
      this.promptTokens += metric.usage.promptTokens ?? 0;
      this.completionTokens += metric.usage.completionTokens ?? 0;
      this.reasoningTokens += metric.usage.reasoningTokens ?? 0;
      this.cachedTokens += metric.usage.cachedTokens ?? 0;
      this.totalTokens += metric.usage.totalTokens ?? 0;
    }
    this.retries += metric.retries ?? 0;
    if (metric.truncated) this.truncations += 1;
    if (metric.schemaFailure) this.schemaFailures += 1;
  }

  recordSchemaFailure(): void {
    this.schemaFailures += 1;
  }

  recordTruncation(): void {
    this.truncations += 1;
  }

  recordCacheAccess(layer: 'memory' | 'persistent', hit: boolean): void {
    if (hit) {
      this.cacheHits += 1;
      if (layer === 'memory') this.cacheMemoryHits += 1;
      else this.cachePersistentHits += 1;
    } else {
      this.cacheMisses += 1;
    }
  }

  recordTimeToFirstUsefulMeaning(milliseconds: number): void {
    if (Number.isFinite(milliseconds) && milliseconds >= 0) {
      this.addTiming(this.timeToFirstUsefulMeaning, milliseconds);
    }
  }

  recordSemanticEvalScore(score: number): void {
    if (!Number.isFinite(score)) return;
    this.semanticEvalTotal += score;
    this.semanticEvalCount += 1;
  }

  snapshot(): AIMetricsSnapshot {
    return {
      requestCount: this.requestCount,
      providerRequestCount: this.providerRequestCount,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      cacheMemoryHits: this.cacheMemoryHits,
      cachePersistentHits: this.cachePersistentHits,
      queueWait: timingSummary(this.queueWait),
      providerLatency: timingSummary(this.providerLatency),
      totalLatency: timingSummary(this.totalLatency),
      timeToFirstUsefulMeaning: timingSummary(this.timeToFirstUsefulMeaning),
      promptTokens: this.promptTokens,
      completionTokens: this.completionTokens,
      reasoningTokens: this.reasoningTokens,
      cachedTokens: this.cachedTokens,
      totalTokens: this.totalTokens,
      retries: this.retries,
      truncations: this.truncations,
      schemaFailures: this.schemaFailures,
      semanticEvalScore: this.semanticEvalCount
        ? this.semanticEvalTotal / this.semanticEvalCount
        : null,
      analyticsEnabled: this.analyticsEnabled,
    };
  }

  /** No remote telemetry is performed by this class. */
  exportIfAnalyticsEnabled(): AIMetricsSnapshot | null {
    return this.analyticsEnabled ? this.snapshot() : null;
  }

  reset(): void {
    this.requestCount = 0;
    this.providerRequestCount = 0;
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this.cacheMemoryHits = 0;
    this.cachePersistentHits = 0;
    this.queueWait = emptyTiming();
    this.providerLatency = emptyTiming();
    this.totalLatency = emptyTiming();
    this.timeToFirstUsefulMeaning = emptyTiming();
    this.promptTokens = 0;
    this.completionTokens = 0;
    this.reasoningTokens = 0;
    this.cachedTokens = 0;
    this.totalTokens = 0;
    this.retries = 0;
    this.truncations = 0;
    this.schemaFailures = 0;
    this.semanticEvalTotal = 0;
    this.semanticEvalCount = 0;
  }
}

export const aiMetrics = new AIMetrics();
