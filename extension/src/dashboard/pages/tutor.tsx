'use client'

import { useState } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Word } from '@/lib/vocab-data'
import { PageHeader } from '../primitives'

type Message = { role: 'tutor' | 'user'; text: string }

export function TutorPage({ words }: { words: Word[] }) {
  const [targets] = useState(() =>
    [...words].filter((w) => w.status !== 'mastered').sort((a, b) => a.strength - b.strength).slice(0, 5),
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
      .flatMap((m) => targets.filter((t) => m.text.toLowerCase().includes(t.term.toLowerCase())).map((t) => t.id)),
  )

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
    const hits = targets.filter((t) => text.toLowerCase().includes(t.term.toLowerCase()))
    const remaining = targets.filter((t) => !used.has(t.id) && !hits.includes(t))
    const nextTarget = remaining[0] ?? targets[0]
    const reply = hits.length
      ? `Goed gebruikt: ${hits.map((h) => `“${h.term}”`).join(', ')}! ${remaining[0] ? `Probeer nu eens “${remaining[0].term}” (${remaining[0].translation}) in een zin.` : 'Je hebt alle woorden gebruikt — uitstekend!'}`
      : nextTarget
        ? `Dank je! Kun je dat herschrijven met “${nextTarget.term}”? Dat betekent “${nextTarget.translation}”.`
        : 'Dank je!'
    setMessages((m) => [...m, { role: 'user', text }, { role: 'tutor', text: reply }])
    setInput('')
  }

  return (
    <div>
      <PageHeader title="AI Tutor" description="Conversation practice built from your weakest words. Use each target word once to complete the session." />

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
          <ul className="flex flex-col gap-2">
            {targets.map((t) => (
              <li key={t.id} className={cn('flex items-center justify-between rounded-md px-3 py-2 text-sm', used.has(t.id) ? 'bg-mastered/15' : 'bg-secondary')}>
                <span>
                  <span className="font-medium">{t.term}</span>
                  <span className="block text-xs text-muted-foreground">{t.translation}</span>
                </span>
                {used.has(t.id) && <span className="text-xs text-mastered">Used</span>}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  )
}
