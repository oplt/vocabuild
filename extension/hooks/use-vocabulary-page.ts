import {useCallback, useEffect, useRef, useState} from 'react'
import useSWR from 'swr'

import {extensionStorage} from '@/lib/extension-storage'
import type {WordStatus} from '@/lib/vocab-data'
import {VOCAB_REVISION_KEY} from '@/lib/revision'
import {
  countWords,
  getVocabularyMetadata,
  listWordsPage,
  searchWords,
  type SearchWordsOptions,
  type WordPageCursor,
} from '@/lib/vocab-storage'

export interface UseVocabularyPageParams extends Omit<SearchWordsOptions, 'status' | 'tag'> {
  status?: WordStatus | 'all'
  tag?: string | null
}

export function useVocabularyPage({
  query = '',
  status,
  tag,
  due = false,
  page = 0,
  pageSize = 100,
}: UseVocabularyPageParams = {}) {
  const normalizedStatus = status && status !== 'all' ? status : undefined
  const hasFilters = Boolean(query.trim() || normalizedStatus || tag || due)
  const isStatusOnly = Boolean(normalizedStatus && !query.trim() && !tag && !due)
  const filterKey = JSON.stringify([
    query,
    normalizedStatus ?? null,
    tag ?? null,
    due,
    pageSize,
  ])
  const cursorsRef = useRef(new Map<string, Map<number, WordPageCursor>>())
  const [revision, setRevision] = useState(0)
  const cursor = page > 0
    ? cursorsRef.current.get(filterKey)?.get(page)
    : undefined
  const {
    data,
    error: pageError,
    isLoading: pageIsLoading,
    mutate,
  } = useSWR(
    ['vocabulary-page', revision, filterKey, page, cursor?.createdAt, cursor?.id],
    async () => {
      const storeCursor = (words: {createdAt?: number; id: string}[]) => {
        const last = words.at(-1)
        if (last && typeof last.createdAt === 'number') {
          let pages = cursorsRef.current.get(filterKey)
          if (!pages) {
            pages = new Map<number, WordPageCursor>()
            cursorsRef.current.set(filterKey, pages)
          }
          pages.set(page + 1, {createdAt: last.createdAt, id: last.id})
        }
      }

      if (!hasFilters) {
        const [words, total] = await Promise.all([
          listWordsPage(page, pageSize, cursor),
          countWords(),
        ])
        storeCursor(words)
        return {words, total}
      }

      const result = await searchWords({
        query,
        status: normalizedStatus,
        tag: tag ?? undefined,
        due,
        page,
        pageSize,
        cursor: isStatusOnly ? cursor : undefined,
      })
      if (isStatusOnly) {
        storeCursor(result.words)
      }
      return result
    },
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  )
  const {
    data: metadata,
    error: metadataError,
    mutate: mutateMetadata,
  } = useSWR(
    ['vocabulary-metadata'],
    getVocabularyMetadata,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  )

  useEffect(
    () =>
      extensionStorage.subscribe((key) => {
        if (key === VOCAB_REVISION_KEY) {
          cursorsRef.current.clear()
          setRevision((value) => value + 1)
          void mutateMetadata()
        }
      }),
    [mutateMetadata],
  )

  const refresh = useCallback(async () => {
    cursorsRef.current.clear()
    setRevision((value) => value + 1)
    await Promise.all([mutate(), mutateMetadata()])
  }, [mutate, mutateMetadata])

  return {
    words: data?.words ?? [],
    total: data?.total ?? 0,
    tags: metadata?.tags ?? [],
    identityKeys: metadata?.identityKeys ?? [],
    isLoading: pageIsLoading,
    error: pageError ?? metadataError,
    refresh,
  }
}
