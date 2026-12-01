/**
 * PowerNap decisions (CLAUDE.md §7.2 step 8). These record what the technologist
 * or the day brief decided; ScanReady never controls a scanner (rule 2).
 * The time-driven lifecycle (accepted → napping → waking → completed, realizedKwh,
 * re-validation) belongs to the engine and runs in recompute().
 */
import { addMinutes, maxISO, minutesBetween, toMs } from '@/lib/format';
import type { AppState, LowPowerState, Nap, Scanner } from '@/lib/types';
import { napIntervalAt } from '@/engine/powernap';
import { conflict, notFound } from '../errors';
import { ceilToGrid } from '../gap-helpers';
import { updateById, type Reducer } from './types';

function getNap(state: AppState, napId: string): Nap {
  const nap = state.naps.find((n) => n.id === napId);
  if (!nap) throw notFound('nap', napId);
  return nap;
}

function napState(state: AppState, nap: Nap): { scanner: Scanner; lp: LowPowerState } {
  const scanner = state.scanners.find((s) => s.id === nap.scannerId);
  if (!scanner) throw notFound('scanner', nap.scannerId);
  const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId);
  if (!lp) throw notFound('low-power state', `${nap.scannerId}/${nap.lowPowerId}`);
  return { scanner, lp };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** §7.2 step 4 saving for a stay in `lp` from napStart to wakeStart. */
export function savedKwh(scanner: Scanner, lp: LowPowerState, napStart: string, wakeStart: string): number {
  return round3((scanner.readyKw - lp.kw) * minutesBetween(napStart, wakeStart) / 60 - (lp.wakeKwh ?? 0));
}

const put = (state: AppState, nap: Nap): AppState => ({ ...state, naps: updateById(state.naps, nap.id, () => nap) });

/**
 * "Power-save now": the nap cannot start before the scanner can enter the state. Like the
 * engine, the nap start is rounded up to the whole minute (against the nap), so an accept
 * at an odd second never claims seconds the scanner was not resting.
 */
export const napAccept: Reducer<'nap.accept'> = (state, a, ctx) => {
  const nap = getNap(state, a.napId);
  if (nap.status !== 'offered' && nap.status !== 'planned') throw conflict(`Nap ${nap.id} is ${nap.status}, not offered`);
  const { scanner, lp } = napState(state, nap);
  const napStart = maxISO(nap.napStart, ceilToGrid(addMinutes(ctx.now, lp.enterMin), 1));
  if (toMs(napStart) >= toMs(nap.wakeStart)) throw conflict(`Nap ${nap.id} no longer fits before its wake start`);
  // A later nap start means fewer minutes in the state: keep the projection honest (rule 7).
  const projectedKwh = napStart === nap.napStart ? nap.projectedKwh : Math.max(0, savedKwh(scanner, lp, napStart, nap.wakeStart));
  return { state: put(state, { ...nap, status: 'accepted', napStart, projectedKwh, acceptedAt: ctx.now }) };
};

export const napDecline: Reducer<'nap.decline'> = (state, a) => {
  const nap = getNap(state, a.napId);
  if (nap.status !== 'offered' && nap.status !== 'planned') throw conflict(`Nap ${nap.id} is ${nap.status}, not offered`);
  return { state: put(state, { ...nap, status: 'declined', declineReason: a.reason }) };
};

/**
 * "Wake now": wake-up starts at once and finishes wakeMin later. Reason `woken_early`
 * makes the engine finish it as `woken_early`, with realized kWh from actual minutes.
 * An accepted nap whose interval has not begun (the scanner is still scanning or ready)
 * has nothing to wake: the acceptance is cancelled instead. The nap is removed, and the
 * engine plans that gap again from fresh bounds (planned or offered, same id).
 */
export const napWake: Reducer<'nap.wake'> = (state, a, ctx) => {
  const nap = getNap(state, a.napId);
  if (nap.status !== 'accepted' && nap.status !== 'napping') throw conflict(`Nap ${nap.id} is ${nap.status}; nothing to wake`);
  if (nap.status === 'accepted' && toMs(ctx.now) < toMs(napIntervalAt(nap).from)) {
    return { state: { ...state, naps: state.naps.filter((n) => n.id !== nap.id) }, result: { napId: nap.id } };
  }
  const { lp } = napState(state, nap);
  const reasons = nap.reasons.includes('woken_early') ? nap.reasons : [...nap.reasons, 'woken_early'];
  return { state: put(state, { ...nap, status: 'waking', wakeStart: ctx.now, readyAt: addMinutes(ctx.now, lp.wakeMin), reasons }) };
};

/**
 * Day brief (server only, §10): may veto a nap or make it shallower, never add or
 * deepen one. Shallower = the fastest-waking state; ready time stays, wake start
 * and nap start follow the §7.2 formula.
 */
export const napVeto: Reducer<'nap.veto'> = (state, a) => {
  const nap = getNap(state, a.napId);
  if (nap.status !== 'planned' && nap.status !== 'offered') throw conflict(`Nap ${nap.id} is ${nap.status}; only planned or offered naps can be changed`);
  if (a.mode === 'veto') {
    return { state: put(state, { ...nap, status: 'vetoed', reasons: [...nap.reasons, 'brief_veto'] }) };
  }
  const { scanner, lp: current } = napState(state, nap);
  const fastest = [...scanner.lowPower].sort((x, y) => x.wakeMin - y.wakeMin || y.kw - x.kw)[0];
  if (!fastest || fastest.id === current.id || fastest.wakeMin >= current.wakeMin) return { state };
  const wakeStart = addMinutes(nap.readyAt, -fastest.wakeMin);
  const napStart = addMinutes(nap.gapStart, fastest.enterMin);
  return {
    state: put(state, {
      ...nap, lowPowerId: fastest.id, wakeStart, napStart,
      projectedKwh: savedKwh(scanner, fastest, napStart, wakeStart),
      reasons: [...nap.reasons, 'brief_shallower'],
    }),
  };
};
