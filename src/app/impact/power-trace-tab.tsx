'use client';
/**
 * /impact → Power trace (CLAUDE.md §14 P1-16): one scanner's day, midnight to midnight. The
 * ready baseline (gray) against the simulated draw (blue, dashed after now), with the saving
 * between them shaded: solid where it happened, hatched where it is still a projection
 * (rule 7). Status is never color alone: a legend names every mark, the projection is
 * hatched and dashed, and "Show table" lists every rest period. Below the chart, "Saved
 * today" and "Still projected today" are this scanner's share of the Today tab's cards
 * (metrics.ts booking, with dollars and CO2), and the chart's own areas are shown apart, in
 * kWh only, as "Rested during these 24 hours, by the minute". Numbers come from
 * power-trace-model.ts (engine: src/engine/trace.ts). Animation is off because state polls
 * every second. Power states are simulated (rule 2), and the chart says so.
 */
import { ShieldCheck } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip as HintTooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { MAGNET_LINE } from '@/components/shared/nap-copy';
import { APP_NAME } from '@/lib/config';
import { fmtKw, fmtTime } from '@/lib/format';
import type { AppState } from '@/lib/types';
import { isoAt } from '@/engine/time';
import {
  DEFAULT_TRACE_SCANNER, powerTraceView, tickLabel, type PowerTraceView, type TraceChartPoint, type TraceLine,
} from './power-trace-model';

/**
 * Chart colors (dataviz reference palette): the draw and both saving bands in series blue
 * (#2a78d6 light / #3987e5 dark, the /impact bar color), the baseline in secondary ink.
 */
const TRACE_CSS = `
.trace-root { --trace-draw: #2a78d6; --trace-saved: rgb(42 120 214 / 0.30); --trace-hatch: rgb(42 120 214 / 0.75);
  --trace-hatch-wash: rgb(42 120 214 / 0.06); --trace-baseline: #52514e; --trace-now: #0b0b0b; --trace-grid: oklch(0.922 0 0); }
.dark .trace-root { --trace-draw: #3987e5; --trace-saved: rgb(57 135 229 / 0.34); --trace-hatch: rgb(57 135 229 / 0.85);
  --trace-hatch-wash: rgb(57 135 229 / 0.08); --trace-baseline: #c3c2b7; --trace-now: #f0efec; --trace-grid: oklch(1 0 0 / 10%); }
`;
const HATCH_ID = 'power-trace-hatch';
const PLOT_HEIGHT = 300;
const EPS = 0.0005;

/** The hatch for projected saving, defined once and used by the chart and the legend. */
function HatchDefs() {
  return (
    <svg width="0" height="0" aria-hidden className="absolute">
      <defs>
        <pattern id={HATCH_ID} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="var(--trace-hatch-wash)" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--trace-hatch)" strokeWidth="1.5" />
        </pattern>
      </defs>
    </svg>
  );
}

function LegendItem({ swatch, label }: { swatch: ReactNode; label: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <svg width="22" height="12" aria-hidden className="shrink-0">{swatch}</svg>
      <span>{label}</span>
    </li>
  );
}

function Legend({ v }: { v: PowerTraceView }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground" aria-label="Legend">
      <LegendItem swatch={<line x1="1" y1="6" x2="21" y2="6" stroke="var(--trace-baseline)" strokeWidth="2" />} label={`Ready baseline ${v.readyKw}`} />
      <LegendItem swatch={<line x1="1" y1="6" x2="21" y2="6" stroke="var(--trace-draw)" strokeWidth="2" />} label="Simulated draw" />
      <LegendItem swatch={<line x1="1" y1="6" x2="21" y2="6" stroke="var(--trace-draw)" strokeWidth="2" strokeDasharray="5 3" />} label="Planned draw" />
      {!v.alwaysReady && (
        <>
          <LegendItem swatch={<rect x="1" y="1" width="20" height="10" rx="2" fill="var(--trace-saved)" />} label="Rested so far (realized)" />
          <LegendItem swatch={<rect x="1" y="1" width="20" height="10" rx="2" fill={`url(#${HATCH_ID})`} />} label="Projected saving" />
        </>
      )}
    </ul>
  );
}

function TraceTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: TraceChartPoint }[] }) {
  const d = payload?.[0]?.payload;
  if (!active || !d) return null;
  const draw = d.draw ?? d.planned ?? d.baseline;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
      <div className="font-medium">{fmtTime(isoAt(d.ms))} · {d.phase}</div>
      <div className="tabular-nums"><span className="font-semibold">{fmtKw(draw)}</span> {d.draw === null ? 'planned draw' : 'simulated draw'}</div>
      <div className="tabular-nums text-muted-foreground">{fmtKw(d.baseline)} ready baseline</div>
      {d.savedKw > EPS && <div className="tabular-nums">{fmtKw(d.savedKw)} below baseline, realized</div>}
      {d.projectedKw > EPS && <div className="tabular-nums">{fmtKw(d.projectedKw)} below baseline, projected</div>}
    </div>
  );
}

function Chart({ v }: { v: PowerTraceView }) {
  return (
    <div style={{ height: PLOT_HEIGHT }} role="img" aria-label={v.ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={v.points} margin={{ top: 20, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--trace-grid)" strokeWidth={1} />
          <XAxis
            dataKey="ms" type="number" domain={[v.fromMs, v.endMs]} ticks={v.ticks} tickFormatter={tickLabel}
            tickLine={false} axisLine={{ stroke: 'var(--trace-grid)' }} tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
          />
          <YAxis
            domain={[0, v.yMax]} ticks={v.yTicks} width={40} tickLine={false} axisLine={false}
            tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
          />
          <Area dataKey="saved" type="stepAfter" stroke="none" fill="var(--trace-saved)" fillOpacity={1} isAnimationActive={false} activeDot={false} />
          <Area dataKey="projected" type="stepAfter" stroke="none" fill={`url(#${HATCH_ID})`} fillOpacity={1} isAnimationActive={false} activeDot={false} />
          <Line dataKey="baseline" type="stepAfter" stroke="var(--trace-baseline)" strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
          <Line dataKey="draw" type="stepAfter" stroke="var(--trace-draw)" strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
          <Line
            dataKey="planned" type="stepAfter" stroke="var(--trace-draw)" strokeWidth={2} strokeDasharray="6 4"
            dot={false} activeDot={false} isAnimationActive={false}
          />
          <ReferenceLine
            x={v.nowMs} stroke="var(--trace-now)" strokeWidth={1.5}
            label={{ value: v.nowLabel, position: 'top', fill: 'var(--foreground)', fontSize: 12 }}
          />
          <Tooltip content={<TraceTooltip />} cursor={{ stroke: 'var(--muted-foreground)', strokeWidth: 1 }} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function RestTable({ v }: { v: PowerTraceView }) {
  return (
    <div style={{ minHeight: PLOT_HEIGHT }}>
      {v.rows.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">
          {v.alwaysReady ? 'Always ready, never power-saves: no rest periods.' : 'No rest periods today.'}
        </p>
      ) : (
        <table className="w-full text-sm">
          <caption className="sr-only">Rest periods on {v.title}, {v.dayLabel}</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-1 pr-3 font-medium">State</th>
              <th className="py-1 pr-3 font-medium">Resting</th>
              <th className="py-1 pr-3 font-medium">Status</th>
              <th className="py-1 pr-3 text-right font-medium">Rested so far</th>
              <th className="py-1 text-right font-medium">Still ahead</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {v.rows.map((r) => (
              <tr key={r.napId} className="border-b last:border-0">
                <td className="py-1 pr-3">{r.state}</td>
                <td className="py-1 pr-3">
                  {r.resting}
                  {r.bookedOn && <span className="text-muted-foreground"> · began {r.bookedOn}</span>}
                </td>
                <td className="py-1 pr-3">{r.status}</td>
                <td className="py-1 pr-3 text-right">{r.saved}</td>
                <td className="py-1 text-right">{r.projected}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Label · value rows; each label carries its hint in a tooltip. */
function HintList({ lines, className = '' }: { lines: TraceLine[]; className?: string }) {
  return (
    <dl className={`grid grid-cols-[1fr_auto] gap-x-3 text-sm tabular-nums ${className}`}>
      {lines.map((m) => (
        <div key={m.label} className="contents">
          <dt>
            <HintTooltip>
              <TooltipTrigger className="cursor-help text-left underline decoration-dotted underline-offset-4">{m.label}</TooltipTrigger>
              <TooltipContent>{m.hint}</TooltipContent>
            </HintTooltip>
          </dt>
          <dd className="text-right">{m.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Totals({ v }: { v: PowerTraceView }) {
  if (v.alwaysReady) {
    return (
      <Card size="sm">
        <CardContent className="flex items-center gap-3">
          <ShieldCheck className="size-6 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <p className="text-base font-semibold">Always ready, never power-saves</p>
            <p className="text-sm text-muted-foreground">
              {v.shortName} is kept ready for emergencies, so it draws its {v.readyKw} ready power all day. Nothing is saved
              or projected, and it is exempt from the leaderboard.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }
  return (
    <div className="grid grid-cols-[1fr_1fr_1.35fr] gap-3">
      <Card size="sm">
        <CardContent className="flex flex-col gap-0.5">
          <span className="text-sm text-muted-foreground">Saved today · realized from finished naps</span>
          <span className="text-3xl font-semibold tracking-tight">{v.saved.kwh}</span>
          <span className="text-sm">{v.saved.usd} · {v.saved.co2}</span>
          <span className="text-xs text-muted-foreground">
            {v.shortName}’s share of “Energy saved today” on the first tab: whole naps, on the day they began, once they end.
          </span>
        </CardContent>
      </Card>
      <Card size="sm">
        <CardContent className="flex flex-col gap-1">
          <span className="text-sm text-muted-foreground">Still projected today</span>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 text-sm tabular-nums">
            <dt>Accepted, not finished</dt><dd className="text-right font-semibold">{v.projected.inProgress}</dd>
            <dt>Planned or on a card</dt><dd className="text-right font-semibold">{v.projected.planned}</dd>
          </dl>
          <span className="text-xs text-muted-foreground">Moves to “saved” only when a nap ends.</span>
        </CardContent>
      </Card>
      <Card size="sm">
        <CardContent className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-muted-foreground">Rested during these 24 hours, by the minute</span>
            <span className="font-semibold tabular-nums">{v.byMinute.rested}</span>
          </span>
          <HintList lines={v.byMinute.rows} />
          {/* The hatched area is a projection: kept apart from the rested rows above (rule 7). */}
          <HintList lines={[v.byMinute.ahead]} className="border-t pt-1" />
          <span className="text-xs text-muted-foreground">
            Chart areas, split at midnight. Dollars and CO2 count only finished naps.
          </span>
        </CardContent>
      </Card>
    </div>
  );
}

export function PowerTraceTab({ state }: { state: AppState }) {
  const [scannerId, setScannerId] = useState(DEFAULT_TRACE_SCANNER);
  const [table, setTable] = useState(false);
  const v = useMemo(() => powerTraceView(state, scannerId), [state, scannerId]);

  return (
    <div className="trace-root flex flex-col gap-3">
      <style>{TRACE_CSS}</style>
      <HatchDefs />
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5" role="group" aria-label="Scanner">
          {v.options.map((o) => (
            <Button
              key={o.id} size="sm" variant={o.id === v.scannerId ? 'default' : 'outline'} aria-pressed={o.id === v.scannerId}
              onClick={() => setScannerId(o.id)}
            >
              {o.label}
            </Button>
          ))}
        </div>
        <Button variant="ghost" size="sm" aria-pressed={table} onClick={() => setTable((x) => !x)}>
          {table ? 'Show chart' : 'Show table'}
        </Button>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-base">
            <span className="flex items-center gap-2">
              {v.title} · power draw, kW · {v.dayLabel}
              {v.alwaysReady && (
                <Badge variant="outline" className="gap-1">
                  <ShieldCheck className="size-3.5" aria-hidden /> Always ready, never power-saves
                </Badge>
              )}
            </span>
            <Legend v={v} />
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-1.5">
          {table ? <RestTable v={v} /> : <Chart v={v} />}
          <p className="text-xs text-muted-foreground">
            Power states are simulated from illustrative profiles: {APP_NAME} records decisions and never controls a scanner.
            {v.isMri && ` ${MAGNET_LINE}.`}
          </p>
        </CardContent>
      </Card>

      <Totals v={v} />
    </div>
  );
}
