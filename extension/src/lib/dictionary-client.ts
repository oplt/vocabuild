/**
 * Bounded dictionary evidence client for Wiktionary.
 *
 * Fetches language-independent definition sections once per title, caches them
 * with a positive TTL (7 days) and a short missing-page TTL (15 minutes), and
 * treats network failures as a distinct error state rather than negative
 * lexical evidence. All fetches share one total deadline; per-fetch timeouts
 * alone do not bound the whole operation. Parent abort signals are threaded
 * through and duplicate title/form fetches are deduplicated.
 */

import type { DictionarySection, LexicalCandidate } from './lexical-candidates';
import { buildCandidates } from './lexical-candidates';

const WIKTIONARY_API = 'https://en.wiktionary.org/api/rest_v1/page/definition/';
const PROVIDER = 'wiktionary';
const CONTRACT_VERSION = '1';
const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 256;
const MAX_CACHE_BYTES = 256 * 1024;
const DEFAULT_BUDGET_MS = 700;
const PER_FETCH_TIMEOUT_MS = 2500;
const MAX_TITLES = 4;
const MAX_FOLLOW_DEPTH = 2;

interface DictionaryEntry {
  partOfSpeech: string;
  definitions: string[];
}

interface CacheValue {
  sections: Map<string, DictionaryEntry[]> | null; // null == missing page (negative entry)
  fetchedAt: number;
  ttlMs: number;
  bytes: number;
}

export interface FetchOptions {
  sourceLanguage?: string;
  signal?: AbortSignal;
  budgetMs?: number;
  /** Called only for an explicit missing-page response, not a transient failure. */
  onMissingPage?: () => void;
}

/**
 * A temporary dictionary failure, as opposed to a word that has no entry.
 */
class DictionaryUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DictionaryUnavailable';
  }
}

/**
 * Shared dictionary client. Construct a fresh instance in tests to isolate
 * the in-memory cache between cases.
 */
export class DictionaryClient {
  private readonly cache = new Map<string, CacheValue>();
  private readonly inflight = new Map<string, Promise<Map<string, DictionaryEntry[]> | null>>();

  /**
   * Return up to a few compact, context-ready candidates for `word`.
   * Dictionary failure never throws here: it is reported as empty evidence.
   */
  async fetchCandidates(
    word: string,
    options: FetchOptions = {},
  ): Promise<LexicalCandidate[]> {
    const { sourceLanguage, signal } = options;
    const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    const deadline = Date.now() + Math.max(0, budgetMs);
    const hint = sourceLanguage ? sourceLanguage.normalize('NFC').toLocaleLowerCase().trim() : '';

    const titles = candidateTitles(word);
    const sectionsByLanguage = new Map<string, DictionaryEntry[]>();
    const visited = new Set<string>();
    let queue = titles;
    let depth = 0;

    while (queue.length > 0 && Date.now() < deadline && depth <= MAX_FOLLOW_DEPTH) {
      const nextQueue: string[] = [];
      for (const title of queue) {
        if (visited.has(title) || Date.now() >= deadline) continue;
        visited.add(title);
        const remaining = Math.max(0, deadline - Date.now());
        try {
          const sections = await this.getSections(title, {
            signal,
            timeoutMs: Math.min(remaining, PER_FETCH_TIMEOUT_MS),
            onMissingPage: options.onMissingPage,
          });
          if (!sections) continue;
          for (const [language, entries] of sections) {
            const merged = sectionsByLanguage.get(language);
            if (merged) merged.push(...entries);
            else sectionsByLanguage.set(language, [...entries]);
          }
          if (depth < MAX_FOLLOW_DEPTH) {
            for (const entries of sections.values()) {
              const lemma = extractFormOfLemma(entries[0]?.definitions[0] ?? '');
              if (lemma && !visited.has(lemma)) nextQueue.push(lemma);
            }
          }
        } catch {
          // A temporary dictionary failure is not lexical evidence: skip title.
          continue;
        }
      }
      queue = nextQueue;
      depth += 1;
    }

    const sections: DictionarySection[] = [];
    for (const [language, entries] of sectionsByLanguage) {
      sections.push({ language, entries });
    }

    return buildCandidates(word, sections, hint || undefined);
  }

  /** Clear the in-memory evidence cache (primarily for tests). */
  clearCache(): void {
    this.cache.clear();
    this.inflight.clear();
  }

  private async getSections(
    title: string,
    options: { signal?: AbortSignal; timeoutMs: number; onMissingPage?: () => void },
  ): Promise<Map<string, DictionaryEntry[]> | null> {
    const key = `${PROVIDER}:${CONTRACT_VERSION}:${encodeURIComponent(title)}`;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && now - cached.fetchedAt < cached.ttlMs) {
      return cached.sections;
    }
    // Stale or absent: fetch once (duplicates resolved by inflight map).
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = this.fetchTitle(title, options).then((sections) => {
      this.store(key, sections);
      return sections;
    });
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }

  private async fetchTitle(
    title: string,
    options: { signal?: AbortSignal; timeoutMs: number; onMissingPage?: () => void },
  ): Promise<Map<string, DictionaryEntry[]> | null> {
    const controller = new AbortController();
    const alreadyAborted = options.signal?.aborted === true;
    if (alreadyAborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const onAbort = () => controller.abort();
    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await fetch(WIKTIONARY_API + encodeURIComponent(title), {
        headers: {
          'Api-User-Agent': 'Vocabuild/1.2 (personal extension)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (response.status === 404) {
        options.onMissingPage?.();
        return null; // missing page -> negative cache entry
      }
      if (!response.ok) throw new DictionaryUnavailable(`Wiktionary HTTP ${response.status}`);
      const payload = await response.json();
      if (!isRecord(payload)) throw new DictionaryUnavailable('Malformed Wiktionary payload');
      return parseSections(payload);
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  private store(key: string, sections: Map<string, DictionaryEntry[]> | null): void {
    const ttlMs = sections === null || sections.size === 0 ? MISSING_TTL_MS : POSITIVE_TTL_MS;
    const bytes = estimateBytes(sections);
    this.evictBeforeInsert(bytes);
    this.cache.set(key, { sections, fetchedAt: Date.now(), ttlMs, bytes });
  }

  private totalBytes(): number {
    let bytes = 0;
    for (const value of this.cache.values()) bytes += value.bytes;
    return bytes;
  }

  /**
   * Make room before inserting so a single oversized entry is skipped rather
   * than retained indefinitely. LRU (oldest first) entries are evicted.
   */
  private evictBeforeInsert(addedBytes: number): void {
    while (
      this.cache.size >= MAX_CACHE_ENTRIES ||
      this.totalBytes() + addedBytes > MAX_CACHE_BYTES
    ) {
      const first = this.cache.keys().next().value;
      if (first === undefined) break;
      this.cache.delete(first);
    }
  }
}

export const dictionaryClient = new DictionaryClient();

function candidateTitles(word: string): string[] {
  const key = word.trim().replace(/\u2019/g, "'");
  if (!key) return [];
  const lower = key.toLocaleLowerCase();
  if (key === lower) return [key];
  // Mixed or upper case: try the lowercase form first, then the input as-is.
  // A title-cased input (sentence-initial) also tries its capitalized form.
  const titleCased = key.charAt(0).toUpperCase() + key.slice(1);
  const isTitleCase = key === titleCased;
  return (isTitleCase ? [lower, key] : [key, lower]).slice(0, MAX_TITLES);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const _STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
const _SCRIPT_BLOCK_RE = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
const _BLOCK_TAG_RE = /<\/?(?:li|ol|ul|br|p|div|dl|dd|dt)\b[^>]*>/gi;
const _TAG_RE = /<[^>]+>/g;
const _ENTITY_RE = /&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;

function parseSections(payload: Record<string, unknown>): Map<string, DictionaryEntry[]> {
  const sections = new Map<string, DictionaryEntry[]>();
  for (const [language, rawEntries] of Object.entries(payload)) {
    if (!Array.isArray(rawEntries)) continue;
    const entries: DictionaryEntry[] = [];
    for (const rawEntry of rawEntries) {
      if (!isRecord(rawEntry)) continue;
      const partOfSpeech =
        typeof rawEntry.partOfSpeech === 'string' ? rawEntry.partOfSpeech.trim() : 'unknown';
      const rawDefinitions = rawEntry.definitions;
      const definitions: string[] = [];
      if (Array.isArray(rawDefinitions)) {
        for (const rawDefinition of rawDefinitions) {
          if (isRecord(rawDefinition) && typeof rawDefinition.definition === 'string') {
            const cleaned = cleanDefinition(rawDefinition.definition);
            if (cleaned) definitions.push(cleaned);
          }
        }
      }
      if (definitions.length) entries.push({ partOfSpeech, definitions });
    }
    if (entries.length) sections.set(language, entries);
  }
  return sections;
}

/**
 * Robust HTML cleanup: strip blocks/tags and decode numeric, hex and named
 * entities (superset of the ad-hoc `clean()` previously inlined in direct.ts).
 */
function cleanDefinition(raw: string): string {
  let text = raw
    .replace(_STYLE_BLOCK_RE, ' ')
    .replace(_SCRIPT_BLOCK_RE, ' ')
    .replace(_BLOCK_TAG_RE, ' ')
    .replace(_TAG_RE, '')
    .replace(/\u00a0/g, ' ');
  text = text.replace(_ENTITY_RE, (_match, code) => {
    if (code.startsWith('#x')) {
      const cp = parseInt(code.slice(2), 16);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF) {
        return String.fromCodePoint(cp);
      }
      return _match;
    }
    if (code.startsWith('#')) {
      const cp = parseInt(code.slice(1), 10);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF) {
        return String.fromCodePoint(cp);
      }
      return _match;
    }
    const map: Record<string, string> = {
      nbsp: ' ', quot: '"', apos: "'", amp: '&', lt: '<', gt: '>',
    };
    return map[code] ?? _match;
  });
  return text.replace(/\s+/g, ' ').replace(/^[ ;,]+|[ ;,]+$/g, '');
}

// Matches Wiktionary "form-of" definitions pointing at a base lemma, e.g.
// "inflection of gezellig: ..." or "singular past indicative of lopen".
const _FORM_OF_RE = /(?:inflection|conjugation|declension|plural|singular|past|present|participle|comparative|superlative)[^.;:]*?\bof\s+([\p{L}'-]+)/iu;

function extractFormOfLemma(definition: string): string | null {
  const match = _FORM_OF_RE.exec(definition);
  if (!match) return null;
  const lemma = match[1]?.replace(/[.,:;!?…]$/, '').trim() ?? '';
  return lemma || null;
}

function estimateBytes(sections: Map<string, DictionaryEntry[]> | null): number {
  if (!sections) return 64;
  let bytes = 0;
  for (const [language, entries] of sections) {
    bytes += new TextEncoder().encode(language).length;
    for (const entry of entries) {
      bytes += new TextEncoder().encode(entry.partOfSpeech).length;
      for (const definition of entry.definitions) {
        bytes += new TextEncoder().encode(definition).length;
      }
    }
  }
  return bytes + sections.size * 64;
}
