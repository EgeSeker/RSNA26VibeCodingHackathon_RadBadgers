'use client';
/**
 * Fill-or-nap cards (L4, §9): a slot freed by a concern outcome or a no-show opens a
 * GapDecision. Fill beats nap: standby candidates (ranked by the engine, `proposedStart`
 * refreshed every tick) come first; "Release to PowerNap" hands the time to the nap
 * engine. Unanswered decisions auto-release after FILL_DECISION_TIMEOUT_MIN.
 * Recently decided ones stay visible as a one-line result.
 */
import { CalendarCheck, Moon, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { useAppState } from '@/hooks/use-app-state';
import { resolveAssumptions } from '@/lib/config';
import { addMinutes, fmtTime, minutesBetween, toMs } from '@/lib/format';
import type { AppState, GapDecision } from '@/lib/types';

type Dispatch = ReturnType<typeof useAppState>['dispatch'];

/** Show a decided card this long after it opened, so the result is visible on the board. */
const RECENT_MIN = 90;

export function FillOrNap({ state, dispatch, actor }: { state: AppState; dispatch: Dispatch; actor: string }) {
  const now = state.clock.now;
  const shown = state.gapDecisions.filter((g) => g.status === 'open'
    || (g.openedAt && minutesBetween(g.openedAt, now) <= RECENT_MIN && toMs(g.openedAt) <= toMs(now)));
  if (!shown.length) return null;
  return (
    <section aria-label="Fill or nap" className="flex flex-wrap gap-3 border-b bg-background px-3 py-2">
      {shown.map((g) => <DecisionCard key={g.id} g={g} state={state} dispatch={dispatch} actor={actor} />)}
    </section>
  );
}

function DecisionCard({ g, state, dispatch, actor }: { g: GapDecision; state: AppState; dispatch: Dispatch; actor: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const now = state.clock.now;
  const scanner = state.scanners.find((s) => s.id === g.scannerId);
  const freed = state.slots.find((s) => s.id === g.freedSlotId);
  const name = (patientId?: string) => state.patients.find((p) => p.id === patientId)?.displayName ?? 'Patient';
  const freeMin = Math.round(minutesBetween(g.start, g.end));

  async function run(fn: () => ReturnType<Dispatch>) {
    setBusy(true); setErr(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setErr(r.error ?? 'That did not work.');
  }

  if (g.status !== 'open') {
    const filled = state.slots.find((s) => s.backfilledFrom === g.freedSlotId);
    return (
      <p className="flex items-center gap-2 rounded-lg border px-3 py-2">
        {g.status === 'filled' && filled ? (
          <><CalendarCheck className="size-4 text-green-700" aria-hidden />
            <span><span className="font-semibold">Slot rescued</span> on {scanner?.name}: {name(filled.patientId)} at {fmtTime(filled.start)}{g.decidedBy ? ` · by ${g.decidedBy}` : ''}</span></>
        ) : (
          <><Moon className="size-4 text-indigo-700" aria-hidden />
            <span><span className="font-semibold">Released to PowerNap</span> · {scanner?.name} {fmtTime(g.start)}–{fmtTime(g.end)}{g.decidedBy ? ` · by ${g.decidedBy}` : ''}</span></>
        )}
      </p>
    );
  }

  const timeout = resolveAssumptions(state.assumptions).FILL_DECISION_TIMEOUT_MIN;
  const autoAt = g.openedAt ? addMinutes(g.openedAt, timeout) : undefined;
  return (
    <article className="min-w-[30rem] flex-1 rounded-lg border-2 border-amber-400 bg-amber-50/60 p-2.5">
      <header className="flex flex-wrap items-center gap-x-2">
        <h3 className="font-semibold">Fill or nap · {scanner?.name ?? g.scannerId}</h3>
        <span className="tabular-nums">{fmtTime(g.start)}–{fmtTime(g.end)} free ({freeMin} min)</span>
        <span className="text-muted-foreground">{name(freed?.patientId)}&apos;s exam was {freed?.status ?? 'freed'}</span>
        <Button size="sm" variant="outline" disabled={busy} className="ml-auto h-8 px-3 text-sm"
          onClick={() => run(() => dispatch({ type: 'gap.release', gapDecisionId: g.id }, actor))}>
          <Moon aria-hidden />Release to PowerNap
        </Button>
      </header>
      <p className="text-muted-foreground">
        Fill beats nap: offer it to a standby patient first.
        {autoAt && <> Releases to PowerNap at {fmtTime(autoAt)} if nobody decides ({Math.max(0, Math.ceil(minutesBetween(now, autoAt)))} min).</>}
      </p>
      <ul className="mt-1.5 space-y-1">
        {g.candidates.slice(0, 3).map((c) => (
          <li key={c.patientId} className="flex items-center gap-2">
            <span className="flex-1">
              <span className="font-medium">{name(c.patientId)}</span> · {c.examName} · {c.durationMin} min · can arrive {fmtTime(c.earliestArrival)} ·{' '}
              <span className="font-semibold tabular-nums">start {fmtTime(c.proposedStart)}</span>
            </span>
            <Button size="sm" disabled={busy} className="h-8 px-3 text-sm"
              onClick={() => run(() => dispatch({ type: 'slot.backfill', gapDecisionId: g.id, patientId: c.patientId }, actor))}>
              <UserPlus aria-hidden />Offer slot
            </Button>
          </li>
        ))}
        {g.candidates.length === 0 && <li className="text-muted-foreground">No standby patient fits this time.</li>}
      </ul>
      {err && <p role="alert" className="mt-1 text-red-800">{err}</p>}
    </article>
  );
}
