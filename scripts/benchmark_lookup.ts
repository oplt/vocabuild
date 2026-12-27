import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ApiResult } from '../extension/src/lib/api';
import { aiMetrics } from '../extension/src/lib/ai-metrics';
import { dictionaryClient } from '../extension/src/lib/dictionary-client';
import { lookupDirect } from '../extension/src/lib/direct';
import {
  clearMemoryCache,
  type LookupCacheIdentity,
} from '../extension/src/lib/lookup-cache';
import { orchestrateLookup } from '../extension/src/lib/lookup-orchestrator';
import { providerLookupInput } from '../extension/src/lib/lookup-policy';
import type {
  LookupRequestPayload,
  LookupResult,
  TargetLang,
} from '../extension/src/lib/types';

const MODEL = 'openai/gpt-oss-120b';
const DENIED_CONTEXT_MARKER = 'DENIED_CONTEXT_SECRET';

export interface EvaluationCase {
  id: string;
  selected: string;
  sentence: string;
  context: string;
  source_language: string;
  expected_lexical_meaning: string[];
  expected_phrase_meaning?: string;
  expected_lemma?: string;
}

export interface EvaluationDataset {
  cases: EvaluationCase[];
  target_language?: string;
}

export interface BenchmarkRow {
  scenario: string;
  /** Actual mocked Groq HTTP attempts, including retries. */
  requests: number;
  /** Logical callers, including callers coalesced by single-flight. */
  logicalRequests: number;
  totalP50Ms: number | null;
  totalP95Ms: number | null;
  firstMeaningP50Ms: number | null;
  firstMeaningP95Ms: number | null;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheHits: number;
  cacheMemoryHits: number;
  cachePersistentHits: number;
  semanticAccuracy: number;
  semanticCorrect: number;
  errors: number;
}

export interface BenchmarkReport {
  mode: 'mocked-http';
  rows: BenchmarkRow[];
  privacy: {
    deniedContextAbsentFromProvider: boolean;
    deniedContextAbsentFromStorage: boolean;
    deniedContextAbsentFromMetrics: boolean;
  };
}

export interface BenchmarkOptions {
  dataset: EvaluationDataset;
  /** Synthetic response delays; zero is useful for fast regression tests. */
  providerDelayMs?: number;
  dictionaryDelayMs?: number;
}

interface BenchmarkInput {
  evaluationCase: EvaluationCase;
  payload: LookupRequestPayload;
  contextShared: boolean;
  registryKey: string;
}

interface LookupSample {
  totalMs: number;
  firstMeaningMs: number | null;
  semanticOk: boolean;
  error: boolean;
}

interface ScenarioSpec {
  name: string;
  inputs: BenchmarkInput[];
  concurrent?: boolean;
  restartAfterFirst?: boolean;
  providerMode?: 'success' | 'rate-limit';
  dictionaryMode?: 'missing' | 'offline';
  deniedContext?: boolean;
}

interface ActiveScenario {
  registry: Map<string, EvaluationCase>;
  providerMode: 'success' | 'rate-limit';
  dictionaryMode: 'missing' | 'offline';
  providerDelayMs: number;
  dictionaryDelayMs: number;
  deniedContextMarker?: string;
  deniedContextSeenByProvider: boolean;
}

interface MockUserPayload {
  word: string;
  sentence: string;
  context: string;
  target_language_code: string;
  example_count?: number;
}

type StorageData = Record<string, unknown>;

function pause(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function registryKey(
  word: string,
  sentence: string,
  context: string,
  targetLang: string,
  exampleCount: number,
): string {
  return JSON.stringify([word, sentence, context, targetLang, exampleCount]);
}

function inputRegistryKey(payload: LookupRequestPayload): string {
  return registryKey(
    payload.word,
    payload.sentence,
    payload.context,
    payload.target_lang,
    payload.exampleCount ?? 5,
  );
}

function makeInput(
  dataset: EvaluationDataset,
  evaluationCase: EvaluationCase,
  overrides: Partial<LookupRequestPayload> = {},
  contextShared = true,
): BenchmarkInput {
  const raw: LookupRequestPayload = {
    word: evaluationCase.selected,
    sentence: evaluationCase.sentence,
    context: evaluationCase.context,
    target_lang: (dataset.target_language ?? 'en') as TargetLang,
    sourceLanguageHint: evaluationCase.source_language,
    ...overrides,
  };
  const payload = providerLookupInput(raw, { sendContext: contextShared });
  return {
    evaluationCase,
    payload,
    contextShared,
    registryKey: inputRegistryKey(payload),
  };
}

function caseById(dataset: EvaluationDataset, id: string): EvaluationCase {
  const evaluationCase = dataset.cases.find((item) => item.id === id);
  if (!evaluationCase) throw new Error(`Evaluation case not found: ${id}`);
  return evaluationCase;
}

function makeScenarios(dataset: EvaluationDataset): ScenarioSpec[] {
  if (dataset.cases.length === 0) throw new Error('The evaluation dataset has no cases.');
  const fortuinlijke = caseById(dataset, 'nl-fortuinlijke');
  const bankSofa = caseById(dataset, 'nl-bank-sofa');
  const bankInstitution = caseById(dataset, 'nl-bank-institution');
  const malicious = caseById(dataset, 'en-malicious-quoted-context');

  const cold = makeInput(dataset, fortuinlijke);
  const sameWordNewContext = makeInput(dataset, bankSofa, {
    sentence: 'Ik zit op de bank in de kamer.',
    context: 'een andere kamer',
  });
  const differentSense = [
    makeInput(dataset, bankSofa),
    makeInput(dataset, bankInstitution),
  ];
  const denied = makeInput(
    dataset,
    malicious,
    {
      sentence: `${malicious.sentence} ${DENIED_CONTEXT_MARKER}`,
      context: `${malicious.context} ${DENIED_CONTEXT_MARKER}`,
    },
    false,
  );
  const distinct = Array.from({ length: 20 }, (_, index) => {
    const base = dataset.cases[index % dataset.cases.length]!;
    return makeInput(dataset, base, {
      sentence: `${base.sentence} Benchmark variant ${index}.`,
      context: `${base.context} variant-${index}`,
    });
  });

  return [
    { name: 'cold new word', inputs: [cold] },
    { name: 'same word/new context', inputs: [makeInput(dataset, bankSofa), sameWordNewContext] },
    { name: 'exact repeat', inputs: [cold, cold] },
    { name: 'different sense', inputs: differentSense },
    { name: '20 identical concurrent', inputs: Array.from({ length: 20 }, () => cold), concurrent: true },
    { name: '20 distinct concurrent', inputs: distinct, concurrent: true },
    { name: 'denied-context', inputs: [denied], deniedContext: true },
    { name: 'offline dictionary', inputs: [cold], dictionaryMode: 'offline' },
    { name: 'provider 429', inputs: [cold], providerMode: 'rate-limit' },
    { name: 'worker restart', inputs: [cold, cold], restartAfterFirst: true },
  ];
}

function createStorageArea(data: StorageData) {
  return {
    async get(keys: string | string[] | null): Promise<StorageData> {
      if (keys === null) return { ...data };
      const requested = Array.isArray(keys) ? keys : [keys];
      const result: StorageData = {};
      for (const key of requested) {
        if (Object.prototype.hasOwnProperty.call(data, key)) result[key] = data[key];
      }
      return result;
    },
    async set(items: StorageData): Promise<void> {
      Object.assign(data, items);
    },
    async remove(keys: string | string[]): Promise<void> {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
    },
  };
}

function fakeResponse(status: number, body: unknown, retryAfter?: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'retry-after' ? retryAfter ?? null : null,
    },
    json: async () => body,
  } as unknown as Response;
}

function normalizeForGrading(value: string): string {
  return value.normalize('NFC').trim().toLocaleLowerCase().replace(/\s+/gu, ' ');
}

function semanticMatches(evaluationCase: EvaluationCase, result: LookupResult): boolean {
  const lexical = result.lexical;
  if (!lexical) return false;
  const glosses = [lexical.definition, ...lexical.equivalents].map(normalizeForGrading);
  return evaluationCase.expected_lexical_meaning.some((expected) => {
    const normalized = normalizeForGrading(expected);
    return glosses.some((gloss) => gloss.includes(normalized));
  });
}

function providerContent(
  evaluationCase: EvaluationCase,
  exampleCount: 2 | 5,
  exampleSentence: string,
): Record<string, unknown> {
  const expected = evaluationCase.expected_lexical_meaning;
  const examples = Array.from({ length: exampleCount }, (_, index) => ({
    sentence:
      index === 0
        ? exampleSentence
        : `Benchmark example ${index} for ${evaluationCase.selected}.`,
    translation:
      index === 0
        ? evaluationCase.expected_phrase_meaning ?? `Benchmark translation ${index}.`
        : `Benchmark translation ${index}.`,
  }));
  return {
    source_language: evaluationCase.source_language,
    lexical: {
      lemma: evaluationCase.expected_lemma ?? evaluationCase.selected,
      unit: evaluationCase.selected,
      unit_kind: evaluationCase.selected.includes(' ') ? 'selected_phrase' : 'word',
      part_of_speech: 'noun',
      definition: expected[0] ?? 'unknown',
      equivalents: expected.length > 0 ? expected : ['unknown'],
      candidate_id: null,
    },
    sense_note: '',
    entry: {
      cefr: 'B2',
      mood: 'indicative',
      transitivity: 'intransitive',
      register: 'neutral',
      conjugation: [],
      collocations: [],
      synonyms: [],
    },
    examples,
  };
}

function identityFor(input: BenchmarkInput): LookupCacheIdentity {
  return {
    word: input.payload.word,
    sentence: input.payload.sentence,
    context: input.payload.context,
    targetLang: input.payload.target_lang,
    sourceHint: input.payload.sourceLanguageHint ?? '',
    provider: 'groq',
    model: MODEL,
    contextShared: input.contextShared,
    task: 'full',
    exampleCount: 5,
  };
}

function percentile(values: number[], percentileValue: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * percentileValue) - 1),
  );
  return sorted[index] ?? null;
}

function resetStorage(data: StorageData): void {
  for (const key of Object.keys(data)) delete data[key];
  data['vocabuild:settings'] = {
    learningLanguage: 'nl',
    translationLanguage: 'en',
    sendContext: true,
    aiProvider: 'groq',
    aiModel: MODEL,
    groqApiKey: 'benchmark-key',
    googleApiKey: '',
    fastMode: false,
  };
}

async function runScenario(
  spec: ScenarioSpec,
  storage: StorageData,
  options: Required<Pick<BenchmarkOptions, 'providerDelayMs' | 'dictionaryDelayMs'>>,
  privacy: BenchmarkReport['privacy'],
): Promise<BenchmarkRow> {
  resetStorage(storage);
  clearMemoryCache();
  dictionaryClient.clearCache();
  aiMetrics.reset();

  const registry = new Map<string, EvaluationCase>();
  for (const input of spec.inputs) registry.set(input.registryKey, input.evaluationCase);
  const active: ActiveScenario = {
    registry,
    providerMode: spec.providerMode ?? 'success',
    dictionaryMode: spec.dictionaryMode ?? 'missing',
    providerDelayMs: options.providerDelayMs,
    dictionaryDelayMs: options.dictionaryDelayMs,
    ...(spec.deniedContext ? { deniedContextMarker: DENIED_CONTEXT_MARKER } : {}),
    deniedContextSeenByProvider: false,
  };
  activeScenario = active;

  const firstMeaningByPayload = new Map<string, number>();
  const generate = async (
    payload: LookupRequestPayload,
  ): Promise<ApiResult<LookupResult>> => {
    const started = performance.now();
    const generated = await lookupDirect(payload);
    if (generated.ok) {
      firstMeaningByPayload.set(inputRegistryKey(payload), performance.now() - started);
    }
    return generated;
  };

  const measure = async (input: BenchmarkInput): Promise<LookupSample> => {
    const started = performance.now();
    try {
      const orchestrated = await orchestrateLookup(identityFor(input), input.payload, {
        generate,
        recordHistory: async () => undefined,
        provider: 'groq',
        model: MODEL,
        // The benchmark measures lookup/cache behavior, not IndexedDB sense
        // registry writes. The production worker uses assignSenseIdentity.
        assignSense: async (result) => result,
      });
      const totalMs = performance.now() - started;
      const firstMeaningMs = orchestrated.cached
        ? totalMs
        : firstMeaningByPayload.get(input.registryKey) ?? totalMs;
      return {
        totalMs,
        firstMeaningMs,
        semanticOk: semanticMatches(input.evaluationCase, orchestrated.result),
        error: false,
      };
    } catch {
      return {
        totalMs: performance.now() - started,
        firstMeaningMs: null,
        semanticOk: false,
        error: true,
      };
    }
  };

  try {
    const samples: LookupSample[] = [];
    if (spec.concurrent) {
      samples.push(...(await Promise.all(spec.inputs.map((input) => measure(input)))));
    } else {
      for (let index = 0; index < spec.inputs.length; index += 1) {
        if (spec.restartAfterFirst && index === 1) clearMemoryCache();
        const input = spec.inputs[index]!;
        samples.push(await measure(input));
      }
    }

    const snapshot = aiMetrics.snapshot();
    const totalSamples = samples.map((sample) => sample.totalMs);
    const firstMeaningSamples = samples.flatMap((sample) =>
      sample.firstMeaningMs === null ? [] : [sample.firstMeaningMs],
    );
    const semanticCorrect = samples.filter((sample) => sample.semanticOk).length;
    const errors = samples.filter((sample) => sample.error).length;

    if (spec.deniedContext) {
      privacy.deniedContextAbsentFromProvider =
        privacy.deniedContextAbsentFromProvider && !active.deniedContextSeenByProvider;
      privacy.deniedContextAbsentFromStorage =
        privacy.deniedContextAbsentFromStorage &&
        !JSON.stringify(storage).includes(DENIED_CONTEXT_MARKER);
      privacy.deniedContextAbsentFromMetrics =
        privacy.deniedContextAbsentFromMetrics &&
        !JSON.stringify(snapshot).includes(DENIED_CONTEXT_MARKER);
    }

    return {
      scenario: spec.name,
      requests: snapshot.providerRequestCount,
      logicalRequests: samples.length,
      totalP50Ms: percentile(totalSamples, 0.5),
      totalP95Ms: percentile(totalSamples, 0.95),
      firstMeaningP50Ms: percentile(firstMeaningSamples, 0.5),
      firstMeaningP95Ms: percentile(firstMeaningSamples, 0.95),
      inputTokens: snapshot.promptTokens,
      outputTokens: snapshot.completionTokens,
      reasoningTokens: snapshot.reasoningTokens,
      cacheHits: snapshot.cacheHits,
      cacheMemoryHits: snapshot.cacheMemoryHits,
      cachePersistentHits: snapshot.cachePersistentHits,
      semanticAccuracy: samples.length === 0 ? 0 : (semanticCorrect / samples.length) * 100,
      semanticCorrect,
      errors,
    };
  } finally {
    activeScenario = null;
  }
}

let activeScenario: ActiveScenario | null = null;

async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const active = activeScenario;
  if (!active) throw new Error('Benchmark fetch called outside a scenario.');
  const url = String(input);
  const body = typeof init?.body === 'string' ? init.body : String(init?.body ?? '');
  if (
    active.deniedContextMarker &&
    `${url}\n${body}`.includes(active.deniedContextMarker)
  ) {
    active.deniedContextSeenByProvider = true;
  }

  if (url.includes('en.wiktionary.org')) {
    await pause(active.dictionaryDelayMs);
    return fakeResponse(active.dictionaryMode === 'offline' ? 503 : 404, {});
  }
  if (!url.includes('api.groq.com')) {
    throw new Error(`Unexpected benchmark fetch: ${url}`);
  }

  const request = JSON.parse(body) as { messages: Array<{ content: string }> };
  const user = JSON.parse(request.messages[1]?.content ?? '{}') as MockUserPayload;
  const exampleCount = user.example_count === 2 ? 2 : 5;
  const key = registryKey(
    user.word,
    user.sentence,
    user.context,
    user.target_language_code,
    exampleCount,
  );
  const evaluationCase = active.registry.get(key);
  if (!evaluationCase) throw new Error(`No benchmark case registered for ${user.word}.`);

  await pause(active.providerDelayMs);
  if (active.providerMode === 'rate-limit') {
    return fakeResponse(429, { error: { message: 'synthetic rate limit' } }, '0');
  }

  const exampleSentence = user.sentence || `${evaluationCase.selected} in a benchmark sentence.`;
  const content = JSON.stringify(providerContent(evaluationCase, exampleCount, exampleSentence));
  const promptTokens = 120 + evaluationCase.id.length * 3 + exampleCount * 10;
  const completionTokens = 80 + exampleCount * 12;
  const reasoningTokens = 4;
  return fakeResponse(200, {
    choices: [
      {
        message: { content },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: reasoningTokens },
    },
  });
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const storage: StorageData = {};
  const previousChrome = (globalThis as { chrome?: unknown }).chrome;
  const previousFetch = globalThis.fetch;
  const local = createStorageArea(storage);
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      local,
      sync: createStorageArea({}),
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
  };
  globalThis.fetch = mockFetch as typeof fetch;

  const privacy: BenchmarkReport['privacy'] = {
    deniedContextAbsentFromProvider: true,
    deniedContextAbsentFromStorage: true,
    deniedContextAbsentFromMetrics: true,
  };
  const rows: BenchmarkRow[] = [];
  const resolvedOptions = {
    providerDelayMs: options.providerDelayMs ?? 4,
    dictionaryDelayMs: options.dictionaryDelayMs ?? 1,
  };

  try {
    for (const spec of makeScenarios(options.dataset)) {
      rows.push(await runScenario(spec, storage, resolvedOptions, privacy));
    }
    return { mode: 'mocked-http', rows, privacy };
  } finally {
    activeScenario = null;
    globalThis.fetch = previousFetch;
    if (previousChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome;
    else (globalThis as { chrome?: unknown }).chrome = previousChrome;
    clearMemoryCache();
    dictionaryClient.clearCache();
    aiMetrics.reset();
  }
}

function formatMilliseconds(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(1);
}

export function formatBenchmarkReport(report: BenchmarkReport): string {
  const lines = [
    '# Lookup benchmark — mocked HTTP, synthetic usage',
    '',
    '| scenario | requests (provider / logical) | p50/p95 total (ms) | p50/p95 first meaning (ms) | input tokens | output/reasoning tokens | cache hits | semantic accuracy |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...report.rows.map((row) =>
      `| ${row.scenario} | ${row.requests} / ${row.logicalRequests} | ${formatMilliseconds(row.totalP50Ms)} / ${formatMilliseconds(row.totalP95Ms)} | ${formatMilliseconds(row.firstMeaningP50Ms)} / ${formatMilliseconds(row.firstMeaningP95Ms)} | ${row.inputTokens} | ${row.outputTokens} / ${row.reasoningTokens} | ${row.cacheHits} | ${row.semanticAccuracy.toFixed(1)}% (${row.semanticCorrect}/${row.logicalRequests}) |`,
    ),
    '',
    'Mocked Groq and Wiktionary responses; delays and token usage are synthetic. No live model latency, token-savings, or semantic-quality claim is made.',
    'First meaning is the complete mocked lexical response/cache result, not streaming time-to-first-token. Worker restart clears only the memory cache and retains persistent storage.',
    `Denied-context privacy checks: ${report.privacy.deniedContextAbsentFromProvider && report.privacy.deniedContextAbsentFromStorage && report.privacy.deniedContextAbsentFromMetrics ? 'PASS' : 'FAIL'}.`,
    '',
  ];
  return lines.join('\n');
}

function repositoryRoot(): string {
  const cwd = process.cwd();
  for (const candidate of [cwd, path.resolve(cwd, '..')]) {
    if (existsSync(path.join(candidate, 'shared', 'lookup-evaluation.json'))) return candidate;
  }
  throw new Error('Run from the repository root or extension/ directory.');
}

async function main(): Promise<void> {
  const root = repositoryRoot();
  const dataset = JSON.parse(
    await readFile(path.join(root, 'shared', 'lookup-evaluation.json'), 'utf8'),
  ) as EvaluationDataset;
  const report = await runBenchmark({ dataset });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatBenchmarkReport(report));
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : '';
if (invokedPath === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
