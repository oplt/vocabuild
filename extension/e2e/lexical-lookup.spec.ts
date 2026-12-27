import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { providerCacheIdentity, resolveAIProviderConfig } from '../src/lib/ai-policy';

const SENTENCE = 'De minder fortuinlijke jeugd krijgt extra steun van de overheid.';
const PAGE_TEXT = `${SENTENCE} Additional context`;
const DENIED_SECRET = 'DENIED_CONTEXT_SECRET';

const fortuinlijkePayload = {
  source_language: 'nl',
  lexical: {
    lemma: 'fortuinlijk', unit: 'fortuinlijk', unit_kind: 'word', part_of_speech: 'adjective',
    definition: 'having good fortune or favorable circumstances',
    equivalents: ['fortunate', 'lucky'], candidate_id: null,
  },
  sense_note: 'The degree modifier belongs to the sentence, not the lexical unit.',
  entry: {
    cefr: 'B2', mood: '', transitivity: '', register: 'informal',
    conjugation: [], collocations: [], synonyms: [],
  },
  examples: [
    { sentence: 'De minder fortuinlijke jeugd krijgt extra steun.', translation: 'The less fortunate youth receives extra support.' },
    { sentence: 'Hij was fortuinlijk.', translation: 'He was lucky.' },
    { sentence: 'Zij was fortuinlijk.', translation: 'She was fortunate.' },
    { sentence: 'We waren fortuinlijk.', translation: 'We were lucky.' },
    { sentence: 'Ze waren fortuinlijk.', translation: 'They were fortunate.' },
  ],
};

const runPayload = {
  source_language: 'en',
  lexical: {
    lemma: 'run', unit: 'run', unit_kind: 'word', part_of_speech: 'verb',
    definition: 'to move quickly on foot', equivalents: ['execute', 'start'], candidate_id: null,
  },
  sense_note: '',
  entry: {
    cefr: 'A2', mood: '', transitivity: '', register: '',
    conjugation: [], collocations: [], synonyms: [],
  },
  examples: [
    { sentence: 'Please run the program.', translation: 'Voer het programma uit.' },
    { sentence: 'She runs every morning.', translation: 'Zij rent elke ochtend.' },
    { sentence: 'They run a small shop.', translation: 'Zij runnen een kleine winkel.' },
    { sentence: 'He runs fast.', translation: 'Hij rent snel.' },
    { sentence: 'We run tests.', translation: 'Wij voeren tests uit.' },
  ],
};

function backendResult(
  source: typeof fortuinlijkePayload | typeof runPayload,
  word: string,
): Record<string, unknown> {
  const { lexical, entry } = source;
  return {
    word,
    lemma: lexical.lemma,
    language: source.source_language,
    meanings: [{
      part_of_speech: lexical.part_of_speech,
      definition: lexical.definition,
      source: 'AI',
    }],
    examples: source.examples.map((example) => ({
      sentence: example.sentence,
      translation: example.translation,
    })),
    sense_summary: lexical.definition,
    senseNote: source.sense_note,
    lexical: {
      lemma: lexical.lemma,
      unit: lexical.unit,
      unitKind: lexical.unit_kind,
      partOfSpeech: lexical.part_of_speech,
      definition: lexical.definition,
      equivalents: lexical.equivalents,
      candidateId: lexical.candidate_id,
      provenance: 'ai-generated',
    },
    entry: {
      part_of_speech: lexical.part_of_speech,
      cefr: entry.cefr,
      mood: entry.mood,
      transitivity: entry.transitivity,
      register: entry.register,
      definition: lexical.definition,
      equivalents: lexical.equivalents,
      conjugation: entry.conjugation,
      collocations: entry.collocations,
      synonyms: entry.synonyms,
    },
  };
}

const reviewLog = {
  id: 'e2e-review-keep', wordId: 'review-keep', term: 'keep', rating: 'good', state: 1,
  due: '2027-01-01T00:00:00.000Z', stability: 1, difficulty: 1, scheduledDays: 1,
  reviewedAt: '2026-01-01T00:00:00.000Z',
};

async function startTestServer(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<!doctype html><html><body><p id="sentence">${PAGE_TEXT}</p></body></html>`);
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address() as AddressInfo;
  return {
    origin: `http://localhost:${address.port}`,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

async function launchExtension(extensionDir: string, profileDir: string) {
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium', headless: true,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-sandbox',
    ],
  });
  const worker = context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  return { context, worker };
}

async function seedSettings(worker: Worker, sendContext: boolean): Promise<void> {
  await worker.evaluate(async (sharedContext) => {
    await chrome.storage.local.set({
      'vocabuild:settings': {
        enabled: true, learningLanguage: 'nl', translationLanguage: 'en',
        sendContext: sharedContext, groqApiKey: 'e2e-test-key', aiProvider: 'groq',
        aiModel: 'openai/gpt-oss-120b', fastMode: false, analytics: true,
      },
    });
    await chrome.storage.sync.set({ targetLang: 'en', enabled: true });
  }, sendContext);
}

async function mockProvider(context: BrowserContext, calls: unknown[]): Promise<void> {
  // Normal lookups now cross the FastAPI boundary. Return the same normalized
  // result that the backend would produce, and capture the backend request.
  await context.route(/^http:\/\/localhost:8000\/lookup/, async (route) => {
    const payload = route.request().postDataJSON() as {
      word: string;
      sentence?: string;
      context?: string;
      target_lang?: string;
      example_count?: 2 | 5;
    };
    calls.push(payload);
    const source = payload.word === 'run' ? runPayload : fortuinlijkePayload;
    const result = backendResult(source, payload.word);
    if (payload.example_count === 2) {
      (result.examples as unknown[]).splice(2);
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(result),
    });
  });
  // Only external HTTPS traffic is intercepted. Localhost pages and
  // chrome-extension:// module imports must remain untouched.
  await context.route(/^https:\/\//, async (route) => {
    const url = route.request().url();
    if (url.includes('wiktionary.org')) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return;
    }
    if (url.includes('api.groq.com')) {
      const body = route.request().postDataJSON() as { messages?: Array<{ content?: string }> };
      calls.push(body);
      const user = providerUser(body);
      const payload = user.word === 'run' ? runPayload : fortuinlijkePayload;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
      });
      return;
    }
    await route.abort();
  });
}

function providerUser(call: unknown): Record<string, unknown> {
  const body = call as Record<string, unknown> & { messages?: Array<{ content?: string }> };
  if (body.messages) {
    return JSON.parse(body.messages[1]?.content ?? '{}') as Record<string, unknown>;
  }
  return body;
}

async function selectWord(page: Page, word: string, origin: string, pageText = PAGE_TEXT): Promise<void> {
  await page.goto(`${origin}/`);
  // Content scripts run at document_idle; do not dispatch before their listener exists.
  await page.waitForTimeout(1000);
  await page.evaluate(({ selected, text: nextText }) => {
    const paragraph = document.getElementById('sentence');
    if (!paragraph) throw new Error('Missing test paragraph');
    paragraph.textContent = nextText;
    const text = paragraph.firstChild;
    if (!text?.textContent) throw new Error('Missing test sentence');
    const start = text.textContent.indexOf(selected);
    if (start < 0) throw new Error(`Missing selected word: ${selected}`);
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + selected.length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    paragraph.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
  }, { selected: word, text: pageText });
}

async function shadowText(page: Page, host: string): Promise<string> {
  return page.locator(host).evaluate((element) => element.shadowRoot?.textContent ?? '');
}

async function openHistory(worker: Worker): Promise<void> {
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active test tab');
    await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_HISTORY_DRAWER' });
  });
}

async function readIdbStore(worker: Worker, storeName: string): Promise<Record<string, unknown>[]> {
  return worker.evaluate(async (name) => {
    const database = await new Promise<IDBDatabase>((resolveOpen, rejectOpen) => {
      const request = indexedDB.open('vocabuild-vocab');
      request.onsuccess = () => resolveOpen(request.result);
      request.onerror = () => rejectOpen(request.error);
    });
    if (!database.objectStoreNames.contains(name)) {
      database.close();
      return [];
    }
    const rows = await new Promise<Record<string, unknown>[]>((resolveRows, rejectRows) => {
      const request = database.transaction(name, 'readonly').objectStore(name).getAll();
      request.onsuccess = () => resolveRows(request.result as Record<string, unknown>[]);
      request.onerror = () => rejectRows(request.error);
    });
    database.close();
    return rows;
  }, storeName);
}

async function readLocalStorage(worker: Worker): Promise<Record<string, unknown>> {
  return worker.evaluate(async () => await chrome.storage.local.get(null));
}

async function readMetrics(context: BrowserContext, worker: Worker): Promise<unknown> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/src/popup/index.html`);
    return await page.evaluate(async () => await chrome.runtime.sendMessage({ type: 'GET_AI_METRICS' }));
  } finally {
    await page.close();
  }
}

async function cacheKeyForPrompt(call: unknown, promptVersion: string): Promise<string> {
  const versions = JSON.parse(await readFile(resolve('../shared/lookup-version.json'), 'utf8')) as {
    contractVersion: string;
  };
  const config = resolveAIProviderConfig({
    aiProvider: 'groq',
    aiModel: 'openai/gpt-oss-120b',
    groqApiKey: 'e2e-test-key',
    providerApiKey: '',
    providerBaseUrl: '',
  });
  const user = providerUser(call);
  const normalize = (value: unknown) => String(value ?? '').normalize('NFC').trim();
  // Mirror the service worker's full, context-sharing cache identity while
  // using the backend request captured at the HTTP boundary.
  const serialized = JSON.stringify([
    versions.contractVersion,
    promptVersion,
    config.provider,
    config.model,
    providerCacheIdentity(config),
    'lookup:2048-3072:low',
    'full',
    (user.example_count as 2 | 5 | undefined) ?? 5,
    true,
    '',
    normalize(user.word),
    normalize(user.sentence),
    normalize(user.context),
    user.target_lang,
  ]);
  return `lookup:v3:${createHash('sha256').update(serialized).digest('hex')}`;
}

test.setTimeout(90_000);

test('loaded MV3 lookup preserves identity, cache versions, and context privacy', async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'vocabuild-e2e-'));
  const extensionDir = join(temporaryRoot, 'extension');
  const profileDir = join(temporaryRoot, 'profile');
  await cp(resolve('dist'), extensionDir, { recursive: true });
  const testServer = await startTestServer();
  let context: BrowserContext | undefined;
  let worker: Worker | undefined;
  const providerCalls: unknown[] = [];

  try {
    const launched = await launchExtension(extensionDir, profileDir);
    context = launched.context;
    worker = launched.worker;
    await seedSettings(worker, true);
    await mockProvider(context, providerCalls);
    const page = await context.newPage();
    await selectWord(page, 'fortuinlijke', testServer.origin);

    await expect(page.locator('vocabuild-root')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => shadowText(page, 'vocabuild-root'), { timeout: 15_000 })
      .toContain('fortunate');
    const cardText = await shadowText(page, 'vocabuild-root');
    expect(cardText).toContain('less fortunate');
    expect(providerCalls).toHaveLength(1);
    expect(providerUser(providerCalls[0])).toMatchObject({ word: 'fortuinlijke', sentence: SENTENCE });
    expect(String(providerUser(providerCalls[0]).context)).toContain('Additional context');

    await page.getByRole('button', { name: 'Save word' }).click();
    await expect(page.getByRole('button', { name: 'Remove saved word' })).toBeVisible();
    const wordsBefore = await readIdbStore(worker, 'words');
    expect(wordsBefore.some((word) => word.lemma === 'fortuinlijk')).toBe(true);

    await openHistory(worker);
    await expect(page.locator('vocabuild-history-root')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => shadowText(page, 'vocabuild-history-root'), { timeout: 15_000 })
      .toContain('fortuinlijke');
    const historyBefore = await readIdbStore(worker, 'history');
    const historyEntry = historyBefore.find((entry) => {
      const result = entry.result as { lexical?: { lemma?: string } } | undefined;
      return result?.lexical?.lemma === 'fortuinlijk';
    });
    expect(historyEntry?.identityKey).toEqual(expect.any(String));
    const identityKey = historyEntry?.identityKey as string;

    await worker.evaluate(async (entry) => {
      await chrome.storage.local.set({ 'vocabuild:review-logs': [entry] });
    }, reviewLog);
    const oldStorage = await readLocalStorage(worker);
    const oldCacheKeys = Object.keys(oldStorage).filter((key) => key.startsWith('lookup:v3:'));

    const versions = JSON.parse(await readFile(resolve('../shared/lookup-version.json'), 'utf8')) as {
      contractVersion: string;
      promptVersion: string;
    };
    const currentKey = await cacheKeyForPrompt(providerCalls[0], versions.promptVersion);
    expect(currentKey).toBe(oldCacheKeys[0]);
    const previousPrompt = `${versions.promptVersion}-previous`;
    const previousKey = await cacheKeyForPrompt(providerCalls[0], previousPrompt);
    const currentEnvelope = oldStorage[currentKey] as Record<string, unknown>;
    const previousEnvelope = { ...currentEnvelope, promptVersion: previousPrompt };
    // Simulate the entry written by the previous prompt version. Removing the
    // current entry forces a miss; the old entry must not be reused.
    await worker.evaluate(async ({ current, previous }) => {
      await chrome.storage.local.set({ [previous.key]: previous.envelope });
      await chrome.storage.local.remove(current.key);
    }, {
      current: { key: currentKey },
      previous: { key: previousKey, envelope: previousEnvelope },
    });

    // Restart the persistent browser without changing its path/profile. Saved
    // vocabulary, history identity, and review logs must all survive.
    await context.close();
    context = undefined;
    const relaunched = await launchExtension(extensionDir, profileDir);
    context = relaunched.context;
    worker = relaunched.worker;
    await mockProvider(context, providerCalls);

    const wordsAfter = await readIdbStore(worker, 'words');
    expect(wordsAfter.some((word) => word.lemma === 'fortuinlijk')).toBe(true);
    const historyAfter = await readIdbStore(worker, 'history');
    expect(historyAfter.some((entry) => entry.identityKey === identityKey)).toBe(true);
    expect((await readLocalStorage(worker))['vocabuild:review-logs']).toEqual([reviewLog]);

    const pageAfterRestart = await context.newPage();
    await selectWord(pageAfterRestart, 'fortuinlijke', testServer.origin);
    await expect.poll(() => shadowText(pageAfterRestart, 'vocabuild-root'), { timeout: 15_000 })
      .toContain('fortunate');
    const newStorage = await readLocalStorage(worker);
    const newCacheKeys = Object.keys(newStorage).filter((key) => key.startsWith('lookup:v3:'));
    expect(providerCalls).toHaveLength(2);
    expect(newCacheKeys).toEqual(expect.arrayContaining([...oldCacheKeys, previousKey]));
    expect(newCacheKeys).toContain(currentKey);
    expect(newCacheKeys.length).toBeGreaterThan(oldCacheKeys.length);

    await seedSettings(worker, false);
    const deniedPage = await context.newPage();
    await selectWord(deniedPage, 'run', testServer.origin, `Please run the program. ${DENIED_SECRET}`);
    await expect.poll(() => shadowText(deniedPage, 'vocabuild-root'), { timeout: 15_000 })
      .toContain('execute');
    const deniedCall = providerCalls.at(-1);
    expect(providerUser(deniedCall)).toMatchObject({ word: 'run', sentence: '', context: '' });
    expect(JSON.stringify(deniedCall)).not.toContain(DENIED_SECRET);
    expect(JSON.stringify(await readMetrics(context, worker))).not.toContain(DENIED_SECRET);
    expect(JSON.stringify(await readLocalStorage(worker))).not.toContain(DENIED_SECRET);
    expect((await readIdbStore(worker, 'words')).some((word) => word.lemma === 'fortuinlijk')).toBe(true);
    expect((await readLocalStorage(worker))['vocabuild:review-logs']).toEqual([reviewLog]);
  } finally {
    await context?.close();
    await testServer.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
