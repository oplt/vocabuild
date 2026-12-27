import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { buildLookupIdentityKey, createNewWordCard, getWordDueInDays, lookupResultToWord } from '@/lib/fsrs'
import { loadHistory } from '@/lib/history'
import { cn } from '@/lib/utils'
import type { Word, WordStatus } from '@/lib/vocab-data'
import { useVocabularyPage } from '@/hooks/use-vocabulary-page'
import { PageHeader, StatusBadge } from '../primitives'

const filters: ('all' | WordStatus | 'due')[] = ['all', 'due', 'new', 'learning', 'mastered']
const PAGE_SIZE = 50

const inputClass =
  'h-9 w-full rounded-md border bg-input/20 px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'

export function VocabularyPage({
  onUpdate,
  onAdd,
  onRemove,
}: {
  onUpdate: (w: Word) => void | Promise<unknown>
  onAdd: (w: Word) => void | Promise<unknown>
  onRemove: (id: string) => void | Promise<unknown>
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<(typeof filters)[number]>('all')
  const [tag, setTag] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Word | null>(null)
  const [newTerm, setNewTerm] = useState('')
  const [newTranslation, setNewTranslation] = useState('')
  const [importStatus, setImportStatus] = useState<string | null>(null)

  const {
    words,
    total,
    tags,
    identityKeys,
    isLoading,
    error,
    refresh,
  } = useVocabularyPage({
    query,
    status: filter === 'due' ? 'all' : filter,
    tag,
    due: filter === 'due',
    page,
    pageSize: PAGE_SIZE,
  })

  const totalPages = Math.ceil(total / PAGE_SIZE)

  const importFromHistory = async () => {
    const entries = await loadHistory()
    const existing = new Set(identityKeys)
    let added = 0
    for (const entry of entries) {
      if (!entry.result) continue
      const key = buildLookupIdentityKey(entry.result, entry.targetLang)
      if (!entry.result.word.trim() || existing.has(key)) continue
      existing.add(key)
      onAdd(lookupResultToWord(entry.result, entry.targetLang, 'Lookup history'))
      added += 1
    }
    setImportStatus(added > 0 ? `Imported ${added} flashcards from lookup history.` : 'All lookup history words are already in your deck.')
  }

  const startEdit = (w: Word) => {
    setEditingId(w.id)
    setDraft({ ...w })
  }
  const saveEdit = () => {
    if (draft) onUpdate(draft)
    setEditingId(null)
    setDraft(null)
  }

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTerm.trim() || !newTranslation.trim()) return
    onAdd({
      id: `w${Date.now()}`,
      term: newTerm.trim(),
      translation: newTranslation.trim(),
      partOfSpeech: 'noun',
      example: '',
      status: 'new',
      strength: 0,
      dueInDays: 0,
      lapses: 0,
      source: 'Manual',
      tags: tag ? [tag] : [],
      fsrs: createNewWordCard(),
    })
    setNewTerm('')
    setNewTranslation('')
  }

  // Reset page when filters change
  const handleQueryChange = (value: string) => {
    setQuery(value)
    setPage(0)
  }

  const handleFilterChange = (f: typeof filter) => {
    setFilter(f)
    setPage(0)
  }

  const handleTagChange = (t: string | null) => {
    setTag(t)
    setPage(0)
  }

  return (
    <div>
      <PageHeader title="Vocabulary" description={`${total} saved words in this workspace. Search, edit and organise them by tag.`}>
        {typeof chrome !== 'undefined' && chrome.storage?.local && (
          <Button variant="secondary" size="sm" onClick={() => void importFromHistory()}>
            <Download className="size-4" aria-hidden="true" />
            Import from lookups
          </Button>
        )}
      </PageHeader>
      {importStatus && (
        <p role="status" className="mb-3 text-xs text-muted-foreground">{importStatus}</p>
      )}
      {error && (
        <div role="alert" className="mb-3 flex items-center justify-between gap-3 rounded-md border border-destructive/50 p-3 text-sm">
          <span>Vocabulary could not be loaded.</span>
          <Button variant="outline" size="sm" onClick={() => void refresh()}>Retry</Button>
        </div>
      )}

      <form onSubmit={handleAdd} className="mb-4 flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row">
        <label className="sr-only" htmlFor="new-term">New Dutch word</label>
        <input id="new-term" className={inputClass} placeholder="Dutch word" value={newTerm} onChange={(e) => setNewTerm(e.target.value)} />
        <label className="sr-only" htmlFor="new-translation">Translation</label>
        <input id="new-translation" className={inputClass} placeholder="Translation" value={newTranslation} onChange={(e) => setNewTranslation(e.target.value)} />
        <Button type="submit" className="shrink-0">
          <Plus className="size-4" aria-hidden="true" />
          Add word
        </Button>
      </form>

      <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <label htmlFor="vocab-search" className="sr-only">Search vocabulary</label>
          <input
            id="vocab-search"
            type="search"
            className={cn(inputClass, 'pl-9')}
            placeholder="Search words or translations"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
          {filters.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => handleFilterChange(f)}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs capitalize transition-colors',
                filter === f ? 'border-primary bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {f === 'due' ? 'Due today' : f}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Filter by tag">
        {tags.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={tag === t}
            onClick={() => handleTagChange(tag === t ? null : t)}
            className={cn(
              'rounded-full px-2.5 py-0.5 text-xs transition-colors',
              tag === t ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:text-foreground',
            )}
          >
            #{t}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="border-b text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-medium">Word</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Translation</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Strength</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Next review</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Source</th>
              <th scope="col" className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  Loading...
                </td>
              </tr>
            ) : words.map((w) => {
              const editing = editingId === w.id && draft
              return (
                <tr key={w.id} className="align-middle hover:bg-secondary/50">
                  <td className="px-4 py-2.5">
                    {editing ? (
                      <input aria-label="Word" className={inputClass} value={draft.term} onChange={(e) => setDraft({ ...draft, term: e.target.value })} />
                    ) : (
                      <div>
                        <p className="font-medium">{w.term}</p>
                        {w.senseId?.startsWith('legacy:') ? (
                          <p className="text-xs text-muted-foreground" title="Select this word in context to refresh its meaning">Legacy meaning · refresh by selecting it again in context</p>
                        ) : null}
                        <p className="text-xs text-muted-foreground">{w.partOfSpeech}</p>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {editing ? (
                      <input aria-label="Translation" className={inputClass} value={draft.translation} onChange={(e) => setDraft({ ...draft, translation: e.target.value })} />
                    ) : (
                      w.translation
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {editing ? (
                      <select
                        aria-label="Status"
                        className={inputClass}
                        value={draft.status}
                        onChange={(e) => setDraft({ ...draft, status: e.target.value as WordStatus })}
                      >
                        <option value="new">New</option>
                        <option value="learning">Learning</option>
                        <option value="mastered">Mastered</option>
                      </select>
                    ) : (
                      <StatusBadge status={w.status} />
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-secondary">
                        <div className="h-full bg-primary" style={{ width: `${w.strength}%` }} />
                      </div>
                      <span className="font-mono text-xs text-muted-foreground">{w.strength}</span>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-xs">
                    {(() => {
                      const due = getWordDueInDays(w)
                      return due === 0 ? <span className="text-learning">Due now</span> : <span className="text-muted-foreground">in {due}d</span>
                    })()}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-muted-foreground">{w.source}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex justify-end gap-1">
                      {editing ? (
                        <>
                          <Button size="icon-sm" variant="ghost" onClick={saveEdit} aria-label={`Save ${w.term}`}><Check className="size-4" /></Button>
                          <Button size="icon-sm" variant="ghost" onClick={() => setEditingId(null)} aria-label="Cancel editing"><X className="size-4" /></Button>
                        </>
                      ) : (
                        <>
                          <Button size="icon-sm" variant="ghost" onClick={() => startEdit(w)} aria-label={`Edit ${w.term}`}><Pencil className="size-4" /></Button>
                          <Button size="icon-sm" variant="ghost" onClick={() => onRemove(w.id)} aria-label={`Delete ${w.term}`}><Trash2 className="size-4" /></Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
            {!isLoading && words.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted-foreground">No words match these filters.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Page {page + 1} of {totalPages}
          </p>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              Next
              <ChevronRight className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
