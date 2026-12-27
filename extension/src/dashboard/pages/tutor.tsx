import { useMemo, useState } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { findTermMatch } from '@/lib/exercises'
import type { Word } from '@/lib/vocab-data'
import { PageHeader } from '../primitives'

type Message = { role: 'tutor' | 'user'; text: string }

interface TutorPageProps {
  words: Word[]
  language?: string
}

export function TutorPage({ words, language }: TutorPageProps) {
  const filteredWords = useMemo(
    () =>
      language
        ? words.filter((w) => (w.language ?? '').toLowerCase() === language.toLowerCase())
        : words,
    [words, language],
  )

  const [targets, setTargets] = useState(() =>
    [...filteredWords]
      .filter((w) => w.status !== 'mastered')
      .sort((a, b) => a.strength - b.strength)
      .slice(0, 5),
  )
  const [messages, setMessages] = useState<Message[]>(() => [
    {
      role: 'tutor',
      text:
        targets.length > 0
          ? `Hoi! Vandaag oefenen we met: ${targets.map((t) => t.term).join(', ')}. Vertel me: wat heb je dit weekend gedaan, ondanks het weer?`
          : 'All your saved words are mastered! Add or mark words as learning to practise them here.',
    },
  ])
  const [input, setInput] = useState('')

  const used = new Set(
    messages
      .filter((m) => m.role === 'user')
      .flatMap((m) =>
        targets
          .filter((t) => findTermMatch(m.text, t.term) !== null)
          .map((t) => t.id),
      ),
  )

  const resetSession = () => {
    setTargets(
      [...filteredWords]
        .filter((w) => w.status !== 'mastered')
        .sort((a, b) => a.strength - b.strength)
        .slice(0, 5),
    )
    setMessages([
      {
        role: 'tutor',
        text:
          targets.length > 0
            ? `Nieuwe sessie! Oefen met: ${targets.map((t) => t.term).join(', ')}.`
            : 'All your saved words are mastered! Add or mark words as learning to practise them here.',
      },
    ])
    setInput('')
  }

  const send = (e: React.FormEvent) => {
    e.preventDefault()
    const text = input.trim()
    if (!text) return
    if (targets.length === 0) {
      setMessages((m) => [
        ...m,
        { role: 'user', text },
        { role: 'tutor', text: 'Goed bezig! Add new words in Vocabulary to practise them here.' },
      ])
      setInput('')
      return
    }
    const hits = targets.filter((t) => findTermMatch(text, t.term) !== null)
    const remaining = targets.filter((t) => !used.has(t.id) && !hits.includes(t))
    const nextTarget = remaining[0] ?? targets[0]
    const reply = hits.length
      ? `Target word found: ${hits.map((h) => `“${h.term}”`).join(', ')}! ${
          remaining[0]
            ? `Try using “${remaining[0].term}” (${remaining[0].translation}) in a sentence.`
            : 'You have used all the words — excellent!'
        }`
      : nextTarget
        ? `Thanks! Can you rewrite that with “${nextTarget.term}”? It means “${nextTarget.translation}”.`
        : 'Thanks!'
    setMessages((m) => [...m, { role: 'user', text }, { role: 'tutor', text: reply }])
    setInput('')
  }

  return (
    <div>
      <PageHeader
        title="Vocabulary practice"
        description="Conversation practice built from your weakest words. Use each target word once to complete the session. Local word-use matching only — no semantic grading."
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
        <div className="flex h-[calc(100dvh-14rem)] min-h-96 flex-col rounded-lg border bg-card">
          <ol className="flex flex-1 flex-col gap-3 overflow-y-auto p-4" aria-live="polite">
            {messages.map((m, i) => (
              <li
                key={i}
                className={cn(
                  'max-w-[85%] rounded-lg px-3.5 py-2.5 text-sm leading-relaxed',
                  m.role === 'tutor' ? 'self-start bg-secondary' : 'self-end bg-primary text-primary-foreground',
                )}
              >
                <span className="sr-only">{m.role === 'tutor' ? 'Tutor: ' : 'You: '}</span>
                {m.text}
              </li>
            ))}
          </ol>
          <form onSubmit={send} className="flex gap-2 border-t p-3">
            <label htmlFor="tutor-input" className="sr-only">Message the tutor</label>
            <input
              id="tutor-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Schrijf in het Nederlands…"
              className="h-9 flex-1 rounded-md border bg-input/20 px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
            />
            <Button type="submit" size="icon" aria-label="Send message" disabled={!input.trim()}>
              <Send className="size-4" />
            </Button>
          </form>
        </div>

        <aside className="h-fit rounded-lg border bg-card p-4">
          <h2 className="mb-1 text-sm font-semibold">Target words</h2>
          <p className="mb-3 text-xs text-muted-foreground">{used.size} of {targets.length} used</p>
          <button
            type="button"
            onClick={resetSession}
            className="mb-3 w-full text-xs text-muted-foreground underline underline-offset-4 hover:text-primary"
          >
            New session
          </button>
          <ul className="flex flex-col gap-2">
            {targets.map((t) => (
              <li key={t.id} className={cn('flex items-center justify-between rounded-md px-3 py-2 text-sm', used.has(t.id) ? 'bg-mastered/15' : 'bg-secondary')}>
                <span>
                  <span className="font-medium">{t.term}</span>
                  <span className="block text-xs text-muted-foreground">{t.translation}</span>
                </span>
                {used.has(t.id) && <span className="text-xs text-mastered">Target word found</span>}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  )
}
