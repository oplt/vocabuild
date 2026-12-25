import { useEffect } from 'react'
import useSWR from 'swr'

import { listWordsPage } from '@/lib/vocab-storage'
import { extensionStorage } from '@/lib/extension-storage'
import { VOCAB_REVISION_KEY } from '@/lib/vocab-data'

export function useVocabularyPage(
  page: number,
  pageSize = 100,
) {
  const {
    data,
    error,
    isLoading,
    mutate,
  } = useSWR(
    ['vocabulary-page', page, pageSize],
    () => listWordsPage(page, pageSize),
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

  return {
    words: data ?? [],
    isLoading,
    error,
    refresh: mutate,
  }
}
