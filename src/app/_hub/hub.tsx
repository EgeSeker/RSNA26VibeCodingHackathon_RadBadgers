'use client';
/**
 * Demo hub (CLAUDE.md §4 `/`): sim clock and controls, scenario picker, links to
 * every screen, QR codes to the hero patients' pages, a live summary, and the 6:30 AM day brief.
 * Projector first (1280×720, no scrolling). `?present=1` hides the dev controls and the
 * State version tile, and scales the whole page through the root font size.
 */
import {
  Activity, CalendarDays, ClipboardList, Info, Leaf, MessageSquare, Moon, SkipForward, Smartphone, Sparkles, Sunrise, Tablet,
} from 'lucide-react';
import Link from 'next/link';
import { Fragment, useSyncExternalStore } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppState } from '@/hooks/use-app-state';
import { APP_NAME } from '@/lib/config';
import { fmtDay, fmtTime } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { PRESENT_ROOT_FONT_SIZE, dayBriefView, liveSummaryItems, nextBeat, type SummaryKey } from './hub-model';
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

const SUMMARY_ICONS: Record<SummaryKey, typeof Moon> = {
  resting: Moon, concerns: MessageSquare, decisions: Activity, version: Info,
};

/** The live summary as a compact list under the patient QR codes, so the full-width row below holds the day brief. */
function LiveSummary({ state, present }: { state: AppState; present: boolean }) {
  const items = liveSummaryItems(state, present);
  return (
    <dl className="flex flex-1 flex-col justify-center gap-2 rounded-xl px-4 py-3 ring-1 ring-foreground/10">
      {items.map(({ key, label, value }) => {
        const Icon = SUMMARY_ICONS[key];
        return (
          <div key={key} className="flex items-center gap-3">
            <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <dt className="flex-1 text-sm text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * The 6:30 AM day brief (§10, §11), one flowing paragraph so its five lines fit the 1280×720
 * hub in three rows, also in presenter mode. Before 6:30 it says when the brief comes.
 */
function DayBriefStrip({ state }: { state: AppState }) {
  const brief = dayBriefView(state);
  return (
    <section aria-label="Day brief" aria-live="polite" className="rounded-xl px-4 py-2 ring-1 ring-foreground/10">
      {/* Real spaces between the parts, so screen readers and copy-paste keep the words apart. */}
      <p className="text-sm">
        <Sunrise className="mr-1.5 inline size-4 align-[-3px] text-muted-foreground" aria-hidden />
        <span className="mr-1 font-semibold">Day brief</span>{' '}
        {brief ? (
          <>
            <span className="mr-1 text-muted-foreground tabular-nums">{brief.time}</span>{' '}
            <Badge variant={brief.sourceLabel === 'AI' ? 'secondary' : 'outline'} className="mr-2 align-[1px]">
              {brief.sourceLabel === 'AI' ? <><Sparkles aria-hidden /> AI</> : 'Template'}
            </Badge>{' '}
            {brief.lines.map((line, i) => <Fragment key={i}><span className="mr-2">{line}</span>{' '}</Fragment>)}
          </>
        ) : (
          <span className="text-muted-foreground">arrives at 6:30 AM: planned naps, scanners waking up, open patient concerns.</span>
        )}
      </p>
    </section>
  );
}

function NextBeatLine({ state }: { state: AppState }) {
  const beat = nextBeat(state);
  if (!state.scenario) return null;
  return (
    <p className="flex items-center gap-2 text-base" aria-live="polite">
      <SkipForward className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {beat ? (
        <>
          <span className="text-muted-foreground">Next:</span>
          <span className="font-semibold tabular-nums">{beat.time}</span>
          <span>{beat.label}</span>
          {beat.yourClick && <Badge className="h-6 px-2 text-sm">your click</Badge>}
        </>
      ) : (
        <span className="text-muted-foreground">No more scripted events today</span>
      )}
    </p>
  );
}

export function Hub({ present }: { present: boolean }) {
  const { state, error, dispatch } = useAppState();
  const origin = useOrigin();

  return (
    <main className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-6 py-5">
      {/* Presenter mode scales every rem-based size (text, spacing, icons) through the root font size (#19). */}
      {present && <style>{`html { font-size: ${PRESENT_ROOT_FONT_SIZE}; }`}</style>}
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
            {state && <NextBeatLine state={state} />}
            {state && !present && <SimControls state={state} send={dispatch} />}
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

        <div className="flex flex-col gap-5">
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
          {state ? <LiveSummary state={state} present={present} /> : <Skeleton className="w-full flex-1" />}
        </div>
      </div>

      {state ? <DayBriefStrip state={state} /> : <Skeleton className="h-16 w-full" />}

      <footer className="flex flex-wrap justify-between gap-x-6 gap-y-1 text-sm text-muted-foreground">
        <span>Lakeside Imaging is fictional. All names and data are synthetic. {APP_NAME} records decisions; it never controls a scanner.</span>
        {/* A plain link in a new tab: it opens JSON from a route handler, not a page. */}
        <a href="/api/fhir/metadata" target="_blank" rel="noopener noreferrer" className="underline-offset-4 hover:underline">
          Read-only FHIR R4 export
        </a>
      </footer>
    </main>
  );
}
