/// <reference types="chrome" />

type Listener = (key: string, value: unknown) => void

const PREFIX = 'vocabuild:'
const listeners = new Set<Listener>()

function chromeArea(): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null
  return chrome.storage.local
}

/**
 * Thin async wrapper over chrome.storage.local. Outside the extension (e.g. the
 * v0 preview or `next dev`), chrome.storage is unavailable, so it falls back to
 * window.localStorage with the same API so the dashboard stays usable.
 */
export const extensionStorage = {
  isExtension: () => chromeArea() !== null,

  async get<T>(key: string, fallback: T): Promise<T> {
    const area = chromeArea()
    const fullKey = PREFIX + key
    if (area) {
      const result = await area.get(fullKey)
      const value = result[fullKey] as T | undefined
      return value === undefined ? fallback : value
    }
    if (typeof window === 'undefined') return fallback
    const raw = window.localStorage.getItem(fullKey)
    if (raw === null) return fallback
    try {
      return JSON.parse(raw) as T
    } catch {
      return fallback
    }
  },

  async set<T>(key: string, value: T): Promise<void> {
    const area = chromeArea()
    const fullKey = PREFIX + key
    if (area) {
      await area.set({ [fullKey]: value })
      return
    }
    window.localStorage.setItem(fullKey, JSON.stringify(value))
    listeners.forEach((l) => l(key, value))
  },

  /** Reads the latest value and writes the update as one locked operation when supported. */
  async update<T>(
    key: string,
    fallback: T,
    updater: (current: T) => T | Promise<T>,
  ): Promise<T> {
    const operation = async (): Promise<T> => {
      const current = await extensionStorage.get(key, fallback)
      const next = await updater(current)
      await extensionStorage.set(key, next)
      return next
    }
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request(`${PREFIX}${key}`, operation)
    }
    return operation()
  },

  async remove(key: string): Promise<void> {
    const area = chromeArea()
    const fullKey = PREFIX + key
    if (area) {
      await area.remove(fullKey)
      return
    }
    window.localStorage.removeItem(fullKey)
    listeners.forEach((l) => l(key, undefined))
  },

  /** Fires for changes from any extension context (popup, content script, other tabs). */
  subscribe(listener: Listener): () => void {
    const area = chromeArea()
    if (area && chrome.storage.onChanged) {
      const handler = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
        if (areaName !== 'local') return
        for (const [fullKey, change] of Object.entries(changes)) {
          if (fullKey.startsWith(PREFIX)) listener(fullKey.slice(PREFIX.length), change.newValue)
        }
      }
      chrome.storage.onChanged.addListener(handler)
      return () => chrome.storage.onChanged.removeListener(handler)
    }

    listeners.add(listener)
    const onStorage = (e: StorageEvent) => {
      if (!e.key?.startsWith(PREFIX)) return
      const shortKey = e.key.slice(PREFIX.length)
      if (e.newValue === null) {
        listener(shortKey, undefined)
        return
      }
      try {
        listener(shortKey, JSON.parse(e.newValue))
      } catch {
        // Ignore malformed external writes to localStorage.
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
      listeners.delete(listener)
      window.removeEventListener('storage', onStorage)
    }
  },
}
