import { useEffect, useState } from 'react'
import useSWR from 'swr'

import { searchWords, type SearchWordsOptions } from '@/lib/vocab-storage'
import { extensionStorage } from '@/lib/extension-storage'
import { VOCAB_REVISION_KEY, type WordStatus } from '@/lib/vocab-data'

export interface UseWordSearchParams {
  query: string
  status?: WordStatus | 'all'
  tag?: string | null
  page: number
  pageSize?: number
}

export function useWordSearch({
  query,
  status,
  tag,
  page,
  pageSize = 100,
}: UseWordSearchParams) {
  const [total, setTotal] = useState(0)

  const options: SearchWordsOptions = {
    query,
    status: status && status !== 'all' ? status : undefined,
    tag: tag ?? undefined,
    page,
    pageSize,
  }

  const {
    data,
    error,
    isLoading,
    mutate,
  } = useSWR(
    ['word-search', query, status, tag, page, pageSize],
    () => searchWords(options),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  )

  useEffect(
    () =>
      extensionStorage.subscribe((key) => {
        if (key === VOCAB_REVISION_KEY) {
          void mutate()
        }
      }),
    [mutate],
  )

  // Update total when data changes
  useEffect(() => {
    if (data?.total !== undefined) {
      setTotal(data.total)
    }
  }, [data?.total])

  return {
    words: data?.words ?? [],
    total,
    isLoading,
    error,
    refresh: mutate,
  }
}
