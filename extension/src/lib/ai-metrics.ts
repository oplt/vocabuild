interface TimingSummary {
  count: number;
  totalMs: number;
  medianMs: number;
  maxMs: number;
  p95Ms: number;
}

export type AITask = 'lookup' | 'lookup_examples' | 'story' | 'story_revision' |
  'story_exercises' | 'feedback' | 'connection' | 'roleplay';

export interface AIUsageMetric {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

export interface AIRequestMetric {
  task?: AITask;
  success?: boolean;
  queueWaitMs?: number;
  providerLatencyMs?: number;
  totalLatencyMs?: number;
  timeToFirstUsefulMeaningMs?: number;
  usage?: Partial<AIUsageMetric>;
  usageReported?: boolean;
  retries?: number;
  truncated?: boolean;
  schemaFailure?: boolean;
}

export interface AITaskSummary {
  providerRequests: number;
  completed: number;
  failed: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  usageReports: number;
  retries: number;
  latency: TimingSummary;
}

type TaskCounters = Omit<AITaskSummary, 'latency'> & { latency: MutableTiming };

export interface StoryOutcomeSummary {
  generated: number;
  targetWords: number;
  coveredWords: number;
  exerciseValidations: number;
  exerciseValidationFailures: number;
  exerciseSubmissions: number;
  regenerations: number;
}

export interface AIMetricsSnapshot {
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
  tasks: Record<AITask, AITaskSummary>;
  story: StoryOutcomeSummary;
}

export type AIMetricEvent =
  | { kind: 'providerRequest'; task: AITask }
  | { kind: 'request'; metric: AIRequestMetric }
  | { kind: 'schemaFailure' }
  | { kind: 'storyGenerated'; targetWords: number; coveredWords: number }
  | { kind: 'storyExerciseValidation'; valid: boolean }
  | { kind: 'storyExerciseSubmission' }
  | { kind: 'storyRegeneration' };

const AI_TASKS: readonly AITask[] = ['lookup', 'lookup_examples', 'story', 'story_revision', 'story_exercises', 'feedback', 'connection', 'roleplay'];

function emptyTasks(): Record<AITask, TaskCounters> {
  return Object.fromEntries(AI_TASKS.map((task) => [task, {
    providerRequests: 0, completed: 0, failed: 0, promptTokens: 0,
    completionTokens: 0, cachedTokens: 0, usageReports: 0, retries: 0,
    latency: emptyTiming(),
  }])) as Record<AITask, TaskCounters>;
}

function emptyStory(): StoryOutcomeSummary {
  return { generated: 0, targetWords: 0, coveredWords: 0, exerciseValidations: 0,
    exerciseValidationFailures: 0, exerciseSubmissions: 0, regenerations: 0 };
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
  if (timing.count === 0) return { count: 0, totalMs: 0, medianMs: 0, maxMs: 0, p95Ms: 0 };
  const sorted = [...timing.samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    count: timing.count,
    totalMs: timing.totalMs,
    medianMs: sorted[Math.ceil(sorted.length * 0.5) - 1] ?? 0,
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
  private forwarder?: (event: AIMetricEvent) => void;
  private tasks = emptyTasks();
  private story = emptyStory();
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

  setForwarder(forwarder: (event: AIMetricEvent) => void): void {
    this.forwarder = forwarder;
  }

  private forward(event: AIMetricEvent): void {
    this.forwarder?.(event);
  }

  recordProviderRequest(task: AITask): void {
    this.providerRequestCount += 1;
    this.tasks[task].providerRequests += 1;
    this.forward({ kind: 'providerRequest', task });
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
    if (metric.task) {
      const task = this.tasks[metric.task];
      if (metric.success) task.completed += 1;
      else task.failed += 1;
      task.promptTokens += metric.usage?.promptTokens ?? 0;
      task.completionTokens += metric.usage?.completionTokens ?? 0;
      task.cachedTokens += metric.usage?.cachedTokens ?? 0;
      if (metric.usageReported) task.usageReports += 1;
      task.retries += metric.retries ?? 0;
      if (metric.totalLatencyMs !== undefined) this.addTiming(task.latency, metric.totalLatencyMs);
    }
    this.forward({ kind: 'request', metric });
  }

  recordSchemaFailure(): void {
    this.schemaFailures += 1;
    this.forward({ kind: 'schemaFailure' });
  }

  recordStoryGenerated(targetWords: number, coveredWords: number): void {
    this.story.generated += 1;
    this.story.targetWords += targetWords;
    this.story.coveredWords += coveredWords;
    this.forward({ kind: 'storyGenerated', targetWords, coveredWords });
  }

  recordStoryExerciseValidation(valid: boolean): void {
    if (valid) this.story.exerciseValidations += 1;
    else this.story.exerciseValidationFailures += 1;
    this.forward({ kind: 'storyExerciseValidation', valid });
  }

  recordStoryExerciseSubmission(): void {
    this.story.exerciseSubmissions += 1;
    this.forward({ kind: 'storyExerciseSubmission' });
  }

  recordStoryRegeneration(): void {
    this.story.regenerations += 1;
    this.forward({ kind: 'storyRegeneration' });
  }

  /** Accept only bounded aggregate events from the extension dashboard. */
  applyRemoteEvent(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    const event = value as Partial<AIMetricEvent>;
    const bounded = (number: unknown) => number === undefined ||
      (typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 1_000_000);
    if (event.kind === 'providerRequest' && AI_TASKS.includes(event.task as AITask)) {
      this.recordProviderRequest(event.task as AITask);
    } else if (event.kind === 'request' && event.metric &&
      AI_TASKS.includes(event.metric.task as AITask) && typeof event.metric.success === 'boolean' &&
      (event.metric.usageReported === undefined || typeof event.metric.usageReported === 'boolean') &&
      (event.metric.truncated === undefined || typeof event.metric.truncated === 'boolean') &&
      (event.metric.schemaFailure === undefined || typeof event.metric.schemaFailure === 'boolean') &&
      [event.metric.queueWaitMs, event.metric.providerLatencyMs, event.metric.totalLatencyMs,
        event.metric.usage?.promptTokens, event.metric.usage?.completionTokens,
        event.metric.usage?.cachedTokens, event.metric.usage?.reasoningTokens,
        event.metric.usage?.totalTokens, event.metric.retries].every(bounded)) {
      this.recordRequest(event.metric);
    } else if (event.kind === 'schemaFailure') {
      this.recordSchemaFailure();
    } else if (event.kind === 'storyGenerated' &&
      Number.isInteger(event.targetWords) && Number.isInteger(event.coveredWords) &&
      (event.targetWords ?? 0) > 0 && (event.targetWords ?? 0) <= 30 &&
      (event.coveredWords ?? 0) >= 0 && (event.coveredWords ?? 0) <= (event.targetWords ?? 0)) {
      this.recordStoryGenerated(event.targetWords!, event.coveredWords!);
    } else if (event.kind === 'storyExerciseValidation' && typeof event.valid === 'boolean') {
      this.recordStoryExerciseValidation(event.valid);
    } else if (event.kind === 'storyExerciseSubmission') {
      this.recordStoryExerciseSubmission();
    } else if (event.kind === 'storyRegeneration') {
      this.recordStoryRegeneration();
    } else return false;
    return true;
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
      tasks: Object.fromEntries(AI_TASKS.map((task) => [task, {
        ...this.tasks[task], latency: timingSummary(this.tasks[task].latency),
      }])) as Record<AITask, AITaskSummary>,
      story: { ...this.story },
    };
  }

  /** No remote telemetry is performed by this class. */
  exportIfAnalyticsEnabled(): AIMetricsSnapshot | null {
    return this.analyticsEnabled ? this.snapshot() : null;
  }

  reset(): void {
    this.tasks = emptyTasks();
    this.story = emptyStory();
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
