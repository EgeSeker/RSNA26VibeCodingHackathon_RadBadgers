'use client';
/**
 * Day board (CLAUDE.md §4 `/day`, §13): one lane per scanner from 6 AM to 8 PM.
 * Slots are colored by readiness (icon + label + color), naps are indigo with a moon,
 * wake-up is striped with a marker and a "Ready" label, blocked slots are hatched with
 * the L5 hint, gaps the engine refused carry a "Why not?" marker, and a now-line moves
 * with the sim clock. Read-only: decisions are made on /tech and /board.
 */
import { ArrowRightLeft, CircleCheck, Moon, MoonStar, ShieldCheck, ShieldQuestion, Sunrise, Timer } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Header } from '@/components/shared/header';
import { MODALITY_LABEL, refusalSentence, shortScannerName, vetoSentences } from '@/components/shared/nap-copy';
import { READINESS_STYLE } from '@/components/shared/readiness-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppState } from '@/hooks/use-app-state';
import { resolveAssumptions } from '@/lib/config';
import { fmtTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { READINESS, type AppState, type Role } from '@/lib/types';
import {
  dayActions, dayLanes, dayWindow, hourTicks, nextNaps, pct, restingNow,
  type ActionItem, type ActionKind, type Lane, type NapBar, type SlotBar,
} from './day-model';

const HATCH = 'repeating-linear-gradient(135deg, rgba(220,38,38,0.28) 0 5px, transparent 5px 11px)';
const WAKE_STRIPES = 'repeating-linear-gradient(135deg, rgba(79,70,229,0.55) 0 4px, rgba(199,210,254,0.9) 4px 8px)';
const LABEL_COL = 'w-36';

function SlotBlock({ b }: { b: SlotBar }) {
  const s = READINESS_STYLE[b.readiness];
  const Icon = s.icon;
  if (b.freed) {
    return (
      <div
        className="absolute inset-y-1 flex items-center justify-center rounded-md border-2 border-dashed border-slate-400 text-xs font-medium text-slate-600"
        style={{ left: `${b.left}%`, width: `${b.width}%` }} title={b.title}
      >
        Freed
      </div>
    );
  }
  return (
    <div
      className={cn('absolute inset-y-1 flex items-center gap-1 overflow-hidden rounded-md border-2 px-1 text-sm', s.bar, b.done && 'opacity-45')}
      style={{ left: `${b.left}%`, width: `${b.width}%`, ...(b.readiness === 'blocked' ? { backgroundImage: HATCH } : {}) }}
      title={`${b.title} · ${s.label}`}
    >
      <Icon className="size-4 shrink-0" aria-label={s.label} />
      <span className="truncate font-medium">{b.label}</span>
    </div>
  );
}

function NapBlock({ n }: { n: NapBar }) {
  const active = !n.tentative && n.nap.status !== 'completed' && n.nap.status !== 'woken_early';
  const past = n.nap.status === 'completed' || n.nap.status === 'woken_early';
  return (
    <>
      <div
        className={cn(
          'absolute inset-y-2 flex items-center gap-1 overflow-hidden rounded-l-md border-2 px-1 text-indigo-950',
          n.tentative ? 'border-dashed border-indigo-400 bg-indigo-50' : 'border-indigo-600 bg-indigo-200',
          past && 'opacity-45',
        )}
        style={{ left: `${n.left}%`, width: `${n.restWidth}%` }} title={n.title}
      >
        {active ? <MoonStar className="size-4 shrink-0" aria-hidden /> : <Moon className="size-4 shrink-0" aria-hidden />}
      </div>
      <div
        className={cn('absolute inset-y-2 rounded-r-md border-2 border-l-0', n.tentative ? 'border-dashed border-indigo-400' : 'border-indigo-600', past && 'opacity-45')}
        style={{ left: `${n.wakeLeft}%`, width: `${n.wakeWidth}%`, backgroundImage: WAKE_STRIPES }}
        title={`Wake-up ${fmtTime(n.nap.wakeStart)}–${fmtTime(n.nap.readyAt)}`}
      />
    </>
  );
}

function LaneRow({ lane, state }: { lane: Lane; state: AppState }) {
  const a = resolveAssumptions(state.assumptions);
  const { scanner } = lane;
  const resting = ['napping', 'entering', 'waking'].includes(scanner.power.state);
  return (
    <div className="flex border-b last:border-b-0">
      <div className={cn(LABEL_COL, 'flex shrink-0 flex-col justify-center border-r px-3 py-1')}>
        <Link href={`/tech/${scanner.id}`} className="text-base font-semibold hover:underline underline-offset-4">
          {shortScannerName(scanner)}
        </Link>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {scanner.alwaysReady ? <><ShieldCheck className="size-3.5" aria-hidden /> Always ready</>
            : resting ? <><MoonStar className="size-3.5 text-indigo-700" aria-hidden /> Resting</>
            : <>{MODALITY_LABEL[scanner.modality]}{scanner.onCall ? ' · on call' : ''}</>}
        </span>
      </div>
      <div className="relative flex-1">
        {/* Track: slots and naps */}
        <div className="relative h-10">
          {lane.whyNot.map((m) => {
            const why = m.code === 'brief_veto'
              ? `${vetoSentences(m.nap, scanner).join('. ')}. The day brief on the hub says why`
              : refusalSentence({ scannerId: scanner.id, gapStart: m.gapStart, gapEnd: m.gapEnd, code: m.code }, scanner, a);
            return (
              <div
                key={`${m.gapStart}-${m.code}`}
                className="absolute inset-y-2 flex items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 text-slate-500"
                style={{ left: `${m.left}%`, width: `${m.width}%` }}
                title={`Why not? ${why}`}
              >
                <ShieldQuestion className="size-4" aria-label="Why not?" />
              </div>
            );
          })}
          {lane.naps.map((n) => <NapBlock key={n.nap.id} n={n} />)}
          {lane.slots.map((b) => <SlotBlock key={b.slot.id} b={b} />)}
        </div>
        {/* Notes: ready labels and L5 hints */}
        <div className="relative h-5">
          {lane.naps.filter((n) => n.nap.status !== 'completed' && n.nap.status !== 'woken_early').map((n) => (
            <span
              key={n.nap.id}
              className={cn(
                'absolute -top-0.5 flex items-center gap-1 whitespace-nowrap px-1 text-sm font-medium text-indigo-900 tabular-nums',
                // Near the left edge the label would spill into the scanner column: start it at the nap instead.
                n.readyLeft >= 12 && '-translate-x-full',
              )}
              style={{ left: `${n.readyLeft >= 12 ? n.readyLeft : n.left}%` }}
            >
              <Sunrise className="size-3.5" aria-hidden /> {n.readyLabel}
            </span>
          ))}
          {lane.slots.filter((b) => b.hint).map((b) => (
            <span
              key={b.slot.id}
              className="absolute -top-0.5 z-10 whitespace-nowrap rounded bg-red-50 px-1 text-sm font-medium text-red-800"
              style={{ left: `${b.left}%` }}
            >
              {b.hint}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {READINESS.map((r) => {
        const s = READINESS_STYLE[r];
        const Icon = s.icon;
        return (
          <span key={r} className="flex items-center gap-1.5">
            <span className={cn('inline-flex size-5 items-center justify-center rounded border-2', s.bar)} style={r === 'blocked' ? { backgroundImage: HATCH } : undefined}>
              <Icon className="size-3.5" aria-hidden />
            </span>
            {s.label}
          </span>
        );
      })}
      <span className="flex items-center gap-1.5">
        <span className="inline-flex h-5 w-7 items-center justify-center rounded border-2 border-dashed border-indigo-400 bg-indigo-50"><Moon className="size-3.5" aria-hidden /></span>
        Planned power-save
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-flex h-5 w-7 items-center justify-center rounded border-2 border-indigo-600 bg-indigo-200"><MoonStar className="size-3.5" aria-hidden /></span>
        Accepted / resting
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-5 w-7 rounded border-2 border-indigo-600" style={{ backgroundImage: WAKE_STRIPES }} />
        Wake-up
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-flex h-5 w-7 items-center justify-center rounded border border-dashed border-slate-300 bg-slate-50 text-slate-500"><ShieldQuestion className="size-3.5" aria-hidden /></span>
        Why not? (hover)
      </span>
      <span className="flex items-center gap-1.5"><span className="inline-block h-5 w-0.5 bg-red-600" /> Now</span>
    </div>
  );
}


const ACTION_STYLE: Record<ActionKind, { icon: typeof Moon; cls: string; label: string }> = {
  overdue: { icon: READINESS_STYLE.overdue.icon, cls: READINESS_STYLE.overdue.badge, label: 'Overdue' },
  blocked: { icon: READINESS_STYLE.blocked.icon, cls: READINESS_STYLE.blocked.badge, label: 'Blocked' },
  attention: { icon: READINESS_STYLE.attention.icon, cls: READINESS_STYLE.attention.badge, label: 'Open concern' },
  fill_or_nap: { icon: ArrowRightLeft, cls: 'text-sky-900 bg-sky-50 border-sky-300', label: 'Fill or nap' },
  nap_offer: { icon: Moon, cls: 'text-indigo-900 bg-indigo-50 border-indigo-300', label: 'Power-save offer' },
};
const ACTIONS_SHOWN = 3;

function ActionRow({ a }: { a: ActionItem }) {
  const st = ACTION_STYLE[a.kind];
  const Icon = st.icon;
  return (
    <li>
      <Link href={a.href} className="flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-muted">
        <span className={cn('inline-flex w-40 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-sm font-medium', st.cls)}>
          <Icon className="size-4 shrink-0" aria-hidden /> {st.label}
        </span>
        <span className="truncate text-base"><b className="font-semibold">{a.title}</b> <span className="text-muted-foreground">· {a.detail}</span></span>
      </Link>
    </li>
  );
}

function SummaryCards({ state }: { state: AppState }) {
  const now = state.clock.now;
  const actions = dayActions(state, now);
  const resting = restingNow(state);
  const upcoming = nextNaps(state, now);
  return (
    <div className="grid grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3">
      <section aria-label="Needs action" className={cn('rounded-xl border-2 bg-background px-4 py-2.5', actions.length ? 'border-amber-400' : 'border-emerald-300')}>
        <h2 className="flex items-baseline gap-2 text-base font-semibold">
          {actions.length ? <>Needs action <span className="text-2xl tabular-nums">{actions.length}</span></> : 'Nothing needs action'}
          {actions.length > ACTIONS_SHOWN && (
            <Link href="/board" className="ml-auto text-sm font-normal text-muted-foreground underline underline-offset-4">
              + {actions.length - ACTIONS_SHOWN} more on the board
            </Link>
          )}
        </h2>
        {actions.length ? (
          <ul className="mt-1 flex flex-col">
            {actions.slice(0, ACTIONS_SHOWN).map((a) => <ActionRow key={a.key} a={a} />)}
          </ul>
        ) : (
          <p className="mt-1 flex items-center gap-2 text-base text-emerald-800"><CircleCheck className="size-5" aria-hidden /> Every upcoming patient is ready or waiting on the link.</p>
        )}
      </section>

      <section aria-label="Resting now" className="rounded-xl border-2 border-indigo-300 bg-background px-4 py-2.5">
        <h2 className="flex items-baseline gap-2 text-base font-semibold">
          Resting now <span className="text-2xl tabular-nums">{resting.length}</span>
          {resting.length > 3 && <span className="ml-auto text-sm font-normal text-muted-foreground">+ {resting.length - 3} more below</span>}
        </h2>
        {resting.length ? (
          <ul className="mt-1 flex flex-col gap-1">
            {resting.slice(0, 3).map((r) => (
              <li key={r.scannerId} className="flex flex-wrap items-center gap-x-2 text-base">
                <MoonStar className="size-4 shrink-0 text-indigo-700" aria-hidden />
                <Link href={`/tech/${r.scannerId}`} className="whitespace-nowrap font-semibold hover:underline underline-offset-4">{r.name}</Link>
                <span className="text-muted-foreground tabular-nums">{r.state.toLowerCase()}{r.readyAt && <> · ready {fmtTime(r.readyAt)}</>}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-base text-muted-foreground">No scanner in power-save.</p>}
      </section>

      <section aria-label="Next power-save" className="rounded-xl border-2 border-dashed border-indigo-300 bg-background px-4 py-2.5">
        <h2 className="text-base font-semibold">Next power-save</h2>
        {upcoming.length ? (
          <ul className="mt-1 flex flex-col gap-1">
            {upcoming.map((n) => (
              <li key={n.nap.id} className="flex flex-wrap items-center gap-x-2 text-base">
                <Moon className="size-4 shrink-0 text-indigo-700" aria-hidden />
                <span className="whitespace-nowrap font-semibold">{n.name}</span>
                <span className="text-muted-foreground tabular-nums">{fmtTime(n.nap.napStart)} · ready {fmtTime(n.nap.readyAt)}</span>
                {n.earlierMin > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-1.5 text-sm text-amber-900">
                    <Timer className="size-3.5" aria-hidden /> {n.earlierMin} min earlier
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-base text-muted-foreground">No more windows today.</p>}
      </section>
    </div>
  );
}

function Board({ state }: { state: AppState }) {
  const now = state.clock.now;
  const w = dayWindow(now);
  const lanes = dayLanes(state, now);
  const ticks = hourTicks(w);
  const nowLeft = pct(w, now);
  const showNow = nowLeft > 0 && nowLeft < 100;

  return (
    <div className="flex flex-col gap-3">
      <SummaryCards state={state} />
      <div className="overflow-hidden rounded-xl border bg-background">
        {/* Ruler */}
        <div className="flex border-b bg-muted/40">
          <div className={cn(LABEL_COL, 'shrink-0 border-r px-3 py-1 text-sm text-muted-foreground')}>Scanner</div>
          <div className="relative h-7 flex-1">
            {ticks.map((t, i) => (
              <span
                key={t.label}
                className={cn('absolute top-1 whitespace-nowrap text-sm text-muted-foreground tabular-nums',
                  i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full pr-1' : '-translate-x-1/2')}
                style={{ left: `${t.left}%` }}
              >
                {t.label}
              </span>
            ))}
            {showNow && (
              <span className="absolute top-0.5 z-20 -translate-x-1/2 rounded bg-red-600 px-1.5 text-sm font-semibold text-white tabular-nums" style={{ left: `${nowLeft}%` }}>
                {fmtTime(now)}
              </span>
            )}
          </div>
        </div>
        {/* Lanes, with hour gridlines and the now-line on top */}
        <div className="relative">
          <div className={cn('pointer-events-none absolute inset-y-0 right-0', 'left-36')}>
            {ticks.map((t) => <div key={t.label} className="absolute inset-y-0 w-px bg-border/70" style={{ left: `${t.left}%` }} />)}
            {showNow && <div className="absolute inset-y-0 z-20 w-0.5 bg-red-600" style={{ left: `${nowLeft}%` }} aria-label={`Now ${fmtTime(now)}`} />}
          </div>
          {lanes.map((l) => <LaneRow key={l.scanner.id} lane={l} state={state} />)}
        </div>
      </div>
      <Legend />
    </div>
  );
}

export function DayBoard({ initialRole, present }: { initialRole: Role; present: boolean }) {
  const { state, error } = useAppState();
  const [role, setRole] = useState<Role>(initialRole);
  return (
    <div className="flex min-h-screen flex-col bg-muted/30">
      <Header
        title="Day board" subtitle="Lakeside Imaging · every scanner, today" state={state} error={error}
        role={role} onRoleChange={setRole} present={present}
      />
      <main className="flex-1 px-5 py-3">
        {state ? <Board state={state} /> : <Skeleton className="h-[30rem] w-full rounded-xl" />}
      </main>
    </div>
  );
}
