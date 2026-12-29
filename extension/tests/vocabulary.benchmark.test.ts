import { it } from 'vitest'
import { getLocalDatabase, type WordRow } from '../src/lib/local-database'
import { listDueWordsPage, searchWords } from '../src/lib/vocab-storage'
import { compareDueWords } from '../src/lib/word-aggregate'

it('benchmarks synthetic vocabulary queries', async () => {
  const table = getLocalDatabase().words
  for (const size of [1_000, 10_000, 50_000]) {
    await table.clear()
    const now = Date.now()
    const rows: WordRow[] = Array.from({ length: size }, (_, i) => ({
      id: `bench-${i}`, identityKey: `bench-${i}`,
      term: i % 100 === 0 ? `needle-${i}` : `word-${i}`, translation: `translation-${i}`,
      partOfSpeech: 'noun', example: '', status: i % 3 === 0 ? 'learning' : 'new',
      strength: i % 100, dueInDays: i % 2, lapses: 0, source: 'benchmark', tags: [],
      createdAt: i, updatedAt: i, dueAtMs: i % 2 === 0 ? now - 1_000 : now + 86_400_000,
      dueFlag: i % 2 === 0 ? 1 : 0,
    }))
    await table.bulkPut(rows)
    const cases = [
      ['substring', async () => (await table.toArray()).filter((row) => row.term.includes('needle')).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)), () => searchWords({ query: 'needle', pageSize: 50 })],
      ['status', async () => (await table.where('status').equals('learning').toArray()).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)), () => searchWords({ status: 'learning', pageSize: 50 })],
      ['due', async () => (await table.where('dueAtMs').belowOrEqual(Date.now()).toArray()).sort(compareDueWords), () => listDueWordsPage(50)],
    ] as const
    for (const [name, baseline, current] of cases) {
      for (const [variant, run] of [['baseline', baseline], ['current', current]] as const) {
        const samples: number[] = []
        for (let i = 0; i < 5; i += 1) {
          const start = performance.now()
          await run()
          samples.push(performance.now() - start)
        }
        samples.sort((a, b) => a - b)
        console.log(`VOCAB_BENCH size=${size} case=${name} variant=${variant} p50=${samples[2].toFixed(1)} p95=${samples[4].toFixed(1)}`)
      }
    }
  }
}, 120_000)
