import { afterEach, expect, it } from 'vitest'

import { getLocalDatabase, type WordRow } from '../src/lib/local-database'
import { listDueWordsPage, searchWords } from '../src/lib/vocab-storage'

afterEach(async () => {
  await getLocalDatabase().words.clear()
})

it('keeps exact search totals and due cursors across batch boundaries', async () => {
  const now = new Date()
  const rows: WordRow[] = Array.from({ length: 10_002 }, (_, index) => ({
    id: `batch-${String(index).padStart(5, '0')}`,
    identityKey: `batch-${index}`,
    term: index % 5_000 === 0 || index === 10_001 ? `needle-${index}` : `word-${index}`,
    translation: 'translation',
    partOfSpeech: 'noun', example: '', status: index === 10_001 ? 'learning' : 'new',
    strength: 0, dueInDays: 0, lapses: 0, source: 'Test', tags: [],
    createdAt: index, updatedAt: index,
    dueAtMs: index === 10_000 ? now.getTime() + 1_000 : now.getTime() - 1_000,
    dueFlag: index === 10_000 ? 0 : 1,
  }))
  await getLocalDatabase().words.bulkPut(rows)

  const firstSearch = await searchWords({ query: 'needle', pageSize: 2 })
  const secondSearch = await searchWords({ query: 'needle', page: 1, pageSize: 2 })
  expect(firstSearch.total).toBe(4)
  expect(firstSearch.words.map((word) => word.id)).toEqual(['batch-10001', 'batch-10000'])
  expect(secondSearch.words.map((word) => word.id)).toEqual(['batch-05000', 'batch-00000'])
  expect((await searchWords({ status: 'learning' })).words.map((word) => word.id)).toEqual(['batch-10001'])

  const firstDue = await listDueWordsPage(2, undefined, now)
  const secondDue = await listDueWordsPage(2, firstDue.nextCursor, now)
  expect(firstDue.total).toBe(10_001)
  expect(firstDue.words.map((word) => word.id)).toEqual(['batch-10001', 'batch-09999'])
  expect(secondDue.words.map((word) => word.id)).toEqual(['batch-09998', 'batch-09997'])
})

it('supports status cursor pagination, combined status filters, and due-only search', async () => {
  const now = new Date()
  const rows: WordRow[] = [
    {
      id: 'w-1', identityKey: 'k-1', term: 'appel', translation: 'apple',
      partOfSpeech: 'noun', example: '', status: 'learning', strength: 10,
      dueInDays: 0, lapses: 0, source: 'Test', tags: ['food'],
      createdAt: 100, updatedAt: 100, dueAtMs: now.getTime() - 1_000, dueFlag: 1,
    },
    {
      id: 'w-2', identityKey: 'k-2', term: 'banaan', translation: 'banana',
      partOfSpeech: 'noun', example: '', status: 'learning', strength: 20,
      dueInDays: 3, lapses: 0, source: 'Test', tags: ['food'],
      createdAt: 200, updatedAt: 200, dueAtMs: now.getTime() + 86_400_000, dueFlag: 0,
    },
    {
      id: 'w-3', identityKey: 'k-3', term: 'appelmoes', translation: 'applesauce',
      partOfSpeech: 'noun', example: '', status: 'learning', strength: 30,
      dueInDays: 0, lapses: 0, source: 'Test', tags: ['food'],
      createdAt: 300, updatedAt: 300, dueAtMs: now.getTime() - 500, dueFlag: 1,
    },
    {
      id: 'w-4', identityKey: 'k-4', term: 'fiets', translation: 'bicycle',
      partOfSpeech: 'noun', example: '', status: 'new', strength: 0,
      dueInDays: 0, lapses: 0, source: 'Test', tags: ['travel'],
      createdAt: 400, updatedAt: 400, dueAtMs: now.getTime() - 200, dueFlag: 1,
    },
  ]
  await getLocalDatabase().words.bulkPut(rows)

  // Status-only cursor pagination
  const page0 = await searchWords({ status: 'learning', pageSize: 2 })
  expect(page0.total).toBe(3)
  expect(page0.words.map((w) => w.id)).toEqual(['w-3', 'w-2'])
  const page1 = await searchWords({
    status: 'learning',
    pageSize: 2,
    cursor: { createdAt: page0.words[1]!.createdAt!, id: page0.words[1]!.id },
  })
  expect(page1.total).toBe(3)
  expect(page1.words.map((w) => w.id)).toEqual(['w-1'])

  // Combined status + due + query
  const statusDueQuery = await searchWords({ status: 'learning', due: true, query: 'appel' })
  expect(statusDueQuery.total).toBe(2)
  expect(statusDueQuery.words.map((w) => w.id)).toEqual(['w-3', 'w-1'])

  // Due-only without status
  const dueOnly = await searchWords({ due: true, pageSize: 2 })
  expect(dueOnly.total).toBe(3)
  expect(dueOnly.words.map((w) => w.id)).toEqual(['w-4', 'w-3'])
})
