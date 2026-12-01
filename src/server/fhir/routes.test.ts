/**
 * The /api/fhir route handlers, called with Request objects: MIME type, caching, status codes,
 * URL decoding, the service base, POST _search, history and the base URL, read-only writes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as baseGet, POST as basePost } from '@/app/api/fhir/route';
import { GET as metadata, POST as postMetadata } from '@/app/api/fhir/metadata/route';
import { DELETE as deleteSearch, GET as searchRoute, POST as postType } from '@/app/api/fhir/[type]/route';
import { GET as readRoute, POST as postId, PUT as putRead } from '@/app/api/fhir/[type]/[id]/route';
import { GET as historyRoute } from '@/app/api/fhir/[type]/[id]/[...rest]/route';
import { stopClockLoop } from '../clock';
import { resetRateLimitsForTests } from '../ratelimit';
import { getState, resetStoreForTests } from '../store';
import { fhirBase, safely } from './http';

const ORIGIN = 'http://localhost:3101';
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

beforeEach(() => { resetStoreForTests(); resetRateLimitsForTests(); });
afterEach(() => { vi.useRealTimers(); });
afterAll(() => stopClockLoop());

async function expectFhir(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/fhir+json; charset=utf-8');
  expect(res.headers.get('cache-control')).toBe('no-store');
  return res.json();
}

const searchUrl = (path: string, init?: RequestInit) => {
  const type = path.split(/[/?]/)[0];
  return searchRoute(new Request(`${ORIGIN}/api/fhir/${path}`, init), params({ type }));
};

const postSearch = (type: string, body: string, contentType = 'application/x-www-form-urlencoded', ip = '10.0.0.1') =>
  postId(new Request(`${ORIGIN}/api/fhir/${type}/_search`, {
    method: 'POST', headers: { 'content-type': contentType, 'x-forwarded-for': ip }, body,
  }), params({ type, id: '_search' }));

describe('/api/fhir routes', () => {
  it('GET /metadata: CapabilityStatement with this server as the base', async () => {
    const body = await expectFhir(await metadata(new Request(`${ORIGIN}/api/fhir/metadata`)), 200);
    expect(body).toMatchObject({ resourceType: 'CapabilityStatement', fhirVersion: '4.0.1', implementation: { url: `${ORIGIN}/api/fhir` } });
    expect(body.date).toBe(getState().clock.now);
  });

  it('GET /<Type>: a searchset Bundle with absolute fullUrls and a self link of the parameters used', async () => {
    const body = await expectFhir(await searchUrl('Appointment?patient=pt-marcus&_count=5&foo=1'), 200);
    expect(body).toMatchObject({ resourceType: 'Bundle', type: 'searchset', total: 1 });
    expect(body.link).toEqual([{ relation: 'self', url: `${ORIGIN}/api/fhir/Appointment?patient=pt-marcus&_count=5` }]);
    expect(body.entry[0].fullUrl).toBe(`${ORIGIN}/api/fhir/Appointment/slot-marcus`);
    const empty = await expectFhir(await searchUrl('Task?_id=nope'), 200);
    expect(empty).toMatchObject({ total: 0 });
    expect('entry' in empty).toBe(false);
  });

  it("a literal '+' in the query stays a '+': _format=application/fhir+json and +hh:mm date offsets", async () => {
    await expectFhir(await metadata(new Request(`${ORIGIN}/api/fhir/metadata?_format=application/fhir+json`)), 200);
    await expectFhir(await searchUrl('Task?_format=application/fhir+json'), 200);
    await expectFhir(await readRoute(new Request(`${ORIGIN}/api/fhir/Patient/pt-elena?_format=application/fhir+json`), params({ type: 'Patient', id: 'pt-elena' })), 200);
    const plus = await expectFhir(await searchUrl('Appointment?date=2026-12-01T20:10:00+00:00&_id=slot-marcus'), 200);
    expect(plus.total).toBe(1);
    const encoded = await expectFhir(await searchUrl('Appointment?date=2026-12-01T20:10:00%2B00:00&_id=slot-marcus'), 200);
    expect(encoded.total).toBe(1);
  });

  it('Prefer: handling=strict turns an unknown parameter into a 400', async () => {
    const req = (prefer?: string) => searchUrl('Device?foo=1', prefer ? { headers: { prefer } } : {});
    await expectFhir(await req(), 200);
    await expectFhir(await req('handling=strict'), 400);
    await expectFhir(await req('return=minimal, handling="strict"'), 400);
    await expectFhir(await req('handling=lenient'), 200);
  });

  it('Accept: a client that takes no JSON gets a 406; browsers and curl get JSON', async () => {
    await expectFhir(await searchUrl('Device', { headers: { accept: 'application/fhir+xml' } }), 406);
    await expectFhir(await searchUrl('Device', { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }), 200);
    await expectFhir(await searchUrl('Device', { headers: { accept: '*/*' } }), 200);
  });

  it('GET /<Type>/<id>: the resource, or a 404 OperationOutcome; unknown types are 404 too', async () => {
    const ok = await expectFhir(await readRoute(new Request(`${ORIGIN}/api/fhir/Patient/pt-marcus`), params({ type: 'Patient', id: 'pt-marcus' })), 200);
    expect(ok).toMatchObject({ resourceType: 'Patient', id: 'pt-marcus', name: [{ text: 'Marcus B.' }] });
    expect(JSON.stringify(ok)).not.toContain(getState().patients.find((p) => p.id === 'pt-marcus')!.token);
    const missing = await expectFhir(await readRoute(new Request(`${ORIGIN}/api/fhir/Patient/nobody`), params({ type: 'Patient', id: 'nobody' })), 404);
    expect(missing.resourceType).toBe('OperationOutcome');
    await expectFhir(await searchUrl('Observation'), 404);
  });

  it('history, vread and the bare base answer with OperationOutcomes, not HTML', async () => {
    const vread = await expectFhir(await historyRoute(), 404);
    expect(vread.issue[0]).toMatchObject({ code: 'not-supported' });
    const typeHistory = await expectFhir(await readRoute(new Request(`${ORIGIN}/api/fhir/Task/_history`), params({ type: 'Task', id: '_history' })), 404);
    expect(typeHistory.issue[0].code).toBe('not-supported');
    const base = await expectFhir(await baseGet(), 404);
    expect(base.issue[0].diagnostics).toContain('/api/fhir/metadata');
    await expectFhir(await basePost(), 405);
  });

  it('POST /<Type>/_search: form body joins the query; other bodies are a 415; it is rate-limited', async () => {
    const body = await expectFhir(await postSearch('Appointment', 'patient=pt-marcus'), 200);
    expect(body).toMatchObject({ resourceType: 'Bundle', total: 1 });
    expect(body.link[0].url).toBe(`${ORIGIN}/api/fhir/Appointment?patient=pt-marcus`);
    await expectFhir(await postSearch('Appointment', '{"patient":"pt-marcus"}', 'application/json'), 415);
    await expectFhir(await postSearch('Observation', 'x=1'), 404);
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });   // no refill mid-test under a loaded suite
    for (let i = 0; i < 60; i++) expect((await postSearch('Device', '', undefined, '10.7.7.7')).status).toBe(200);
    const limited = await expectFhir(await postSearch('Device', '', undefined, '10.7.7.7'), 429);
    expect(limited.issue[0].code).toBe('throttled');
    expect((await postSearch('Device', '', undefined, '10.7.7.8')).status).toBe(200);
  });

  it('is read-only: writes get a 405 OperationOutcome with Allow: GET, and state does not change', async () => {
    const v = getState().version;
    for (const res of [
      await postMetadata(),
      await postType(),
      await deleteSearch(),
      await putRead(),
      await postId(new Request(`${ORIGIN}/api/fhir/Task/c-0001`, { method: 'POST' }), params({ type: 'Task', id: 'c-0001' })),
    ]) {
      const body = await expectFhir(res, 405);
      expect(res.headers.get('allow')).toBe('GET');
      expect(body.issue[0]).toMatchObject({ severity: 'error', code: 'not-supported' });
    }
    expect(getState().version).toBe(v);
  });
});

describe('FHIR http helpers', () => {
  it('fhirBase: the host the client used (X-Forwarded-Host, then Host), validated; https from X-Forwarded-Proto', () => {
    const req = (headers: Record<string, string>) => new Request(`${ORIGIN}/api/fhir/metadata`, { headers });
    expect(fhirBase(req({}))).toBe(`${ORIGIN}/api/fhir`);
    expect(fhirBase(req({ host: '192.168.1.20:3000' }))).toBe('http://192.168.1.20:3000/api/fhir');
    expect(fhirBase(req({ host: 'localhost:3000', 'x-forwarded-host': 'demo.example.org', 'x-forwarded-proto': 'https' })))
      .toBe('https://demo.example.org/api/fhir');
    expect(fhirBase(req({ host: '[::1]:3000' }))).toBe('http://[::1]:3000/api/fhir');
    expect(fhirBase(req({ host: '[::1' }))).toBe(`${ORIGIN}/api/fhir`);
    expect(fhirBase(req({ host: 'evil.example/<script>' }))).toBe(`${ORIGIN}/api/fhir`);
    expect(fhirBase(req({ 'x-forwarded-proto': 'javascript' }))).toBe(`${ORIGIN}/api/fhir`);
  });

  it('safely: an unexpected error is a 500 OperationOutcome, not an empty body', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const body = await expectFhir(await safely(() => { throw new Error('boom'); }), 500);
      expect(body.issue[0]).toMatchObject({ severity: 'error', code: 'exception' });
      expect(JSON.stringify(body)).not.toContain('boom');
    } finally {
      console.error = original;
    }
  });
});
