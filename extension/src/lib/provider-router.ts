import type { AIProviderConfig } from './ai-policy';

export interface ProviderCompletionRequest {
  config: AIProviderConfig;
  systemPrompt: string;
  userPayload: unknown;
  schema?: unknown;
  schemaName?: string;
  maxCompletionTokens?: number;
  reasoningEffort?: 'low' | 'medium';
  includeReasoning?: boolean;
}

/** Construct only fields supported by the selected OpenAI-compatible endpoint. */
export function providerRequestBody(request: ProviderCompletionRequest): Record<string, unknown> {
  const { config } = request;
  const capabilities = config.capabilities;
  // Endpoints without JSON-schema support still need the contract in the prompt.
  const schemaPrompt =
    request.schema !== undefined && capabilities.structuredJson !== 'schema'
      ? `\n\nReturn JSON matching this schema:\n${JSON.stringify(request.schema)}`
      : '';
  const body: Record<string, unknown> = {
    model: config.model,
    stream: false,
    [capabilities.tokenLimitParameter]: request.maxCompletionTokens ?? 2048,
    messages: [
      { role: 'system', content: `${request.systemPrompt}${schemaPrompt}` },
      { role: 'user', content: JSON.stringify(request.userPayload) },
    ],
  };
  if (capabilities.reasoning) {
    body.reasoning_effort = request.reasoningEffort ?? 'low';
    body.include_reasoning = request.includeReasoning ?? false;
  }
  if (request.schema !== undefined && capabilities.structuredJson === 'schema') {
    body.response_format = {
      type: 'json_schema',
      json_schema: { name: request.schemaName ?? 'response', strict: true, schema: request.schema },
    };
  } else if (capabilities.structuredJson === 'object') {
    body.response_format = { type: 'json_object' };
  }
  return body;
}

/** Exact configured endpoint only; local requests have no hosted fallback. */
export async function routeProviderCompletion(
  request: ProviderCompletionRequest,
  signal: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (request.config.apiKey) headers.Authorization = `Bearer ${request.config.apiKey}`;
  return fetch(`${request.config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(providerRequestBody(request)),
    signal,
  });
}
