import { useCallback, useEffect, useRef } from 'react'
import useSWR from 'swr'
import { extensionStorage } from '@/lib/extension-storage'

export function useExtensionStorage<T>(key: string, fallback: T) {
  // Callers often pass an inline array/object fallback. Keep the initial value
  // per key so those values do not retrigger effects on every render.
  const fallbackRef = useRef<{ key: string; value: T }>({ key, value: fallback })
  if (fallbackRef.current.key !== key) {
    fallbackRef.current = { key, value: fallback }
  }
  const fallbackValue = fallbackRef.current.value

  const { data, error, isLoading, mutate } = useSWR<T>(
    ['extension-storage', key],
    () => extensionStorage.get(key, fallbackRef.current.value),
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  )

  useEffect(
    () =>
      extensionStorage.subscribe((changedKey, value) => {
        if (changedKey !== key) return
        const nextValue = value === undefined ? fallbackRef.current.value : (value as T)
        void mutate(nextValue, { revalidate: false })
      }),
    [key, mutate],
  )

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) =>
      mutate(
        () =>
          extensionStorage.update(key, fallbackRef.current.value, (current) =>
            typeof next === 'function' ? (next as (prev: T) => T)(current) : next,
          ),
        { revalidate: false },
      ),
    [key, mutate],
  )

  return [data === undefined ? fallbackValue : data, setValue, isLoading, error] as const
}
