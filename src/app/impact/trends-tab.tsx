'use client';
/**
 * /impact → Trends and summary (CLAUDE.md §8.5, §10, L7): the weekly summary under Care ·
 * Cost · Carbon with three actions, concerns by category for the last 7 days, daily care
 * numbers, and a staff-editable prep tip for each of the top 3 categories. "Adopt" dispatches
 * `prep.adopt`, which adds the tip to "Good to know before your scan" on the patient page.
 */
import { CheckCircle2, ListChecks, MessageSquareText, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import type { DispatchOutcome } from '@/hooks/use-app-state';
import type { ActionInput } from '@/lib/actions';
import type { CareDayRow, CategoryBar, PrepRow, TrendsView } from './impact-model';

/** Who the action log names for an adopted tip (no login in the demo, like the hub). */
const ACTOR = 'presenter';

type Send = (action: ActionInput, actor: string) => Promise<DispatchOutcome>;

function Summary({ t }: { t: TrendsView }) {
  const s = t.summary;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <MessageSquareText className="size-4 text-muted-foreground" aria-hidden /> Weekly summary
          <Badge variant={t.sourceLabel === 'AI' ? 'secondary' : 'outline'} className="ml-1">
            {t.sourceLabel === 'AI' ? <><Sparkles className="size-3" aria-hidden /> AI</> : 'Template'}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {([['Care', s.care], ['Cost', s.cost], ['Carbon', s.carbon]] as const).map(([h, text]) => (
          <p key={h}><span className="font-semibold">{h}. </span>{text}</p>
        ))}
        <div>
          <p className="flex items-center gap-1.5 font-semibold">
            <ListChecks className="size-4 text-muted-foreground" aria-hidden /> Next actions
          </p>
          <ol className="list-decimal pl-5">
            {s.actions.map((a) => <li key={a}>{a}</li>)}
          </ol>
        </div>
      </CardContent>
    </Card>
  );
}

function CareByDay({ t }: { t: TrendsView }) {
  return (
    <Card size="sm">
      <CardHeader><CardTitle className="text-base">Care by day</CardTitle></CardHeader>
      <CardContent>
        {/* Days across, measures down: three short rows fit 720 px where seven tall ones did not. */}
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="py-0.5 pr-2 text-left font-normal"><span className="sr-only">Measure</span></th>
              {t.careDays.map((d) => (
                <th key={d.date} scope="col" className="py-0.5 pl-1 text-right font-normal">
                  {d.label}{d.partial && <span className="sr-only"> so far</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {([
              ['Resolved before arrival', (d: CareDayRow) => d.resolvedBeforeArrival],
              ['Median time to owner', (d: CareDayRow) => d.medianToOwner],
              ['Feedback “helpful”', (d: CareDayRow) => d.feedback],
            ] as const).map(([label, pick]) => (
              <tr key={label} className="border-b last:border-0">
                <th scope="row" className="py-0.5 pr-2 text-left font-normal">{label}</th>
                {t.careDays.map((d) => <td key={d.date} className="py-0.5 pl-1 text-right whitespace-nowrap">{pick(d)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

/** Ranked horizontal bars, one hue (a meter list): name, bar, count. */
function Categories({ bars, others }: { bars: CategoryBar[]; others: TrendsView['others'] }) {
  return (
    <Card size="sm">
      <CardHeader><CardTitle className="text-base">Concerns by category · last 7 days</CardTitle></CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-1 text-sm">
          {bars.map((b) => (
            <li key={b.category} className="grid grid-cols-[11rem_1fr_2.5rem] items-center gap-2">
              <span className="truncate">{b.label}</span>
              <span className="h-2 overflow-hidden rounded-full bg-(--impact-track)" aria-hidden>
                <span className="block h-full rounded-full bg-(--impact-bar)" style={{ width: `${Math.round(b.share * 100)}%` }} />
              </span>
              <span className="text-right tabular-nums">{b.count}</span>
            </li>
          ))}
          {others.categories > 0 && (
            <li className="grid grid-cols-[11rem_1fr_2.5rem] gap-2 text-muted-foreground">
              <span>{others.categories} more categories</span><span /><span className="text-right tabular-nums">{others.count}</span>
            </li>
          )}
        </ul>
      </CardContent>
    </Card>
  );
}

function PrepTip({ row, adopted, send }: { row: PrepRow; adopted: readonly string[]; send: Send }) {
  const [text, setText] = useState(row.tip);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const tip = text.trim();
  const isAdopted = adopted.includes(tip);
  const id = `tip-${row.category}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm">
        <span className="font-medium">{row.label}</span>
        <span className="text-muted-foreground"> · {row.count} concerns</span>
      </label>
      <div className="flex items-start gap-2">
        <Textarea
          id={id} rows={2} maxLength={280} value={text}
          onChange={(e) => { setText(e.target.value); setError(undefined); }}
          className="min-h-0 flex-1 resize-none py-1 text-sm"
        />
        {isAdopted ? (
          <span className="flex h-7 w-20 items-center justify-center gap-1 text-sm">
            <CheckCircle2 className="size-4 text-(--impact-good)" aria-hidden /> Adopted
          </span>
        ) : (
          <Button
            size="sm" className="w-20" disabled={busy || !tip}
            onClick={async () => {
              setBusy(true);
              const r = await send({ type: 'prep.adopt', tip, category: row.category }, ACTOR);
              setBusy(false);
              if (!r.ok) setError(r.error ?? 'Not saved. Try again.');
            }}
          >
            Adopt
          </Button>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function PrepSuggestions({ t, send }: { t: TrendsView; send: Send }) {
  return (
    <Card size="sm">
      <CardHeader><CardTitle className="text-base">Prep tips for the top categories</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-2">
        {t.prep.map((row) => <PrepTip key={row.category} row={row} adopted={t.adopted} send={send} />)}
        <p className="text-xs text-muted-foreground">
          Adopted tips appear on every patient’s page under “Good to know before your scan”. Edit the wording first if you like.
        </p>
      </CardContent>
    </Card>
  );
}

export function TrendsTab({ t, send }: { t: TrendsView; send: Send }) {
  return (
    <div className="grid grid-cols-[1.05fr_1fr] items-start gap-3">
      <div className="flex flex-col gap-3">
        <Summary t={t} />
        <CareByDay t={t} />
      </div>
      <div className="flex flex-col gap-3">
        <Categories bars={t.categories} others={t.others} />
        <PrepSuggestions t={t} send={send} />
      </div>
    </div>
  );
}
