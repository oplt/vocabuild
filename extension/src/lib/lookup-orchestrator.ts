import type { ApiResult } from './api';
import { lookupDirect } from './direct';
import { assignSenseIdentity } from './sense-registry';
import type { LookupRequestPayload, LookupResult, TargetLang } from './types';
import {
  createSingleFlight,
  readLookupCache,
  writeLookupCache,
  lookupCacheKey,
  LOOKUP_CONTRACT_VERSION,
  LOOKUP_PROMPT_VERSION,
  type LookupCacheIdentity,
} from './lookup-cache';

export interface OrchestratedLookup {
  result: LookupResult;
  cached: boolean;
}

export interface OrchestratorDeps {
  generate: (payload: LookupRequestPayload) => Promise<ApiResult<LookupResult>>;
  recordHistory: (
    word: string,
    targetLang: TargetLang,
    result: LookupResult,
    options?: { touch?: boolean },
  ) => Promise<void>;
  provider: string;
  model: string;
  assignSense?: (result: LookupResult, targetLang: TargetLang) => Promise<LookupResult>;
}

const singleFlight = createSingleFlight<OrchestratedLookup>();

/**
 * Orchestrates a lookup through the complete miss pipeline inside a single
 * flight: cache recheck → generation → one persistent cache write → one
 * history event. Concurrent identical lookups share one provider call and
 * one persistence unit.
 */
export async function orchestrateLookup(
  identity: LookupCacheIdentity,
  providerPayload: LookupRequestPayload,
  deps: OrchestratorDeps,
): Promise<OrchestratedLookup> {
  const cacheKey = await lookupCacheKey(identity);

  return singleFlight(cacheKey, async () => {
    // Recheck persistent cache inside the flight — a concurrent request may
    // have just written it.
    const cached = await readLookupCache(cacheKey);
    if (cached) {
      await deps
        .recordHistory(providerPayload.word, identity.targetLang as TargetLang, cached.data, { touch: true })
        .catch((error: unknown) => {
          console.warn('[Vocabuild] Could not record cached lookup history.', error);
        });
      return { result: cached.data, cached: true };
    }

    const generated = await deps.generate(providerPayload);
    if (!generated.ok) {
      throw new OrchestratorError(generated.error.code, generated.error.message);
    }

    // One persistent cache write and one history event per logical lookup.
    const result = await (deps.assignSense ?? assignSenseIdentity)(generated.data, identity.targetLang as TargetLang);
    await writeLookupCache(cacheKey, result, identity.targetLang as TargetLang);
    await deps
      .recordHistory(providerPayload.word, identity.targetLang as TargetLang, result)
      .catch((error: unknown) => {
        console.warn('[Vocabuild] Could not record lookup history.', error);
      });

    return { result, cached: false };
  });
}

export class OrchestratorError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OrchestratorError';
  }
}

export { lookupDirect, LOOKUP_CONTRACT_VERSION, LOOKUP_PROMPT_VERSION };
