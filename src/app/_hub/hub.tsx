'use client';
/**
 * Demo hub (CLAUDE.md §4 `/`): sim clock and controls, scenario picker, links to
 * every screen, QR codes to the hero patients' pages, and a live summary.
 * Projector first (1280×720, no scrolling). `?present=1` hides the dev controls.
 */
import {
  Activity, CalendarDays, ClipboardList, Info, Leaf, MessageSquare, Moon, Smartphone, Tablet,
} from 'lucide-react';
import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppState } from '@/hooks/use-app-state';
import { APP_NAME } from '@/lib/config';
import { fmtDay, fmtTime } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { QrSvg } from './patient-qr';
import { SimControls } from './sim-controls';

const STAFF_SCREENS = [
  { href: '/board', label: 'Concerns board', who: 'Nurse · tech · radiologist · scheduler', icon: ClipboardList },
  { href: '/day', label: 'Day board', who: 'Lead technologist · manager', icon: CalendarDays },
  { href: '/impact', label: 'Impact', who: 'Manager · judges', icon: Leaf },
  { href: '/about', label: 'About', who: 'How it works · assumptions', icon: Info },
] as const;

const HERO_PATIENTS = [
  { id: 'pt-elena', note: 'Spanish · MRI lumbar spine' },
  { id: 'pt-marcus', note: 'MRI brain' },
] as const;

const subscribeNoop = () => () => {};
/** window.location.origin after hydration ('' on the server), without a setState in an effect. */
function useOrigin(): string {
  return useSyncExternalStore(subscribeNoop, () => window.location.origin, () => '');
}

function LiveSummary({ state }: { state: AppState }) {
  const napping = new Set(state.naps.filter((n) => n.status === 'napping' || n.status === 'waking').map((n) => n.scannerId));
  for (const s of state.scanners) if (s.power.state === 'napping' || s.power.state === 'entering') napping.add(s.id);
  const open = state.concerns.filter((c) => c.status !== 'resolved');
  const blockers = open.filter((c) => c.severity === 'blocker').length;
  const decisions = state.gapDecisions.filter((g) => g.status === 'open').length;
  const items = [
    { icon: Moon, label: 'Scanners napping', value: `${napping.size} of ${state.scanners.length}` },
    { icon: MessageSquare, label: 'Open concerns', value: `${open.length}${blockers ? ` (${blockers} blocker${blockers > 1 ? 's' : ''})` : ''}` },
    { icon: Activity, label: 'Fill-or-nap decisions open', value: String(decisions) },
    { icon: Info, label: 'State version', value: String(state.version) },
  ];
  return (
    <dl className="grid grid-cols-4 gap-3">
      {items.map(({ icon: Icon, label, value }) => (
        <div key={label} className="flex items-center gap-3 rounded-lg border px-4 py-3">
          <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        </div>
      ))}
    </dl>
  );
}

export function Hub({ present }: { present: boolean }) {
  const { state, error, dispatch } = useAppState();
  const origin = useOrigin();

  return (
    <main className={`mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-6 py-5 ${present ? 'text-lg' : ''}`}>
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">{APP_NAME}</h1>
          <p className="text-base text-muted-foreground">
            Every scanner minute should be ready for a prepared patient, or resting.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {state?.scenario && (
            <Badge variant="secondary">Scenario: {state.scenario.name} · {state.scenario.mode}</Badge>
          )}
          <Badge variant="outline" className="h-7 px-3 text-sm">Simulated data</Badge>
        </div>
      </header>

      {error && <p role="alert" className="text-sm text-destructive">Connection problem: {error}. Retrying…</p>}

      <div className="grid grid-cols-[1.1fr_1fr_1fr] gap-5">
        <Card>
          <CardHeader><CardTitle className="text-base">Sim clock · Lakeside Imaging</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-4">
            {state ? (
              <div>
                <div className="text-6xl font-semibold tabular-nums" aria-live="off">{fmtTime(state.clock.now)}</div>
                <div className="text-base text-muted-foreground">
                  {fmtDay(state.clock.now)} · {state.clock.playing ? `playing at ${state.clock.speed}×` : 'paused'}
                </div>
              </div>
            ) : <Skeleton className="h-20 w-56" />}
            {state && !present && <SimControls key={state.scenario?.name ?? 'none'} state={state} send={dispatch} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Screens</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-2">
            {STAFF_SCREENS.map(({ href, label, who, icon: Icon }) => (
              <Link key={href} href={href} className="flex items-center gap-3 rounded-lg border px-3 py-2 hover:bg-muted">
                <Icon className="size-5 shrink-0" aria-hidden />
                <span className="flex flex-col">
                  <span className="font-medium">{label}</span>
                  <span className="text-sm text-muted-foreground">{who}</span>
                </span>
              </Link>
            ))}
            <div className="flex items-center gap-2 pt-1">
              <Tablet className="size-5 shrink-0" aria-hidden />
              <span className="text-sm font-medium">Tech console</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(state?.scanners ?? []).map((s) => (
                <Link
                  key={s.id} href={`/tech/${s.id}`}
                  className="rounded-md border px-2.5 py-1.5 text-sm font-medium hover:bg-muted"
                >
                  {s.id}
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Patient phones</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-2 gap-3">
            {HERO_PATIENTS.map(({ id, note }) => {
              const p = state?.patients.find((x) => x.id === id);
              if (!p) return <Skeleton key={id} className="h-52" />;
              const path = `/p/${p.token}`;
              return (
                <div key={id} className="flex flex-col items-center gap-2 text-center">
                  {origin ? <QrSvg value={`${origin}${path}`} label={`QR code for ${p.displayName}'s patient page`} /> : <Skeleton className="size-34" />}
                  <Link href={path} className="flex items-center gap-1 font-medium underline-offset-4 hover:underline">
                    <Smartphone className="size-4" aria-hidden /> {p.displayName}
                  </Link>
                  <span className="text-sm text-muted-foreground">{note}</span>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      {state ? <LiveSummary state={state} /> : <Skeleton className="h-16 w-full" />}

      <footer className="text-sm text-muted-foreground">
        Lakeside Imaging is fictional. All names and data are synthetic. ScanReady records decisions; it never controls a scanner.
      </footer>
    </main>
  );
}
