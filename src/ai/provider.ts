/**
 * The one door to the LLM (CLAUDE.md §10). Server only: import it from src/server or src/ai, never from a client component.
 *
 * `structuredCall` sends one request with a JSON-schema output format, a 10 s
 * timeout and one retry, and returns the parsed object, or `null` on any failure
 * (no key, timeout, refusal, bad output, network). Callers always have a
 * deterministic fallback, so a null is never an error for the user (rule 11).
 *
 * Only AI_PROVIDER=anthropic calls out. `mock` (the default) never touches the
 * network; `bedrock` and `foundry` are P2 and not built, so they behave like mock.
 * The API key is read by the SDK from the server environment (.env.local) and
 * never reaches the browser (rule 15).
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { aiConfig } from '@/lib/config';

let client: Anthropic | undefined;
function getClient(timeoutMs: number): Anthropic {
  client ??= new Anthropic({ timeout: timeoutMs, maxRetries: 1 });
  return client;
}

/** True when live calls are configured. Never throws. */
export function liveAiEnabled(): boolean {
  return aiConfig().provider === 'anthropic';
}

export interface StructuredCall<S extends z.ZodType> {
  model: string;
  system: string;
  user: string;
  schema: S;
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high';
  /** Label for logs. */
  job: string;
}

export async function structuredCall<S extends z.ZodType>(call: StructuredCall<S>): Promise<z.infer<S> | null> {
  if (!liveAiEnabled()) return null;
  const { timeoutMs } = aiConfig();
  try {
    const response = await getClient(timeoutMs).messages.parse({
      model: call.model,
      max_tokens: call.maxTokens ?? 4000,
      system: call.system,
      messages: [{ role: 'user', content: call.user }],
      output_config: { effort: call.effort ?? 'low', format: zodOutputFormat(call.schema) },
    });
    if (response.stop_reason !== 'end_turn') {
      console.warn(`[ai:${call.job}] stopped with ${response.stop_reason}; using the fallback`);
      return null;
    }
    return response.parsed_output ?? null;
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) console.warn(`[ai:${call.job}] no valid API key; using the fallback`);
    else if (err instanceof Anthropic.RateLimitError) console.warn(`[ai:${call.job}] rate limited; using the fallback`);
    // A connection error or timeout is an APIError with no HTTP status: name it instead.
    else if (err instanceof Anthropic.APIError) console.warn(`[ai:${call.job}] API error ${err.status ?? err.name}; using the fallback`);
    else console.warn(`[ai:${call.job}] call failed (${err instanceof Error ? err.message : 'unknown'}); using the fallback`);
    return null;
  }
}
