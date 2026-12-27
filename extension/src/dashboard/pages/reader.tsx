import { useMemo, useState } from 'react'
import { FileUp, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { createNewWordCard } from '@/lib/fsrs'
import { cn } from '@/lib/utils'
import { articles, type Word } from '@/lib/vocab-data'
import { PageHeader, StatusBadge } from '../primitives'

const normalise = (token: string) =>
    token.toLowerCase().replace(/[.,:;!?“”"()]/g, '')

export function ReaderPage({ words, onAdd }: { words: Word[]; onAdd: (w: Word) => void }) {
  const [activeId, setActiveId] = useState(articles[0]?.id ?? '')
  const [selected, setSelected] = useState<string | null>(null)
  const article = articles.find((a) => a.id === activeId) ?? articles[0]

  if (!article) {
    return (
      <div>
        <PageHeader title="Reader" description="No articles imported yet." />
      </div>
    )
  }

  // Memoize a normalized term/lemma map so lookups are O(1) per token instead
  // of O(N) words.find calls on every render. Multiword terms are keyed by
  // their full normalized form; single-word terms also index their final word
  // so inflected token lookups still resolve.
  const termMap = useMemo(() => {
    const map = new Map<string, Word>()
    for (const word of words) {
      const term = word.term.trim()
      if (!term) continue
      const key = normalise(term)
      if (!map.has(key)) map.set(key, word)
      const lastWord = term.split(/\s+/).pop() ?? ''
      const lastKey = normalise(lastWord)
      if (lastKey && !map.has(lastKey)) map.set(lastKey, word)
    }
    return map
  }, [words])

  const lookup = (token: string): Word | undefined => {
    const t = normalise(token)
    if (!t) return undefined
    // Exact normalized match only; the broad prefix heuristic that could
    // identify unrelated words as known is intentionally removed.
    return termMap.get(t)
  }

  const selectedWord = selected ? lookup(selected) : undefined

  const save = () => {
    if (!selected) return
    const term = normalise(selected)
    if (!term || lookup(selected)) return
    onAdd({
      id: `w${Date.now()}`,
      term,
      translation: '—',
      partOfSpeech: 'noun',
      example: '',
      status: 'new',
      strength: 0,
      dueInDays: 0,
      lapses: 0,
      source: article.title,
      tags: [],
      fsrs: createNewWordCard(),
    })
  }

  return (
    <div>
      <PageHeader title="Reader" description="Sample articles only — no articles are imported yet. Saved words are underlined. Select any word to look it up or add it to your collection.">
        <Button variant="secondary" size="sm" disabled title="Article import is not implemented">
          <FileUp className="size-4" aria-hidden="true" />
          Import
        </Button>
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
        <ul className="flex flex-col gap-2" aria-label="Sample articles">
          {articles.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => { setActiveId(a.id); setSelected(null) }}
                aria-current={a.id === activeId ? 'true' : undefined}
                className={cn(
                  'w-full rounded-lg border p-3 text-left transition-colors',
                  a.id === activeId ? 'border-primary bg-accent' : 'bg-card hover:bg-secondary',
                )}
              >
                <p className="text-sm font-medium text-pretty">{a.title}</p>
                <p className="mt-1 text-xs text-muted-foreground">{a.source}</p>
                <p className="mt-2 font-mono text-[11px] text-muted-foreground">{a.minutes} min · {a.newWords} new words</p>
              </button>
            </li>
          ))}
        </ul>

        <div className="grid gap-4 xl:grid-cols-[1fr_16rem]">
          <article className="rounded-lg border bg-card p-6 md:p-8">
            <h2 className="mb-1 text-2xl font-semibold tracking-tight text-balance">{article.title}</h2>
            <p className="mb-6 text-xs text-muted-foreground">{article.source}</p>
            <div className="flex max-w-prose flex-col gap-4 text-base leading-loose">
              {article.body.map((para, i) => (
                <p key={i}>
                  {para.split(' ').map((token, j) => {
                    const known = lookup(token)
                    return (
                      <span key={j}>
                        <button
                          type="button"
                          onClick={() => setSelected(token)}
                          className={cn(
                            'rounded-sm px-0.5 transition-colors hover:bg-accent',
                            known && 'underline decoration-2 underline-offset-4',
                            known?.status === 'mastered' && 'decoration-mastered/60',
                            known?.status === 'learning' && 'decoration-learning',
                            known?.status === 'new' && 'decoration-new',
                            selected === token && 'bg-accent',
                          )}
                        >
                          {token}
                        </button>{' '}
                      </span>
                    )
                  })}
                </p>
              ))}
            </div>
          </article>

          <aside className="h-fit rounded-lg border bg-card p-4" aria-live="polite">
            {selected ? (
              selectedWord ? (
                <div className="flex flex-col gap-2">
                  <p className="text-lg font-semibold">{selectedWord.term}</p>
                  <StatusBadge status={selectedWord.status} />
                  <p className="text-sm">{selectedWord.translation}</p>
                  {selectedWord.example && <p className="text-xs leading-relaxed text-muted-foreground italic">{selectedWord.example}</p>}
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="text-lg font-semibold">{normalise(selected)}</p>
                  <p className="text-sm text-muted-foreground">Not in your collection yet.</p>
                  <Button size="sm" onClick={save}>
                    <Plus className="size-4" aria-hidden="true" />
                    Save word
                  </Button>
                </div>
              )
            ) : (
              <p className="text-sm leading-relaxed text-muted-foreground">Select a word in the text to see its details.</p>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
