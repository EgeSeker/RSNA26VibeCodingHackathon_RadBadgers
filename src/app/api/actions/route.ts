/**
 * POST /api/actions   body: { actor, action }   (CLAUDE.md §5, rules 10 and 15)
 *
 * 413 body over 8 KB · 400 not JSON or not a valid ActionEnvelope (zod issues
 * included) or a DispatchError 400 · 403 server-only action · 404 / 409 from the
 * reducer · 429 rate limit on public actions (per client IP, plus one global bucket
 * for all public actions, because the client controls X-Forwarded-For without a proxy).
 * 200 → { ok: true, version, result }.
 *
 * Responses are JSON only, so patient free text is never echoed into HTML.
 */
import {
  ActionEnvelopeSchema, PUBLIC_ACTION_TYPES, SERVER_ONLY_ACTION_TYPES, type ActionType,
} from '@/lib/actions';
import { ensureScenarioRunner } from '@/server/scenario';
import { ensureClockLoop, wallClockMs } from '@/server/clock';
import { DispatchError } from '@/server/errors';
import { GLOBAL_RATE_KEY, PUBLIC_GLOBAL_RATE_LIMIT, clientKey, takeToken } from '@/server/ratelimit';
import { dispatch } from '@/server/store';
import { afterSubmit } from '@/server/triage';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 8 * 1024;
const SERVER_ONLY = new Set<ActionType>(SERVER_ONLY_ACTION_TYPES);
const PUBLIC = new Set<ActionType>(PUBLIC_ACTION_TYPES);

function fail(status: number, error: string, extra: Record<string, unknown> = {}, headers?: HeadersInit) {
  return Response.json({ ok: false, error, ...extra }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export async function POST(request: Request) {
  ensureClockLoop();
  ensureScenarioRunner();

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return fail(413, 'Request body is too large');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return fail(413, 'Request body is too large');

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail(400, 'Request body must be JSON');
  }

  const parsed = ActionEnvelopeSchema.safeParse(body);
  if (!parsed.success) return fail(400, 'Invalid action', { issues: parsed.error.issues });
  const { action } = parsed.data;

  if (SERVER_ONLY.has(action.type)) return fail(403, `${action.type} can only be dispatched by the server`);

  let actor = parsed.data.actor;
  if (PUBLIC.has(action.type)) {
    const wall = wallClockMs();
    let limit = takeToken(clientKey(request.headers), wall);
    if (limit.ok) limit = takeToken(GLOBAL_RATE_KEY, wall, PUBLIC_GLOBAL_RATE_LIMIT);
    if (!limit.ok) return fail(429, 'Too many requests. Please wait a moment.', {}, { 'Retry-After': String(limit.retryAfterSec) });
    actor = 'patient';   // public actions are logged as the patient, whatever the body claims
  }

  try {
    const { state, result } = dispatch(action, actor);
    afterSubmit(state, action, result);
    return Response.json({ ok: true, version: state.version, result: result ?? null }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof DispatchError) return fail(err.status, err.message);
    console.error('dispatch failed', err);
    return fail(500, 'The action could not be applied');
  }
}
