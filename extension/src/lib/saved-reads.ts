import { extensionStorage } from './extension-storage';

export const SAVED_READS_KEY = 'saved-reads';
export const READ_DRAFT_KEY = 'saved-read-draft';
export const MAX_READ_CHARS = 12_000;
const MAX_READS = 20;

export interface ReadDraft {
  title: string;
  url: string;
  text: string;
}

export interface SavedRead extends ReadDraft {
  id: string;
  savedAt: string;
  completedAt?: string;
  savedWords: number;
}

export function normalizeReadDraft(value: unknown): ReadDraft {
  if (!value || typeof value !== 'object') throw new Error('No readable page was captured.');
  const raw = value as Record<string, unknown>;
  const url = typeof raw.url === 'string' ? raw.url : '';
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('The page URL is invalid.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Only public web page URLs can be saved.');
  }
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 200) : '';
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (!title || text.length < 80 || text.length > MAX_READ_CHARS) {
    throw new Error('Enter a title and 80–12,000 characters of readable text.');
  }
  return { title, url: parsed.href, text };
}

export function validSavedReads(value: unknown): SavedRead[] {
  if (!Array.isArray(value)) return [];
  return value.filter((read): read is SavedRead => {
    try {
      normalizeReadDraft(read);
      return typeof read.id === 'string' && typeof read.savedAt === 'string' &&
        Number.isFinite(Date.parse(read.savedAt)) &&
        typeof read.savedWords === 'number' && read.savedWords >= 0;
    } catch { return false; }
  }).slice(0, MAX_READS);
}

export async function saveRead(draft: ReadDraft): Promise<SavedRead> {
  const clean = normalizeReadDraft(draft);
  const read: SavedRead = {
    ...clean, id: crypto.randomUUID(), savedAt: new Date().toISOString(), savedWords: 0,
  };
  let saved = read;
  await extensionStorage.update<unknown>(SAVED_READS_KEY, [], (current) => {
    const reads = validSavedReads(current);
    const previous = reads.find((item) => item.url === clean.url);
    saved = previous ? { ...previous, ...clean } : read;
    return [saved, ...reads.filter((item) => item.url !== clean.url)].slice(0, MAX_READS);
  });
  return saved;
}

export async function updateSavedRead(id: string, change: 'complete' | 'word' | 'remove'): Promise<void> {
  await extensionStorage.update<unknown>(SAVED_READS_KEY, [], (current) => {
    const reads = validSavedReads(current);
    if (change === 'remove') return reads.filter((read) => read.id !== id);
    return reads.map((read) => read.id !== id ? read : {
      ...read,
      ...(change === 'complete' ? { completedAt: new Date().toISOString() } :
        { savedWords: read.savedWords + 1 }),
    });
  });
}
