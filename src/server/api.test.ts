/** The route handlers, called directly with Request objects. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/actions/route';
import { GET } from '@/app/api/state/route';
import { stopClockLoop } from './clock';
import { GLOBAL_RATE_KEY, clientKey, resetRateLimitsForTests } from './ratelimit';
import { getState, resetStoreForTests } from './store';
import { MARCUS_TEXT, MARCUS_TOKEN } from './test-helpers';

const BASE = 'http://localhost:3101';

function post(body: unknown, ip = '10.0.0.1') {
  return POST(new Request(`${BASE}/api/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
}

beforeEach(() => { resetStoreForTests(); resetRateLimitsForTests(); });
afterEach(() => { vi.useRealTimers(); });
afterAll(() => stopClockLoop());

/**
 * Freeze the wall clock the rate limiter reads, so buckets cannot refill mid-test. Without it the
 * global bucket (2 tokens a second) refilled while 120 requests ran under a loaded parallel suite.
 */
const freezeWallClock = () => vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });

describe('GET /api/state', () => {
  it('returns state without history and log by default, and { unchanged } for the current version', async () => {
    const res = await GET(new Request(`${BASE}/api/state`));
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.version).toBe(getState().version);
    expect(body.state.scanners).toHaveLength(6);
    expect(body.state.history).toBeUndefined();
    expect(body.state.log).toBeUndefined();

    const same = await (await GET(new Request(`${BASE}/api/state?v=${body.version}`))).json();
    expect(same).toEqual({ unchanged: true, version: body.version });
    const stale = await (await GET(new Request(`${BASE}/api/state?v=${body.version - 1}`))).json();
    expect(stale.state).toBeDefined();
  });

  it('includes history and log on request', async () => {
    const body = await (await GET(new Request(`${BASE}/api/state?include=history,log`))).json();
    expect(body.state.history).toHaveLength(7);
    expect(body.state.log).toEqual([]);
  });
});

describe('POST /api/actions', () => {
  it('dispatches a patient submission, logs it as the patient, and returns version and result', async () => {
    const v0 = getState().version;
    const res = await post({ actor: 'Dana K.', action: { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, version: v0 + 1, result: { submissionId: 'sub-0006', concernIds: ['c-0006'] } });
    expect(getState().log.at(-1)!.actor).toBe('patient');
    const state = await (await GET(new Request(`${BASE}/api/state`))).json();
    expect(state.state.concerns.at(-1)).toMatchObject({ id: 'c-0006', category: 'claustrophobia_anxiety' });
  });

  it('400 on invalid JSON or an invalid action (with zod issues)', async () => {
    expect((await post('{not json')).status).toBe(400);
    const res = await post({ actor: 'patient', action: { type: 'concern.submit', token: MARCUS_TOKEN, text: 'x'.repeat(601) } });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it('413 on a body over 8 KB', async () => {
    const res = await post({ actor: 'patient', action: { type: 'patient.open', token: MARCUS_TOKEN }, pad: 'x'.repeat(9000) });
    expect(res.status).toBe(413);
  });

  it('403 on server-only actions', async () => {
    const res = await post({ actor: 'presenter', action: { type: 'sim.tick', now: '2026-12-01T09:00:00-06:00' } });
    expect(res.status).toBe(403);
  });

  it('404 / 409 from the reducer', async () => {
    expect((await post({ actor: 'Omar F.', action: { type: 'concern.start', concernId: 'c-9999' } })).status).toBe(404);
    expect((await post({ actor: 'Kim L.', action: { type: 'gap.release', gapDecisionId: 'gd-none' } })).status).toBe(404);
    expect((await post({ actor: 'Kim L.', action: { type: 'concern.start', concernId: 'c-0004' } })).status).toBe(409);
  });

  it('429 after 20 public actions per minute from one IP; other IPs and staff actions are not limited', async () => {
    freezeWallClock();
    const open = { actor: 'patient', action: { type: 'patient.open', token: MARCUS_TOKEN } };
    for (let i = 0; i < 20; i++) expect((await post(open, '10.9.9.9')).status).toBe(200);
    const limited = await post(open, '10.9.9.9');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post(open, '10.9.9.8')).status).toBe(200);
    expect((await post({ actor: 'presenter', action: { type: 'sim.speed', speed: 60 } }, '10.9.9.9')).status).toBe(200);
  });

  it('429 after 120 public actions per minute in total, even when every request claims a new X-Forwarded-For (#12)', async () => {
    freezeWallClock();
    const open = { actor: 'patient', action: { type: 'patient.open', token: MARCUS_TOKEN } };
    for (let i = 0; i < 120; i++) expect((await post(open, `10.1.${i >> 8}.${i & 255}`)).status).toBe(200);
    const limited = await post(open, '10.2.0.1');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // A client key can never be the global bucket's key.
    expect(clientKey(new Headers({ 'x-forwarded-for': GLOBAL_RATE_KEY }))).not.toBe(GLOBAL_RATE_KEY);
    // Staff actions are not limited.
    expect((await post({ actor: 'presenter', action: { type: 'sim.speed', speed: 60 } }, '10.2.0.2')).status).toBe(200);
  });
});
