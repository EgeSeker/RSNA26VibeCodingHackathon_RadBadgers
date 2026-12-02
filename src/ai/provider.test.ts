/**
 * structuredCall (src/ai/provider.ts) on failure: null and one clear log line, never a throw.
 * No network: the SDK's messages.parse is replaced by a stub that rejects.
 */
import Anthropic from '@anthropic-ai/sdk';
import { Messages } from '@anthropic-ai/sdk/resources/messages/messages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { structuredCall } from './provider';

const call = { job: 'test', model: 'claude-test', system: 's', user: 'u', schema: z.object({ ok: z.boolean() }) };

beforeEach(() => {
  vi.stubEnv('AI_PROVIDER', 'anthropic');
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test-not-a-key');
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('structuredCall failures', () => {
  it('names a connection error (an APIError with no HTTP status) instead of logging "undefined"', async () => {
    vi.spyOn(Messages.prototype, 'parse').mockRejectedValue(new Anthropic.APIConnectionError({ message: 'Connection error.' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await structuredCall(call)).toBeNull();
    expect(warn).toHaveBeenCalledWith('[ai:test] API error APIConnectionError; using the fallback');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('undefined');
  });

  it('names a timeout the same way', async () => {
    vi.spyOn(Messages.prototype, 'parse').mockRejectedValue(new Anthropic.APIConnectionTimeoutError());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await structuredCall(call)).toBeNull();
    expect(warn).toHaveBeenCalledWith('[ai:test] API error APIConnectionTimeoutError; using the fallback');
  });

  it('still logs the HTTP status for an API error that has one', async () => {
    vi.spyOn(Messages.prototype, 'parse').mockRejectedValue(new Anthropic.InternalServerError(500, undefined, 'boom', new Headers()));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await structuredCall(call)).toBeNull();
    expect(warn).toHaveBeenCalledWith('[ai:test] API error 500; using the fallback');
  });

  it('never calls out with AI_PROVIDER=mock', async () => {
    vi.stubEnv('AI_PROVIDER', 'mock');
    const parse = vi.spyOn(Messages.prototype, 'parse');
    expect(await structuredCall(call)).toBeNull();
    expect(parse).not.toHaveBeenCalled();
  });
});
