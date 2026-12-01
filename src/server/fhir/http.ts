/** Request → FHIR inputs and FhirResult → Response, shared by the /api/fhir route handlers. */
import { ensureClockLoop, wallClockMs } from '@/server/clock';
import { ensureScenarioRunner } from '@/server/scenario';
import { clientKey, takeToken, type RateLimitOptions } from '@/server/ratelimit';
import { getState } from '@/server/store';
import type { AppState } from '@/lib/types';
import { outcome, search, type FhirResult } from './search';

/** R4 http.html: the formal MIME type, always UTF-8. */
export const FHIR_JSON = 'application/fhir+json; charset=utf-8';

export function fhirResponse({ status, body }: FhirResult, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': FHIR_JSON, 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

/** Run a handler; an unexpected error becomes a 500 OperationOutcome instead of an empty 500. */
export async function safely(handler: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await handler();
  } catch (err) {
    console.error('FHIR request failed', err);
    return fhirResponse(outcome(500, 'exception', 'The server could not answer this request.'));
  }
}

const firstValue = (v: string | null) => v?.split(',')[0]?.trim() || undefined;
/** A DNS name, IPv4 address or bracketed IPv6 literal (RFC 3986), with an optional port. */
const HOST_RE = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/**
 * The FHIR service base the client used, e.g. https://demo.example.org/api/fhir. Next builds
 * request.url from the address it listens on, so the host comes from X-Forwarded-Host or Host
 * (validated; it is only echoed back to the same client, in a no-store response).
 */
export function fhirBase(request: Request): string {
  const url = new URL(request.url);
  const proto = firstValue(request.headers.get('x-forwarded-proto'));
  const scheme = proto === 'http' || proto === 'https' ? proto : url.protocol.replace(/:$/, '');
  const host = firstValue(request.headers.get('x-forwarded-host')) ?? firstValue(request.headers.get('host'));
  return `${scheme}://${host && HOST_RE.test(host) ? host : url.host}/api/fhir`;
}

/**
 * Query parameters with '+' kept literal (RFC 3986), so `_format=application/fhir+json` and
 * date offsets like `+05:30` survive. URLSearchParams alone would read '+' as a space.
 */
export function fhirParams(request: Request): URLSearchParams {
  return new URLSearchParams(new URL(request.url).search.replace(/\+/g, '%2B'));
}

/** `Prefer: handling=strict` (R4 search.html): unknown search parameters become a 400. */
export function prefersStrict(request: Request): boolean {
  const prefer = request.headers.get('prefer') ?? '';
  return prefer.split(/[,;]/).some((p) => /^\s*handling\s*=\s*"?strict"?\s*$/i.test(p));
}

/** Same start-up as GET /api/state, so a FHIR request alone keeps the sim clock running. */
export function liveState(): AppState {
  ensureClockLoop();
  ensureScenarioRunner();
  return getState();
}

/** The export is read-only: every write method gets a 405 with an OperationOutcome. */
export function readOnly(): Response {
  return fhirResponse(outcome(405, 'not-supported', 'This FHIR export is read-only. Use GET, or POST [type]/_search.'), { Allow: 'GET' });
}

/** POST _search is a public POST route (rule 15): its own buckets, so it never drains the patient limit. */
const FHIR_POST_LIMIT: RateLimitOptions = { capacity: 60, refillPerMin: 60 };
const FHIR_POST_GLOBAL_LIMIT: RateLimitOptions = { capacity: 300, refillPerMin: 300 };
const MAX_FORM_BYTES = 8 * 1024;

/**
 * POST [base]/[type]/_search (R4 http.html: servers that support search SHALL also support a
 * POST based search). Body parameters (application/x-www-form-urlencoded) join the URL's.
 */
export async function postSearch(request: Request, type: string): Promise<Response> {
  const wall = wallClockMs();
  let limit = takeToken(`fhir:${clientKey(request.headers)}`, wall, FHIR_POST_LIMIT);
  if (limit.ok) limit = takeToken('fhir:global', wall, FHIR_POST_GLOBAL_LIMIT);
  if (!limit.ok) {
    return fhirResponse(outcome(429, 'throttled', 'Too many requests. Please wait a moment.'), { 'Retry-After': String(limit.retryAfterSec) });
  }
  if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') ?? '')) {
    return fhirResponse(outcome(415, 'not-supported', 'POST _search takes an application/x-www-form-urlencoded body.'));
  }
  if (Number(request.headers.get('content-length') ?? 0) > MAX_FORM_BYTES) {
    return fhirResponse(outcome(413, 'too-long', 'The search body is too large.'));
  }
  const form = await request.text();
  if (new TextEncoder().encode(form).length > MAX_FORM_BYTES) {
    return fhirResponse(outcome(413, 'too-long', 'The search body is too large.'));
  }
  const params = fhirParams(request);
  for (const [name, value] of new URLSearchParams(form)) params.append(name, value);
  return fhirResponse(search(liveState(), {
    base: fhirBase(request), type, params, strict: prefersStrict(request), accept: request.headers.get('accept'),
  }));
}
