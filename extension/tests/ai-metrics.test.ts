import { beforeEach, describe, expect, it } from 'vitest';
import { aiMetrics } from '../src/lib/ai-metrics';

beforeEach(() => aiMetrics.reset());

describe('aggregate AI diagnostics', () => {
  it('keeps task and story outcomes as counts without retaining content', () => {
    aiMetrics.recordProviderRequest('story');
    aiMetrics.recordRequest({
      task: 'story', success: true, totalLatencyMs: 120,
      usage: { promptTokens: 20, completionTokens: 30, cachedTokens: 5 }, usageReported: true,
    });
    aiMetrics.recordStoryGenerated(8, 7);
    aiMetrics.recordStoryExerciseValidation(true);
    aiMetrics.recordStoryExerciseSubmission();
    aiMetrics.recordStoryRegeneration();

    const snapshot = aiMetrics.snapshot();
    expect(snapshot.tasks.story).toMatchObject({
      providerRequests: 1, completed: 1, failed: 0, usageReports: 1,
      promptTokens: 20, completionTokens: 30, cachedTokens: 5,
      latency: { medianMs: 120, p95Ms: 120 },
    });
    expect(snapshot.story).toEqual({
      generated: 1, targetWords: 8, coveredWords: 7,
      exerciseValidations: 1, exerciseValidationFailures: 0,
      exerciseSubmissions: 1, regenerations: 1,
    });
    expect(JSON.stringify(snapshot)).not.toContain('sentence');
  });

  it('rejects malformed or oversized dashboard events', () => {
    expect(aiMetrics.applyRemoteEvent({ kind: 'request', metric: {
      task: 'story', success: true, usage: { promptTokens: 1_000_001 },
    } })).toBe(false);
    expect(aiMetrics.applyRemoteEvent({ kind: 'storyGenerated', targetWords: 4, coveredWords: 5 })).toBe(false);
    expect(aiMetrics.applyRemoteEvent({ kind: 'providerRequest', task: 'unknown' })).toBe(false);
    expect(aiMetrics.snapshot().providerRequestCount).toBe(0);
    expect(aiMetrics.applyRemoteEvent({ kind: 'providerRequest', task: 'feedback' })).toBe(true);
    expect(aiMetrics.snapshot().tasks.feedback.providerRequests).toBe(1);
  });
});
