import { describe, expect, it, vi } from 'vitest';

import dataset from '../../shared/lookup-evaluation.json';

describe('lookup benchmark', () => {
  it('runs all ten mocked scenarios without leaking denied context', async () => {
    vi.resetModules();
    const { runBenchmark } = await import('../../scripts/benchmark_lookup');

    const report = await runBenchmark({
      dataset,
      providerDelayMs: 0,
      dictionaryDelayMs: 0,
    });

    expect(report.rows.map((row) => row.scenario)).toEqual([
      'cold new word',
      'same word/new context',
      'exact repeat',
      'different sense',
      '20 identical concurrent',
      '20 distinct concurrent',
      'denied-context',
      'offline dictionary',
      'provider 429',
      'worker restart',
    ]);

    const byName = new Map(report.rows.map((row) => [row.scenario, row]));
    expect(report.rows.filter((row) => row.scenario !== 'provider 429' && row.errors > 0)).toEqual([]);
    expect(byName.get('provider 429')?.errors).toBe(1);
    expect(byName.get('exact repeat')?.cacheHits).toBe(1);
    expect(byName.get('20 identical concurrent')?.requests).toBe(1);
    expect(byName.get('20 identical concurrent')?.logicalRequests).toBe(20);
    expect(byName.get('20 distinct concurrent')?.requests).toBe(20);
    expect(byName.get('provider 429')?.requests).toBe(2);
    expect(byName.get('provider 429')?.semanticCorrect).toBe(0);
    expect(report.privacy.deniedContextAbsentFromProvider).toBe(true);
    expect(report.privacy.deniedContextAbsentFromStorage).toBe(true);
    expect(report.privacy.deniedContextAbsentFromMetrics).toBe(true);
  });
});
