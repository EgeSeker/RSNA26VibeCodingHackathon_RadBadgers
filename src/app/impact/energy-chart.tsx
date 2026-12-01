'use client';
/**
 * Energy saved per day, last 7 days (§8.5, §12). One series, one hue, so no legend: the
 * title names it. Bars are at most 24 px wide with 4 px rounded tops; only today's bar is
 * labeled ("so far"), the rest read from the axis and the hover tooltip. A table view gives
 * every value without hover (accessibility). Animation is off because state polls every second.
 */
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { atLocal, fmtDay, fmtKwh } from '@/lib/format';
import type { DayBar } from './impact-model';

const PLOT_HEIGHT = 154;

function TooltipBody({ active, payload }: { active?: boolean; payload?: readonly { payload?: DayBar }[] }) {
  const d = payload?.[0]?.payload;
  if (!active || !d) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
      <div className="font-medium">{fmtDay(atLocal(d.date, '12:00'))}{d.partial ? ' · so far' : ''}</div>
      <div className="tabular-nums">{fmtKwh(d.kwh, 2)} saved</div>
    </div>
  );
}

export function EnergyChart({ days }: { days: DayBar[] }) {
  const [table, setTable] = useState(false);
  const lastIndex = days.length - 1;

  return (
    <div className="impact-viz flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Energy saved per day (kWh)</h3>
        <Button variant="ghost" size="sm" aria-pressed={table} onClick={() => setTable((t) => !t)}>
          {table ? 'Show chart' : 'Show table'}
        </Button>
      </div>
      {table ? (
        <table className="w-full text-sm" style={{ minHeight: PLOT_HEIGHT }}>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-0.5 font-medium">Day</th>
              <th className="py-0.5 text-right font-medium">Saved</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {days.map((d) => (
              <tr key={d.date} className="border-b last:border-0">
                <td className="py-0.5">{fmtDay(atLocal(d.date, '12:00'))}{d.partial ? ' (so far)' : ''}</td>
                <td className="py-0.5 text-right">{fmtKwh(d.kwh, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div style={{ height: PLOT_HEIGHT }} role="img" aria-label={`Energy saved per day: ${days.map((d) => `${d.label} ${fmtKwh(d.kwh, 1)}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={days} margin={{ top: 22, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--impact-grid)" strokeWidth={1} />
              <XAxis
                dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--impact-grid)' }} height={38} interval={0}
                tick={(p: { x?: number | string; y?: number | string; index?: number; payload?: { value?: string } }) => (
                  // Today's tick says "so far" on a second line: it always renders, even for a 0 kWh bar,
                  // which Recharts gives no bar label.
                  <text x={p.x} y={Number(p.y ?? 0) + 12} textAnchor="middle" fontSize={13} fill="var(--muted-foreground)">
                    {p.payload?.value}
                    {p.index === lastIndex && <tspan x={p.x} dy={15}>so far</tspan>}
                  </text>
                )}
              />
              <YAxis width={40} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }} allowDecimals={false} />
              <Tooltip cursor={{ fill: 'var(--impact-hover)' }} content={<TooltipBody />} isAnimationActive={false} />
              <Bar dataKey="kwh" fill="var(--impact-bar)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
                <LabelList
                  dataKey="kwh"
                  content={(p) => {
                    if (p.index !== lastIndex) return null;
                    const x = Number(p.x ?? 0) + Number(p.width ?? 0) / 2;
                    const y = Number(p.y ?? 0) - 8;
                    return (
                      <text x={x} y={y} textAnchor="middle" fontSize={13} fill="var(--foreground)">
                        {fmtKwh(Number(p.value ?? 0), 1)}
                      </text>
                    );
                  }}
                />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
