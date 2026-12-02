'use client';
/**
 * Tech console (CLAUDE.md §4): a tablet at the scanner. Left, the PowerNap card (or
 * "Why not?" when the engine refuses the current gap). Right, the next-patient heads-up
 * with a prep checklist built from resolved concerns (L6).
 */
import { CircleCheck, ClipboardList, MoonStar, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Header } from '@/components/shared/header';
import { NapCard } from '@/components/shared/nap-card';
import { MODALITY_LABEL, refusalSentence, shortScannerName, stateLabel, vetoSentences } from '@/components/shared/nap-copy';
import { ReadinessBadge } from '@/components/shared/readiness-badge';
import { readinessBySlot } from '@/engine/readiness';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppState } from '@/hooks/use-app-state';
import { resolveAssumptions, STAFF_BY_ROLE } from '@/lib/config';
import { fmtDay, fmtDuration, fmtKwh, fmtTime, localDate, toMs } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ActionInput } from '@/lib/actions';
import type { AppState, ISO, Role, Scanner } from '@/lib/types';
import { consoleView, lastFinishedNap, nextPatient, prepChecklist, savedSoFarKwh } from './tech-model';

function ScannerTabs({ state, current, role, present }: { state: AppState | null; current: string; role: Role; present: boolean }) {
  const q = new URLSearchParams({ role, ...(present ? { present: '1' } : {}) }).toString();
  return (
    <nav aria-label="Scanner" className="flex gap-1">
      {(state?.scanners ?? []).map((s) => (
        <Link
          key={s.id} href={`/tech/${s.id}?${q}`} aria-current={s.id === current ? 'page' : undefined}
          className={cn(
            'flex h-9 items-center rounded-md border px-2.5 text-sm font-medium',
            s.id === current ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'hover:bg-muted',
          )}
        >
          {s.id}
        </Link>
      ))}
    </nav>
  );
}

const POWER_TEXT: Record<Scanner['power']['state'], string> = {
  scanning: 'Scanning', ready: 'Ready', entering: 'Entering power-save', napping: 'Resting', waking: 'Waking up',
};

function PowerState({ scanner }: { scanner: Scanner }) {
  const { state, lowPowerId } = scanner.power;
  const resting = state === 'napping' || state === 'entering' || state === 'waking';
  return (
    <p className={cn('flex items-center gap-2 text-base', resting ? 'text-indigo-900' : 'text-muted-foreground')}>
      {resting ? <MoonStar className="size-5" aria-hidden /> : <CircleCheck className="size-5" aria-hidden />}
      <span>Scanner: <b>{POWER_TEXT[state]}</b>{resting && lowPowerId && <> · {stateLabel(scanner, lowPowerId).toLowerCase()}</>}</span>
    </p>
  );
}

function QuietPanel({ icon: Icon, title, children }: { icon: typeof MoonStar; title: string; children: React.ReactNode }) {
  return (
    <Card className="border-2 border-dashed border-slate-300 bg-slate-50/50">
      <CardContent className="flex flex-col gap-2 px-6 py-4">
        <p className="flex items-center gap-2 text-xl font-semibold text-slate-800">
          <Icon className="size-6 text-slate-500" aria-hidden /> {title}
        </p>
        <div className="text-base text-slate-700">{children}</div>
      </CardContent>
    </Card>
  );
}

function LeftPanel({ state, scanner, now, role }: { state: AppState; scanner: Scanner; now: ISO; role: Role }) {
  const { dispatch } = useAppState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const view = consoleView(state, scanner, now);
  const a = resolveAssumptions(state.assumptions);
  const actor = STAFF_BY_ROLE[role].name;

  const send = async (action: ActionInput) => {
    setBusy(true);
    const r = await dispatch(action, actor);
    setBusy(false);
    setError(r.ok ? undefined : r.error);
  };

  if (view.kind === 'nap') {
    const nap = view.nap;
    return (
      <div className="flex flex-col gap-2">
        <NapCard
          state={state} nap={nap} scanner={scanner} now={now} busy={busy}
          savedSoFar={savedSoFarKwh(nap, scanner, now)}
          actions={{
            accept: () => send({ type: 'nap.accept', napId: nap.id }),
            decline: (reason) => send({ type: 'nap.decline', napId: nap.id, reason }),
            wake: () => send({ type: 'nap.wake', napId: nap.id }),
          }}
        />
        {error && <p role="alert" className="text-base text-destructive">Could not save: {error}</p>}
      </div>
    );
  }
  if (view.kind === 'why_not') {
    const r = view.refusal;
    return (
      <QuietPanel icon={ShieldCheck} title="No power-save in this gap">
        <p className="text-lg">{refusalSentence(r, scanner, a)}.</p>
        <p className="mt-1 text-muted-foreground tabular-nums">Gap {fmtTime(r.gapStart)} – {fmtTime(r.gapEnd)} · stays ready</p>
      </QuietPanel>
    );
  }
  if (view.kind === 'vetoed') {
    const { nap, gapEnd } = view;
    const [head, ...risks] = vetoSentences(nap, scanner);
    const inGap = toMs(nap.gapStart) <= toMs(now);
    return (
      <QuietPanel icon={ShieldCheck} title={inGap ? 'No power-save in this gap' : 'Next gap stays ready'}>
        <p className="text-lg">{head}.</p>
        {risks.map((r) => <p key={r}>{r}.</p>)}
        <p className="mt-1 text-muted-foreground tabular-nums">
          Gap {fmtTime(nap.gapStart)} – {fmtTime(gapEnd)} · stays ready · the day brief on the hub says why
        </p>
      </QuietPanel>
    );
  }
  if (view.kind === 'always_ready') {
    return (
      <QuietPanel icon={ShieldCheck} title={`${shortScannerName(scanner)} stays ready`}>
        <p className="text-lg">This {MODALITY_LABEL[scanner.modality]} serves emergencies, so it never power-saves.</p>
      </QuietPanel>
    );
  }
  return (
    <QuietPanel icon={MoonStar} title="No power-save window right now">
      <p>The scanner is busy, or no gap is long enough. A card appears here when one opens.</p>
    </QuietPanel>
  );
}

function HeadsUp({ state, scanner, now, role }: { state: AppState; scanner: Scanner; now: ISO; role: Role }) {
  const next = nextPatient(state, scanner.id, now);
  const last = lastFinishedNap(state, scanner.id, now);
  if (!next) {
    return (
      <Card><CardContent className="px-5 py-4 text-base text-muted-foreground">No more patients on {shortScannerName(scanner)} today.</CardContent></Card>
    );
  }
  const readiness = readinessBySlot(state, now)[next.slot.id] ?? 'ready';
  const items = prepChecklist(state, next.slot.id);
  const tomorrow = localDate(next.slot.start) !== localDate(now);
  const when = next.slot.status === 'in_progress' ? 'Scanning now'
    : next.slot.status === 'arrived' ? 'Arrived'
    : next.minutesAway > 0 ? `in ${fmtDuration(next.minutesAway)}` : 'due now';

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 px-5 py-1">
        <div>
          <p className="text-sm text-muted-foreground">Next patient · {when}</p>
          <p className="text-2xl font-semibold tabular-nums">
            {tomorrow ? `${fmtDay(next.slot.start)}, ` : ''}{fmtTime(next.slot.start)}
          </p>
          <p className="text-xl font-semibold">{next.patient?.displayName ?? 'No patient'}</p>
          {next.slot.exam && <p className="text-base text-muted-foreground">{next.slot.exam.name}</p>}
          <ReadinessBadge readiness={readiness} size="lg" className="mt-2" />
        </div>

        <div>
          <p className="mb-2 flex items-center gap-2 text-base font-semibold">
            <ClipboardList className="size-5" aria-hidden /> Prep checklist
          </p>
          {items.length ? (
            <ul className="flex flex-col gap-2">
              {items.map((i) => (
                <li key={i.id} className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-base text-emerald-950">
                  <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-700" aria-hidden />
                  <span>{i.text}<span className="block text-sm text-emerald-800/80">from {i.by}</span></span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-base text-muted-foreground">Nothing extra. No resolved concerns for this visit.</p>
          )}
          {next.openConcerns > 0 && (
            <Link href={`/board?role=${role}`} className="mt-2 block text-base font-medium text-amber-800 underline underline-offset-4">
              {next.openConcerns} open concern{next.openConcerns > 1 ? 's' : ''} · see the board
            </Link>
          )}
        </div>

        <div className="border-t pt-3">
          <PowerState scanner={scanner} />
          {last && (
            <p className="mt-1 text-sm text-muted-foreground tabular-nums">
              Last power-save ended {fmtTime(last.readyAt)} · saved {fmtKwh(last.realizedKwh ?? 0, 2)}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function TechConsole({ scannerId, initialRole, present }: { scannerId: string; initialRole: Role; present: boolean }) {
  const { state, error } = useAppState();
  const [role, setRole] = useState<Role>(initialRole);
  const scanner = state?.scanners.find((s) => s.id === scannerId);
  const title = scanner ? `Tech console · ${shortScannerName(scanner)}` : 'Tech console';

  return (
    <div className="flex min-h-screen flex-col bg-muted/30">
      <Header
        title={title} subtitle="PowerNap · Lakeside Imaging" state={state} error={error}
        role={role} onRoleChange={setRole} present={present}
      />
      <div className="flex items-center gap-3 px-5 pt-3">
        <span className="text-sm text-muted-foreground">Scanner</span>
        <ScannerTabs state={state} current={scannerId} role={role} present={present} />
      </div>

      <main className="grid flex-1 grid-cols-[2fr_1fr] items-start gap-5 px-5 py-3">
        {!state ? (
          <>
            <Skeleton className="h-96 w-full rounded-xl" />
            <Skeleton className="h-96 w-full rounded-xl" />
          </>
        ) : !scanner ? (
          <p className="col-span-2 text-lg">No scanner called “{scannerId}”. Pick one above.</p>
        ) : (
          <>
            <LeftPanel state={state} scanner={scanner} now={state.clock.now} role={role} />
            <HeadsUp state={state} scanner={scanner} now={state.clock.now} role={role} />
          </>
        )}
      </main>
    </div>
  );
}
