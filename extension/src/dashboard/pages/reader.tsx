import { useEffect, useMemo, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useExtensionStorage } from '@/hooks/use-extension-storage';
import { extensionStorage } from '@/lib/extension-storage';
import { getLexicalGloss } from '@/lib/lookup';
import { lookupResultToWord } from '@/lib/word-identity';
import { READ_DRAFT_KEY, SAVED_READS_KEY, normalizeReadDraft, saveRead, updateSavedRead, validSavedReads } from '@/lib/saved-reads';
import type { LookupResponse, LookupResult, TargetLang } from '@/lib/types';
import type { Word } from '@/lib/vocab-data';
import { PageHeader, Panel } from '../primitives';

const tokenKey = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '');

export function ReaderPage({ words, targetLang, onAdd }: {
  words: Word[]; targetLang: TargetLang; onAdd: (word: Word) => Promise<Word>;
}) {
  const [storedReads] = useExtensionStorage<unknown>(SAVED_READS_KEY, []);
  const [storedDraft] = useExtensionStorage<unknown>(READ_DRAFT_KEY, null);
  const reads = useMemo(() => validSavedReads(storedReads), [storedReads]);
  const [activeId, setActiveId] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [selected, setSelected] = useState<{ word: string; sentence: string } | null>(null);
  const [lookup, setLookup] = useState<LookupResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = reads.find((read) => read.id === activeId) ?? reads[0];

  useEffect(() => {
    if (!storedDraft) return;
    try {
      const draft = normalizeReadDraft(storedDraft);
      setTitle(draft.title); setText(draft.text); setDraftUrl(draft.url);
    } catch { setError('The captured page could not be opened. Try saving it again.'); }
  }, [storedDraft]);

  const known = lookup && selected && words.find((word) =>
    tokenKey(word.term) === tokenKey(selected.word) &&
    word.language?.toLowerCase().split('-')[0] === lookup.language.toLowerCase().split('-')[0]);

  const saveDraft = async () => {
    setError('');
    try {
      const saved = await saveRead(normalizeReadDraft({ title, text, url: draftUrl }));
      setActiveId(saved.id);
      await extensionStorage.remove(READ_DRAFT_KEY);
      setTitle(''); setText(''); setDraftUrl('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save reading.'); }
  };

  const selectWord = async (word: string, sentence: string) => {
    if (!active || busy) return;
    setSelected({ word, sentence }); setLookup(null); setError(''); setBusy(true);
    try {
      const response = await chrome.runtime.sendMessage({ type: 'LOOKUP', word, sentence, context: '', targetLang }) as LookupResponse;
      if (!response?.ok) throw new Error(response?.error.message ?? 'Lookup failed.');
      const { ok: _ok, cached: _cached, ...result } = response;
      setLookup(result);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Lookup failed.'); }
    finally { setBusy(false); }
  };

  const saveWord = async () => {
    if (!active || !selected || !lookup || known || busy) return;
    setBusy(true); setError('');
    try {
      const word = lookupResultToWord(lookup, targetLang, active.title, new Date(), {
        sourceSentence: selected.sentence, sourceUrl: active.url, sourceTitle: active.title,
      });
      await onAdd(word);
      await updateSavedRead(active.id, 'word');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save word.'); }
    finally { setBusy(false); }
  };

  return <div className="space-y-4">
    <PageHeader title="Saved Reads" description="Save a web article from the extension toolbar, review its text, and look up words in context." />
    {!!storedDraft && <Panel title="Review captured page">
      <p className="mb-3 text-xs text-muted-foreground">Edit the title and text before saving. Only these fields and the source URL are stored on this device. Saved Reads are not part of vocabulary backups.</p>
      <label className="block text-sm">Title<input className="mt-1 w-full rounded-md border bg-background p-2" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="mt-3 block text-sm">Article text<textarea className="mt-1 min-h-60 w-full rounded-md border bg-background p-3" value={text} maxLength={12000} onChange={(event) => setText(event.target.value)} /></label>
      <div className="mt-3 flex gap-2"><Button onClick={() => void saveDraft()}>Save reading</Button><Button variant="outline" onClick={() => void extensionStorage.remove(READ_DRAFT_KEY)}>Discard preview</Button></div>
    </Panel>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="grid gap-4 lg:grid-cols-[15rem_1fr]">
      <Panel title={`Saved (${reads.length})`}>
        {reads.length === 0 ? <p className="text-sm text-muted-foreground">No saved pages yet. Open an article and choose “Save this page to read later” in the extension toolbar.</p> :
          <ul className="space-y-2">{reads.map((read) => <li key={read.id}><button type="button" className="w-full rounded-md border p-2 text-left text-sm hover:bg-secondary" aria-current={active?.id === read.id ? 'page' : undefined}
            onClick={() => { setActiveId(read.id); setSelected(null); setLookup(null); }}><span className="block font-medium">{read.title}</span><span className="text-xs text-muted-foreground">{read.completedAt ? 'Completed' : 'Unread'} · {read.savedWords} words saved</span></button></li>)}</ul>}
      </Panel>
      {active && <div className="space-y-4">
        <Panel title={active.title}>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs"><a className="underline" href={active.url} target="_blank" rel="noopener noreferrer">Open source</a><span>{active.completedAt ? 'Completed' : 'Unread'}</span>
            <Button size="sm" variant="outline" disabled={!!active.completedAt} onClick={() => void updateSavedRead(active.id, 'complete')}><Check className="size-4" /> Mark read</Button>
            <Button size="sm" variant="outline" onClick={() => void updateSavedRead(active.id, 'remove')}><Trash2 className="size-4" /> Remove</Button></div>
          <article className="max-w-prose space-y-4 text-base leading-loose">{active.text.split(/\n\s*\n/u).map((paragraph, index) => <p key={index}>{paragraph.split(/(\s+)/u).map((part, partIndex) => {
            const word = tokenKey(part);
            return word ? <button key={partIndex} type="button" className="rounded-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring" onClick={() => void selectWord(word, paragraph)}>{part}</button> : <span key={partIndex}>{part}</span>;
          })}</p>)}</article>
        </Panel>
        <Panel title="Word in context">{!selected ? <p className="text-sm text-muted-foreground">Select a word in the text to look it up.</p> : <div className="space-y-2 text-sm">
          <p className="font-medium">{selected.word}</p>{busy && <p role="status">Working…</p>}{known && <p>Already saved: {known.translation}</p>}
          {lookup && <><p>{getLexicalGloss(lookup)}</p><p className="text-xs text-muted-foreground">{lookup.lexical?.definition}</p>
            {!known && <Button size="sm" disabled={busy} onClick={() => void saveWord()}><Plus className="size-4" /> Save word</Button>}</>}
        </div>}</Panel>
      </div>}
    </div>
    <p className="text-xs text-muted-foreground">Pilot: {reads.filter((read) => read.completedAt).length} readings completed · {reads.reduce((sum, read) => sum + read.savedWords, 0)} words saved.</p>
  </div>;
}
