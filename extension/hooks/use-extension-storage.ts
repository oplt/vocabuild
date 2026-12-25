'use client'

import { useCallback, useEffect } from 'react'
import useSWR from 'swr'
import { extensionStorage } from '@/lib/extension-storage'

export function useExtensionStorage<T>(key: string, fallback: T) {
  const { data, isLoading, mutate } = useSWR<T>(
    ['extension-storage', key],
    () => extensionStorage.get(key, fallback),
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  )

  useEffect(
    () =>
      extensionStorage.subscribe((changedKey, value) => {
        if (changedKey === key) mutate((value as T | undefined) ?? fallback, { revalidate: false })
      }),
    // fallback is a static seed; re-subscribing on identity changes is unnecessary
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, mutate],
  )

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) =>
      mutate(
        async (current) => {
          const resolved = typeof next === 'function' ? (next as (prev: T) => T)(current ?? fallback) : next
          await extensionStorage.set(key, resolved)
          return resolved
        },
        { revalidate: false },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, mutate],
  )

  return [data ?? fallback, setValue, isLoading] as const
}
