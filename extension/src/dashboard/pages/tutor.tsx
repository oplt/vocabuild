import { useMemo, useState } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useExtensionStorage } from '@/hooks/use-extension-storage';
import { findTermMatch } from '@/lib/exercises';
import { createPracticeSession, MAX_PRACTICE_MESSAGE, PRACTICE_TURNS,
  submitPracticeTurn, type PracticeScenario, type PracticeSession } from '@/lib/practice-session';
import { PRACTICE_STATS_KEY, type PracticePilotStats } from '@/lib/practice-pilot';
import type { Word } from '@/lib/vocab-data';
import { PageHeader, Panel } from '../primitives';

export function TutorPage({ words, language = 'nl' }: { words: Word[]; language?: string }) {
  const targets = useMemo(() => words
    .filter((word) => word.language?.toLowerCase().split('-')[0] === language.toLowerCase().split('-')[0])
    .filter((word) => word.status !== 'mastered')
    .sort((a, b) => a.strength - b.strength).slice(0, 3), [words, language]);
  const [storedStats, setStats] = useExtensionStorage<PracticePilotStats>(PRACTICE_STATS_KEY, { localCompleted: 0, roleplayCompleted: 0 });
  const stats = storedStats && Number.isFinite(storedStats.localCompleted) && Number.isFinite(storedStats.roleplayCompleted)
    ? storedStats : { localCompleted: 0, roleplayCompleted: 0 };
  const [mode, setMode] = useState<'local' | 'roleplay'>('local');
  const [sentences, setSentences] = useState<string[]>(['', '', '']);
  const [localDone, setLocalDone] = useState(false);
  const [scenario, setScenario] = useState<PracticeScenario>('interview');
  const [session, setSession] = useState<PracticeSession | null>(null);
  const [messages, setMessages] = useState<Array<{ role: 'learner' | 'tutor'; text: string }>>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const localHits = targets.map((word, index) => findTermMatch(sentences[index] ?? '', word.term) !== null);

  const finishLocal = async () => {
    if (localDone || !localHits.every(Boolean)) return;
    setLocalDone(true);
    try { await setStats((prev) => ({ ...prev, localCompleted: (prev.localCompleted || 0) + 1 })); }
    catch { setError('Practice completed, but its local count could not be saved.'); }
  };

  const startRoleplay = () => {
    try {
      const next = createPracticeSession(targets, language, scenario);
      setSession(next); setMessages([]); setInput(''); setError(''); setMode('roleplay');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not start roleplay.'); }
  };

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session || busy) return;
    setBusy(true); setError('');
    try {
      const result = await submitPracticeTurn(session, input, words);
      setSession(result.session);
      setMessages((current) => [...current, { role: 'learner', text: input.trim() }, { role: 'tutor', text: result.reply }]);
      setInput('');
      if (result.session.turnsUsed === PRACTICE_TURNS) {
        void setStats((prev) => ({ ...prev, roleplayCompleted: (prev.roleplayCompleted || 0) + 1 }))
          .catch(() => setError('Roleplay completed, but its local count could not be saved.'));
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not send this turn.'); }
    finally { setBusy(false); }
  };

  return <div className="space-y-4">
    <PageHeader title="Vocabulary practice" description="Try three short sentences locally, or start a three-turn AI scenario with your saved words." />
    <div className="flex gap-2" role="group" aria-label="Practice mode">
      <Button variant={mode === 'local' ? 'default' : 'outline'} onClick={() => setMode('local')}>Use 3 words locally</Button>
      <Button variant={mode === 'roleplay' ? 'default' : 'outline'} onClick={() => setMode('roleplay')}>AI roleplay</Button>
    </div>
    {targets.length < 3 ? <Panel title="Add more words"><p className="text-sm">Save at least three learning words in this language to practice.</p></Panel> : mode === 'local' ?
      <Panel title="Use each word in a sentence">
        <p className="mb-3 text-xs text-muted-foreground">Local exact word matching only; this does not grade meaning or grammar.</p>
        <div className="space-y-3">{targets.map((word, index) => <label key={word.id} className="block text-sm">
          <span className="font-medium">{word.term}</span> <span className="text-muted-foreground">({word.translation})</span>
          <input className="mt-1 block w-full rounded-md border bg-background p-2" value={sentences[index] ?? ''} maxLength={MAX_PRACTICE_MESSAGE} disabled={localDone}
            onChange={(event) => setSentences((current) => current.map((value, i) => i === index ? event.target.value : value))} />
          <span className="text-xs text-muted-foreground">{localHits[index] ? 'Target word found' : 'Use this word in your sentence'}</span>
        </label>)}</div>
        <Button className="mt-4" disabled={localDone || !localHits.every(Boolean)} onClick={() => void finishLocal()}>{localDone ? 'Completed' : 'Complete practice'}</Button>
        {localDone && <Button className="mt-4 ml-2" variant="outline" onClick={() => { setSentences(['', '', '']); setLocalDone(false); }}>New local round</Button>}
      </Panel> : <Panel title="Three-turn AI scenario">
        <p className="mb-3 text-xs text-muted-foreground">Starting is optional. Your messages and three target words go to the configured AI provider. A completed session normally uses three model calls; retrying a failed turn can add calls. The transcript stays in this page only.</p>
        <label className="block text-sm">Scenario
          <select className="mt-1 block w-full max-w-xs rounded-md border bg-background p-2" value={scenario} disabled={!!session}
            onChange={(event) => setScenario(event.target.value as PracticeScenario)}>
            <option value="interview">Job interview</option><option value="everyday">Everyday life</option>
          </select>
        </label>
        <p className="mt-3 text-sm">Target words: {targets.map((word) => word.term).join(', ')}</p>
        {!session ? <Button className="mt-3" onClick={startRoleplay}>Start AI roleplay</Button> : <>
          <p className="mt-3 text-sm">{scenario === 'interview' ? 'You are in a job interview.' : 'You meet someone during an ordinary day.'} Reply in your learning language. Turn {session.turnsUsed + 1} of {PRACTICE_TURNS}.</p>
          <ol className="mt-3 max-h-80 space-y-2 overflow-y-auto" aria-live="polite">{messages.map((message, index) =>
            <li key={index} className="rounded-md bg-secondary p-2 text-sm"><strong>{message.role === 'tutor' ? 'Partner' : 'You'}:</strong> {message.text}</li>)}</ol>
          {session.turnsUsed < PRACTICE_TURNS ? <form className="mt-3 flex gap-2" onSubmit={(event) => void send(event)}>
            <label htmlFor="roleplay-input" className="sr-only">Your reply</label>
            <input id="roleplay-input" className="min-w-0 flex-1 rounded-md border bg-background p-2" value={input} maxLength={MAX_PRACTICE_MESSAGE}
              onChange={(event) => setInput(event.target.value)} placeholder="Write your reply…" />
            <Button type="submit" disabled={busy || input.trim().length < 2}><Send className="size-4" /> {busy ? 'Sending…' : 'Send'}</Button>
          </form> : <p className="mt-3 text-sm"><strong>Session complete.</strong> {session.lastFeedback || 'You completed all three turns.'}</p>}
          <Button className="mt-3" variant="outline" disabled={busy} onClick={() => { setSession(null); setMessages([]); }}>New session</Button>
        </>}
      </Panel>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <p className="text-xs text-muted-foreground">Pilot completions on this device: local {stats.localCompleted} · AI roleplay {stats.roleplayCompleted}.</p>
  </div>;
}
