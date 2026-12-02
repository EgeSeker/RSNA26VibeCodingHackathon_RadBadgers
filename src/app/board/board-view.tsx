'use client';
/**
 * Staff concerns board (CLAUDE.md §4, §8). Projector first: 1280×720 with no page
 * scroll; each column scrolls on its own. Columns New → Assigned → In progress →
 * Resolved, sorted by resolve-by (L1). Header: role switcher (no login), sim clock,
 * Simulated data badge, counts. Fill-or-nap cards for freed slots sit above the columns.
 */
import { ArrowLeft, CheckCircle2, Clock, Siren, User, Users } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppState } from '@/hooks/use-app-state';
import { APP_NAME, STAFF_BY_ROLE } from '@/lib/config';
import { fmtDay, fmtTime } from '@/lib/format';
import { ROLES, type AppState, type Concern, type Role } from '@/lib/types';
import {
  CATEGORY_LABEL, COLUMNS, COLUMN_LABEL, FILTERS, FILTER_LABEL, OUTCOME_LABEL, ROLE_LABEL,
  boardColumns, boardCounts, countdownText, matchesFilter, minutesLeft, needsAttention, slotTimeText, stampText, timeToScanText,
  type Column, type Filter,
} from './board-model';
import { SeverityChip, SourceChip } from './chips';
import { ConcernDialog } from './concern-dialog';
import { FillOrNap } from './fill-or-nap';

type Dispatch = ReturnType<typeof useAppState>['dispatch'];

export function BoardView({ initialRole, present }: { initialRole: Role; present: boolean }) {
  const { state, dispatch, error } = useAppState();
  const [role, setRole] = useState<Role>(initialRole);
  const [filter, setFilter] = useState<Filter>('all');
  const [roleFilter, setRoleFilter] = useState<Role | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const me = STAFF_BY_ROLE[role];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-muted/30 text-sm">
      {present && <style>{'html { font-size: 17px; }'}</style>}
      <header className="flex items-center gap-4 border-b bg-background px-4 py-2">
        <Link href="/" className="flex items-center gap-1 text-muted-foreground hover:text-foreground" aria-label="Back to the demo hub">
          <ArrowLeft className="size-4" aria-hidden />
        </Link>
        <div className="leading-tight">
          <p className="text-base font-semibold">{APP_NAME} · Concerns board</p>
          <p className="text-muted-foreground">HeadsUp · Lakeside Imaging</p>
        </div>
        <div role="group" aria-label="Acting as" className="ml-4 flex items-center gap-1">
          <span className="mr-1 text-muted-foreground">Acting as</span>
          {ROLES.map((r) => (
            <Button key={r} size="sm" variant={r === role ? 'default' : 'outline'} aria-pressed={r === role}
              className="h-8 px-2.5 text-sm" onClick={() => setRole(r)}>
              {ROLE_LABEL[r]}
            </Button>
          ))}
          <span className="ml-1 font-medium">{me.name}</span>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {error && <span className="text-red-700">Reconnecting…</span>}
          {state && (
            <span className="flex items-center gap-1.5 text-base font-semibold tabular-nums">
              <Clock className="size-4 text-muted-foreground" aria-hidden />
              {fmtDay(state.clock.now)} · {fmtTime(state.clock.now)}
            </span>
          )}
          <Badge variant="outline" className="h-7 px-3 text-sm">Simulated data</Badge>
        </div>
      </header>

      {!state ? (
        <div className="grid flex-1 grid-cols-4 gap-3 p-3">{COLUMNS.map((c) => <Skeleton key={c} className="h-full" />)}</div>
      ) : (
        <Board state={state} dispatch={dispatch} role={role} filter={filter} setFilter={setFilter}
          roleFilter={roleFilter} setRoleFilter={setRoleFilter} openId={openId} setOpenId={setOpenId} />
      )}
    </div>
  );
}

function Board({ state, dispatch, role, filter, setFilter, roleFilter, setRoleFilter, openId, setOpenId }: {
  state: AppState; dispatch: Dispatch; role: Role;
  filter: Filter; setFilter: (f: Filter) => void; roleFilter: Role | 'all'; setRoleFilter: (r: Role | 'all') => void;
  openId: string | null; setOpenId: (id: string | null) => void;
}) {
  const now = state.clock.now;
  const counts = boardCounts(state.concerns, now);
  const columns = boardColumns(state.concerns, (c) => matchesFilter(c, filter, role, roleFilter, now));
  const open = openId ? state.concerns.find((c) => c.id === openId) : undefined;
  const actor = STAFF_BY_ROLE[role].name;

  return (
    <>
      <div className="flex items-center gap-4 border-b bg-background px-4 py-2">
        <dl className="flex items-center gap-4" aria-label="Counts">
          <Count label="Open" value={counts.open} />
          <Count label="Unassigned" value={counts.unassigned} />
          <Count label="Overdue" value={counts.overdue} tone={counts.overdue ? 'text-red-700' : undefined} />
          <Count label="Blockers" value={counts.blockers} tone={counts.blockers ? 'text-red-700' : undefined} />
          <Count label="Resolved" value={counts.resolved} />
        </dl>
        <div className="ml-auto flex items-center gap-1" role="group" aria-label="Filter">
          {FILTERS.map((f) => (
            <Button key={f} size="sm" variant={f === filter ? 'secondary' : 'ghost'} aria-pressed={f === filter}
              className={`h-8 px-2.5 text-sm ${f === filter ? 'ring-1 ring-foreground/30' : ''}`} onClick={() => setFilter(f)}>
              {FILTER_LABEL[f]}
            </Button>
          ))}
          <label className="ml-2 flex items-center gap-1.5 text-muted-foreground">
            Role
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as Role | 'all')}
              className="h-8 rounded-md border bg-background px-2 text-sm text-foreground">
              <option value="all">All roles</option>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </label>
        </div>
      </div>

      <FillOrNap state={state} dispatch={dispatch} actor={actor} />

      <main className="grid min-h-0 flex-1 grid-cols-4 gap-3 p-3">
        {COLUMNS.map((col) => (
          <section key={col} className="flex min-h-0 flex-col rounded-xl border bg-background" aria-label={COLUMN_LABEL[col]}>
            <h2 className="flex items-center justify-between border-b px-3 py-2 text-base font-semibold">
              {COLUMN_LABEL[col]}
              <span className="rounded-full bg-muted px-2 text-sm tabular-nums">{columns[col].length}</span>
            </h2>
            <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
              {columns[col].map((c) => (
                <li key={c.id}>
                  <ConcernCard concern={c} state={state} column={col} actor={actor} dispatch={dispatch} onOpen={() => setOpenId(c.id)} />
                </li>
              ))}
              {columns[col].length === 0 && <li className="p-2 text-muted-foreground">Nothing here.</li>}
            </ul>
          </section>
        ))}
      </main>

      {open && (
        <ConcernDialog concern={open} state={state} role={role} dispatch={dispatch} onClose={() => setOpenId(null)} />
      )}
    </>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`text-lg font-semibold tabular-nums ${tone ?? ''}`}>{value}</dd>
    </div>
  );
}

function ConcernCard({ concern: c, state, column, actor, dispatch, onOpen }: {
  concern: Concern; state: AppState; column: Column; actor: string; dispatch: Dispatch; onOpen: () => void;
}) {
  const now = state.clock.now;
  const slot = state.slots.find((s) => s.id === c.slotId);
  const patient = state.patients.find((p) => p.id === c.patientId);
  const alert = needsAttention(c, now);
  const left = minutesLeft(c.resolveBy, now);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); await fn(); setBusy(false); };

  const quick = column === 'new'
    ? { label: 'Take it', go: () => dispatch({ type: 'concern.assign', concernId: c.id, assignee: actor }, actor) }
    : column === 'assigned' && c.status !== 'escalated'
      ? { label: 'Start', go: () => dispatch({ type: 'concern.start', concernId: c.id }, actor) }
      : column === 'assigned' || column === 'in_progress' ? { label: 'Resolve…', go: async () => onOpen() } : undefined;

  return (
    <article
      className={`rounded-lg border bg-card p-2.5 shadow-xs ${alert ? 'border-red-500 ring-2 ring-red-300' : ''} ${c.emergency ? 'border-red-700 ring-2 ring-red-700' : ''}`}
    >
      <button type="button" onClick={onOpen} className="block w-full text-left" aria-label={`Open ${CATEGORY_LABEL[c.category]} for ${patient?.displayName ?? 'patient'}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          {c.emergency && (
            <span className="inline-flex items-center gap-1 rounded-md bg-red-700 px-1.5 py-0.5 text-xs font-semibold text-white">
              <Siren className="size-3.5" aria-hidden />Possible emergency
            </span>
          )}
          {alert && !c.emergency && (
            <span className="inline-flex animate-pulse items-center gap-1 rounded-md bg-red-600 px-1.5 py-0.5 text-xs font-semibold text-white">
              <Clock className="size-3.5" aria-hidden />{c.status === 'escalated' ? 'Escalated' : 'Overdue'}
            </span>
          )}
          <SeverityChip severity={c.severity} />
          <span className="font-semibold">{CATEGORY_LABEL[c.category]}</span>
        </div>
        <p className="mt-1">
          <span className="font-medium">{patient?.displayName ?? 'Patient'}</span>
          {slot && <> · {slot.exam?.name ?? 'Exam'} · <span className="tabular-nums">{slotTimeText(slot.start, now)}</span>
            {slot.status === 'moved' || slot.status === 'cancelled'
              ? <span className="text-muted-foreground"> ({slot.status})</span>
              : <span className="text-muted-foreground"> ({timeToScanText(slot.start, now)})</span>}</>}
        </p>
        <p className="mt-0.5 line-clamp-2 text-muted-foreground">{c.ai.summary}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="inline-flex items-center gap-1">
            {c.assignee ? <User className="size-3.5" aria-hidden /> : <Users className="size-3.5" aria-hidden />}
            {ROLE_LABEL[c.ownerRole]}{c.assignee ? ` · ${c.assignee}` : ' · unassigned'}
          </span>
          <SourceChip source={c.ai.source} />
          {column !== 'resolved' && (
            <span className={`inline-flex items-center gap-1 tabular-nums ${left <= 0 ? 'font-semibold text-red-700' : left <= 30 ? 'text-amber-800' : ''}`}>
              <Clock className="size-3.5" aria-hidden />Due {fmtTime(c.resolveBy)} · {countdownText(c.resolveBy, now)}
              {c.late && <span className="text-muted-foreground"> (late)</span>}
            </span>
          )}
        </div>
        {c.resolution && (
          <p className="mt-1 flex flex-wrap items-center gap-1.5">
            <CheckCircle2 className="size-4 text-green-700" aria-hidden />
            <span className="font-medium">{OUTCOME_LABEL[c.resolution.outcome]}</span>
            {c.resolution.extraSetupMin > 0 && (
              <span className="rounded-md border border-indigo-300 bg-indigo-50 px-1.5 text-xs font-semibold text-indigo-900">
                +{c.resolution.extraSetupMin} min setup
              </span>
            )}
            <span className="text-muted-foreground">by {c.resolution.by} · {stampText(c.resolution.at, now)}</span>
          </p>
        )}
        {c.reply && <p className="mt-0.5 text-green-800">Reply sent by {c.reply.approvedBy}</p>}
      </button>
      {quick && (
        <div className="mt-1.5 flex justify-end">
          <Button size="sm" variant={column === 'new' ? 'default' : 'outline'} disabled={busy} className="h-8 px-3 text-sm"
            onClick={() => void run(quick.go)}>
            {quick.label}
          </Button>
        </div>
      )}
    </article>
  );
}
