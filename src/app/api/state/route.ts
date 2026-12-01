/**
 * GET /api/state?v=<version>&include=history,log   (CLAUDE.md §5)
 *
 * - v equals the current version → { unchanged: true, version }
 * - otherwise → { version, state }, where state omits `history` and `log`
 *   unless named in `include`.
 * Always dynamic: it serves the in-memory store, never a build-time snapshot.
 */
import { ensureScenarioRunner } from '@/server/scenario';
import { ensureClockLoop } from '@/server/clock';
import { getState } from '@/server/store';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(request: Request) {
  ensureClockLoop();
  ensureScenarioRunner();
  const url = new URL(request.url);
  const state = getState();

  const v = url.searchParams.get('v');
  if (v !== null && v !== '' && Number(v) === state.version) {
    return Response.json({ unchanged: true, version: state.version }, { headers: NO_STORE });
  }

  const include = new Set((url.searchParams.get('include') ?? '').split(',').map((s) => s.trim()));
  const { history, log, ...rest } = state;
  const body = {
    ...rest,
    ...(include.has('history') ? { history } : {}),
    ...(include.has('log') ? { log } : {}),
  };
  return Response.json({ version: state.version, state: body }, { headers: NO_STORE });
}
