import { useEffect, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  clearHistory,
  HISTORY_STORAGE_KEY,
  loadHistory,
  normalizeHistoryWordKey,
  parseHistoryEntries,
  removeHistoryEntry,
} from '@/lib/history'
import type { HistoryEntry } from '@/lib/types'
import { PageHeader } from '../primitives'

export function HistoryPage() {
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let generation = 0

    void loadHistory().then((items) => {
      if (active && generation === 0) {
        setEntries(items)
        setLoading(false)
      }
    })

    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !(HISTORY_STORAGE_KEY in changes)) return
      generation += 1
      setEntries(parseHistoryEntries(changes[HISTORY_STORAGE_KEY]?.newValue))
      setLoading(false)
    }

    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => {
      active = false
      chrome.storage.onChanged.removeListener(onStorageChanged)
    }
  }, [])

  const handleRemove = async (entry: HistoryEntry) => {
    try {
      await removeHistoryEntry(entry.word)
      setEntries((current) =>
        current.filter(
          (item) => normalizeHistoryWordKey(item.word) !== normalizeHistoryWordKey(entry.word),
        ),
      )
      setError(null)
    } catch (cause) {
      console.warn('[Vocabuild] Could not remove lookup history entry.', cause)
      setError('Could not remove this lookup. Try again.')
    }
  }

  const handleClear = async () => {
    await clearHistory()
    setEntries([])
    setError(null)
  }

  return (
    <div>
      <PageHeader
        title="Lookup history"
        description="Words looked up while browsing, shared across your browser tabs."
      >
        <Button
          variant="outline"
          size="sm"
          disabled={entries.length === 0}
          onClick={() => void handleClear()}
        >
          <Trash2 className="size-4" aria-hidden="true" />
          Clear history
        </Button>
      </PageHeader>

      {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}

      <div className="overflow-hidden rounded-lg border bg-card">
        {loading ? (
          <p role="status" className="p-6 text-center text-sm text-muted-foreground">
            Loading lookup history…
          </p>
        ) : entries.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            No words looked up yet. Select a word on any page to add it here.
          </p>
        ) : (
          <ul className="divide-y">
            {entries.map((entry) => (
              <li
                key={`${normalizeHistoryWordKey(entry.word)}:${entry.lookedUpAt}`}
                className="p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate font-medium">{entry.word}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {new Date(entry.lookedUpAt).toLocaleString()}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${entry.word} from history`}
                    onClick={() => void handleRemove(entry)}
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                </div>
                {entry.result && (
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                      View lookup details
                    </summary>
                    <div className="mt-2 space-y-2">
                      {entry.result.meanings.map((meaning, index) => (
                        <p key={`${meaning.part_of_speech}:${index}`}>
                          <span className="font-medium">{meaning.part_of_speech}: </span>
                          {meaning.definition}
                        </p>
                      ))}
                      {entry.result.examples.map((example, index) => (
                        <p key={`${example.sentence}:${index}`} className="text-muted-foreground">
                          {example.sentence}
                          {example.translation && ` — ${example.translation}`}
                        </p>
                      ))}
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
