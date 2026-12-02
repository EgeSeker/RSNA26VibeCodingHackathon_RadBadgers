'use client';
/**
 * /impact (CLAUDE.md §4, §12, L7): Care · Cost · Carbon for today and the last 7 days, the
 * "0 patient delays" safety line, and the scanner leaderboard. Every number comes from
 * src/engine/metrics.ts through impact-model.ts (rule 7). Projector first: 1280×720, no
 * scrolling. `?present=1` scales the page like the hub.
 * Realized savings are the hero; projections sit in their own card and are never added to it.
 */
import { AlertTriangle, CheckCircle2, HeartPulse, Leaf, Moon, PiggyBank } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppState } from '@/hooks/use-app-state';
import { APP_NAME } from '@/lib/config';
import { PRESENT_ROOT_FONT_SIZE } from '../_hub/hub-model';
import { EnergyChart } from './energy-chart';
import { impactViews, type CardRow, type ImpactView, type LeaderRow } from './impact-model';
import { PowerTraceTab } from './power-trace-tab';
import { TrendsTab } from './trends-tab';
import { WhatIfTab } from './what-if-tab';

/** Chart and status colors (dataviz reference palette; bar color validated on both surfaces). */
const VIZ_CSS = `
.impact-root { --impact-bar: #2a78d6; --impact-track: #cde2fb; --impact-grid: oklch(0.922 0 0);
  --impact-hover: oklch(0.97 0 0); --impact-good: #0ca30c; --impact-critical: #d03b3b; }
.dark .impact-root { --impact-bar: #3987e5; --impact-track: #104281; --impact-grid: oklch(1 0 0 / 10%);
  --impact-hover: oklch(1 0 0 / 6%); }
`;

function Rows({ rows }: { rows: CardRow[] }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-muted-foreground">
          <th className="pb-1 font-normal"><span className="sr-only">Measure</span></th>
          <th className="pb-1 text-right font-normal">Today</th>
          <th className="pb-1 text-right font-normal">Last 7 days</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map((r) => (
          <tr key={r.label} className="border-t">
            <td className="py-1 pr-2">
              {r.hint ? (
                <Tooltip>
                  <TooltipTrigger className="cursor-help text-left underline decoration-dotted underline-offset-4">
                    {r.label}
                  </TooltipTrigger>
                  <TooltipContent>{r.hint}</TooltipContent>
                </Tooltip>
              ) : r.label}
            </td>
            <td className="py-1 text-right font-semibold">{r.today}</td>
            <td className="py-1 text-right">{r.week}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SectionCard({ title, icon: Icon, rows, note }: { title: string; icon: typeof Leaf; rows: CardRow[]; note?: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="size-4 text-muted-foreground" aria-hidden /> {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <Rows rows={rows} />
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </CardContent>
    </Card>
  );
}

function Meter({ value }: { value: number }) {
  return (
    <span className="block h-2 w-24 overflow-hidden rounded-full bg-(--impact-track)" aria-hidden>
      <span className="block h-full rounded-full bg-(--impact-bar)" style={{ width: `${Math.round(value * 100)}%` }} />
    </span>
  );
}

function Leaderboard({ rows }: { rows: LeaderRow[] }) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Scanners ranked by capture rate over the last 7 days</caption>
      <thead>
        <tr className="border-b text-left text-muted-foreground">
          <th className="py-1 pr-2 font-normal">#</th>
          <th className="py-1 pr-2 font-normal">Scanner</th>
          <th className="py-1 pr-2 font-normal">
            <Tooltip>
              <TooltipTrigger className="cursor-help underline decoration-dotted underline-offset-4">Capture rate</TooltipTrigger>
              <TooltipContent>Saved ÷ (saved + missed). Declines for patient care, add-ons or QA are not missed. Ranks scanners, never people.</TooltipContent>
            </Tooltip>
          </th>
          <th className="py-1 pr-2 text-right font-normal">Saved</th>
          <th className="py-1 text-right font-normal">Missed</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map((r) => (
          <tr key={r.scannerId} className="border-b last:border-0">
            <td className="py-0.5 pr-2 text-muted-foreground">{r.rank}</td>
            <td className="py-0.5 pr-2 font-medium">{r.name}</td>
            <td className="py-0.5 pr-2">
              <span className="flex items-center gap-2">
                {r.capture !== null && <Meter value={r.capture} />}
                <span className={r.capture === null ? 'text-muted-foreground' : ''}>{r.captureText}</span>
              </span>
            </td>
            <td className="py-0.5 pr-2 text-right">{r.exempt ? '—' : r.savedText}</td>
            <td className="py-0.5 text-right">{r.exempt ? '—' : r.missedText}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TopRow({ v }: { v: ImpactView }) {
  return (
    <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-3">
      <Card size="sm">
        <CardContent className="flex flex-col gap-0.5">
          <span className="text-sm text-muted-foreground">Energy saved today · realized from finished naps</span>
          <span className="text-5xl font-semibold tracking-tight">{v.hero.kwh}</span>
          <span className="text-base">{v.hero.usd} · {v.hero.co2}</span>
        </CardContent>
      </Card>
      <Card size="sm">
        <CardContent className="flex flex-col gap-1.5">
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <Moon className="size-4" aria-hidden /> Still projected today
          </span>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm tabular-nums">
            <dt>Accepted, not finished</dt><dd className="text-right font-semibold">{v.projected.inProgress}</dd>
            <dt>Planned or on a card</dt><dd className="text-right font-semibold">{v.projected.planned}</dd>
          </dl>
          <span className="text-xs text-muted-foreground">Moves to “saved” only when a nap ends.</span>
        </CardContent>
      </Card>
      <Card size="sm">
        <CardContent className="flex h-full flex-col justify-center gap-1.5" aria-live="polite">
          <span className="flex items-center gap-2 text-base font-semibold">
            {v.delays.ok
              ? <CheckCircle2 className="size-6 shrink-0 text-(--impact-good)" aria-hidden />
              : <AlertTriangle className="size-6 shrink-0 text-(--impact-critical)" aria-hidden />}
            {v.delays.text}
          </span>
          <span className="text-xs text-muted-foreground">
            {v.delays.ok
              ? 'Patient care comes first: a nap never makes a patient wait.'
              : 'A nap would make a patient wait. Check the day board now.'}
          </span>
        </CardContent>
      </Card>
    </div>
  );
}

export function ImpactScreen({ present }: { present: boolean }) {
  const { state, error, dispatch } = useAppState({ include: ['history'] });
  const views = state ? impactViews(state) : null;
  const v = views?.now ?? null;

  return (
    <Tabs defaultValue="now" className="impact-root mx-auto w-full max-w-[1280px] gap-3 px-6 py-3" render={<main />}>
      <style>{VIZ_CSS}</style>
      {present && <style>{`html { font-size: ${PRESENT_ROOT_FONT_SIZE}; }`}</style>}
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Impact</h1>
          <p className="text-base text-muted-foreground">Care · Cost · Carbon at Lakeside Imaging</p>
        </div>
        <TabsList>
          <TabsTrigger value="now" className="px-3">Today and week</TabsTrigger>
          <TabsTrigger value="trace" className="px-3">Power trace</TabsTrigger>
          <TabsTrigger value="trends" className="px-3">Trends and summary</TabsTrigger>
          <TabsTrigger value="what-if" className="px-3">What-if</TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-3 text-sm">
          {v && <span className="tabular-nums text-muted-foreground">{v.clock}</span>}
          <Badge variant="outline" className="h-7 px-3 text-sm">Simulated data</Badge>
          {!present && (
            <>
              <Link href="/" className="underline-offset-4 hover:underline">Hub</Link>
              <Link href="/about" className="underline-offset-4 hover:underline">About</Link>
            </>
          )}
        </div>
      </header>

      {error && <p role="alert" className="text-sm text-destructive">Connection problem: {error}. Retrying…</p>}

      {!views || !v ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <TabsContent value="trends">
            <TrendsTab t={views.trends} send={dispatch} />
          </TabsContent>
          <TabsContent value="what-if">
            {state && <WhatIfTab state={state} />}
          </TabsContent>
          <TabsContent value="trace">
            {state && <PowerTraceTab state={state} />}
          </TabsContent>
          <TabsContent value="now" className="flex flex-col gap-3">
          <TopRow v={v} />
          <div className="grid grid-cols-3 gap-3">
            <SectionCard title="Care" icon={HeartPulse} rows={v.care} />
            <SectionCard title="Cost" icon={PiggyBank} rows={v.cost} note={`At ${v.priceNote} · edit on About`} />
            <SectionCard title="Carbon" icon={Leaf} rows={v.carbon} note={v.co2Note} />
          </div>
          <div className="grid grid-cols-[1.15fr_1fr] gap-3">
            <Card size="sm">
              <CardHeader>
                <CardTitle className="text-base">Scanner leaderboard · last 7 days</CardTitle>
              </CardHeader>
              <CardContent>
                <Leaderboard rows={v.leaderboard} />
              </CardContent>
            </Card>
            <Card size="sm">
              <CardContent>
                <EnergyChart days={v.days} />
              </CardContent>
            </Card>
          </div>
          </TabsContent>
        </>
      )}

      <footer className="text-xs text-muted-foreground">
        Lakeside Imaging is fictional and all data is synthetic. {APP_NAME} records decisions; it never controls a scanner. The MRI magnet is always on.
      </footer>
    </Tabs>
  );
}
