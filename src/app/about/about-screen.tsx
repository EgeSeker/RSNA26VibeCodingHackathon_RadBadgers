'use client';
/**
 * /about (CLAUDE.md §4, §12): how it works, the fixed priority order, editable assumptions
 * (config.set, bounded by ASSUMPTION_BOUNDS), scanner power profiles, limits and sources.
 * For judges. Projector first: 1280×720, no scrolling. `?present=1` hides the links but keeps
 * the normal font size: this text-heavy page does not fit 720 px at the hub's 17 px.
 * An edit applies to every screen at once; Reset day on the hub restores the defaults.
 */
import { BookOpen, Gauge, Info, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppState, type DispatchOutcome } from '@/hooks/use-app-state';
import type { ActionInput } from '@/lib/actions';
import { APP_NAME } from '@/lib/config';
import type { AppState } from '@/lib/types';
import {
  CO2_CHOICES, FULL_CITES, SOURCES, assumptionFields, co2Choice, parseAssumption, powerRows, restoreDefaultsActions,
  type AssumptionField,
} from './about-model';

/** Who the action log names for an edit here (the demo has no login, like the hub's sim controls). */
const ACTOR = 'presenter';

type Send = (action: ActionInput, actor: string) => Promise<DispatchOutcome>;

function AssumptionInput({ field, send }: { field: AssumptionField; send: Send }) {
  const id = useId();
  // null = not editing: show the value in state, which every screen shares.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  const commit = async () => {
    if (draft === null) return;
    const parsed = parseAssumption(field.key, draft);
    if (!parsed.ok) { setError(parsed.error); return; }
    if (parsed.value !== field.value) {
      const r = await send({ type: 'config.set', key: field.key, value: parsed.value }, ACTOR);
      if (!r.ok) { setError(r.error ?? 'Not saved. Try again.'); return; }
    }
    setError(undefined);
    setDraft(null);
  };

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <label htmlFor={id} className="text-sm">{field.label}</label>
          <Tooltip>
            <TooltipTrigger className="text-muted-foreground" aria-label={`About ${field.label}`}>
              <Info className="size-3.5" aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{field.help} Default {field.defaultValue} {field.unit}.</TooltipContent>
          </Tooltip>
          {field.changed && <span className="text-xs text-muted-foreground">(edited)</span>}
        </span>
        <span className="flex items-center gap-1.5">
          <Input
            id={id} inputMode="decimal" autoComplete="off"
            value={draft ?? String(field.value)}
            onChange={(e) => { setDraft(e.target.value); setError(undefined); }}
            onBlur={() => { void commit(); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') { setDraft(null); setError(undefined); }
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            className="h-7 w-16 text-right tabular-nums"
          />
          <span className="w-14 text-xs text-muted-foreground">{field.unit}</span>
        </span>
      </div>
      {error && <p id={`${id}-error`} role="alert" className="text-right text-xs text-destructive">{error}</p>}
    </div>
  );
}

function Co2Picker({ state, send }: { state: AppState; send: Send }) {
  const { value, isChoice } = co2Choice(state);
  const [error, setError] = useState<string>();
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm">Grid CO2 factor (EPA, eGRID 2022)</legend>
      <RadioGroup
        value={isChoice ? String(value) : ''}
        onValueChange={async (v) => {
          const r = await send({ type: 'config.set', key: 'GRID_KG_CO2_PER_KWH', value: Number(v) }, ACTOR);
          setError(r.ok ? undefined : r.error ?? 'Not saved. Try again.');
        }}
        className="gap-1"
        aria-label="Grid CO2 factor"
      >
        {CO2_CHOICES.map((c) => (
          <label key={c.value} className="flex items-center gap-2 text-sm">
            {/* Base UI's radio is a span, so the wrapping label does not name it: name it directly. */}
            <RadioGroupItem value={String(c.value)} aria-label={`${c.value} kg CO2 per kWh, ${c.label}`} />
            <span className="tabular-nums">{c.value} kg per kWh</span>
            <span className="text-muted-foreground">· {c.label}</span>
          </label>
        ))}
      </RadioGroup>
      {!isChoice && <p className="text-xs text-muted-foreground">In use: {value} kg per kWh, set for this server.</p>}
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </fieldset>
  );
}

function Assumptions({ state, send }: { state: AppState; send: Send }) {
  const restore = restoreDefaultsActions(state);
  const [busy, setBusy] = useState(false);
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden /> Assumptions you can change
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {assumptionFields(state).map((f) => <AssumptionInput key={f.key} field={f} send={send} />)}
        <Co2Picker state={state} send={send} />
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">Applies to every screen at once.</p>
          <Button
            variant="outline" size="sm" disabled={busy || restore.length === 0}
            onClick={async () => {
              setBusy(true);
              for (const a of restore) await send(a, ACTOR);
              setBusy(false);
            }}
          >
            Restore defaults
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function PowerProfiles({ state }: { state: AppState }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Gauge className="size-4 text-muted-foreground" aria-hidden /> Scanner power profiles
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <table className="w-full text-xs">
          <caption className="sr-only">Ready power and low-power states with wake-up time for each scanner</caption>
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="pb-0.5 font-normal">Scanner</th>
              <th className="pb-0.5 font-normal">Ready</th>
              <th className="pb-0.5 font-normal">Low-power states (wake-up)</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {powerRows(state).map((r) => (
              <tr key={r.id} className="border-t">
                <th scope="row" className="py-0.5 pr-2 text-left font-medium whitespace-nowrap">{r.id}</th>
                <td className="py-0.5 pr-2 whitespace-nowrap">{r.readyKw}</td>
                <td className="py-0.5">{r.states}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-muted-foreground">Illustrative values inside published ranges, not vendor or metered numbers.</p>
      </CardContent>
    </Card>
  );
}

export function AboutScreen({ present }: { present: boolean }) {
  const { state, error, dispatch } = useAppState();

  return (
    <main className="mx-auto flex w-full max-w-[1280px] flex-col gap-3 px-6 py-3">
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">About {APP_NAME}</h1>
          <p className="text-base text-muted-foreground">How it works, what we assume, and where the numbers come from</p>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <Badge variant="outline" className="h-7 px-3 text-sm">Simulated data</Badge>
          {!present && (
            <>
              <Link href="/" className="underline-offset-4 hover:underline">Hub</Link>
              <Link href="/impact" className="underline-offset-4 hover:underline">Impact</Link>
            </>
          )}
        </div>
      </header>

      {error && <p role="alert" className="text-sm text-destructive">Connection problem: {error}. Retrying…</p>}

      <div className="grid grid-cols-[1fr_1.1fr_1fr] items-start gap-3">
        <div className="flex flex-col gap-3">
          <Card size="sm">
            <CardHeader><CardTitle className="text-base">How it works</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              <p>For every slot: is the patient ready, and is the scanner ready?</p>
              <ul className="flex list-disc flex-col gap-1 pl-5">
                <li><b>HeadsUp.</b> Patients send concerns from their phone. AI sorts and routes each one; staff resolve it on a shared board.</li>
                <li><b>PowerNap.</b> Rests a scanner in gaps long enough to wake it in time, with a one-tap card for the technologist.</li>
                <li><b>The link.</b> Extra setup from a resolved concern moves the wake-up earlier.</li>
              </ul>
              <div>
                <p>
                  <span className="font-medium">Priority, always: </span>
                  <span className="sr-only">1.</span> patient care and timeliness, <span className="sr-only">2.</span> then staff workload, <span className="sr-only">3.</span> then energy.
                </p>
                <p className="mt-1 text-muted-foreground">Fill the slot if you can, nap the scanner if you can’t, and never make a patient wait for a nap.</p>
              </div>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="size-4 text-muted-foreground" aria-hidden /> Limits
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                <li>Synthetic data only. No login: not for real patients.</li>
                <li>Never controls a scanner: it records a decision; the tech uses the vendor console.</li>
                <li>MRI magnet always on: eco and standby only, safety zones unchanged.</li>
                <li>AI never clears a safety question; staff approve every resolution and reply.</li>
                <li>The routing table is a starting point, not clinical policy.</li>
              </ul>
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-col gap-3">
          {state ? (
            <>
              <Assumptions state={state} send={dispatch} />
              <PowerProfiles state={state} />
            </>
          ) : (
            <>
              <Skeleton className="h-80 w-full" />
              <Skeleton className="h-40 w-full" />
            </>
          )}
        </div>

        <Card size="sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <BookOpen className="size-4 text-muted-foreground" aria-hidden /> Sources
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            <p className="rounded-md bg-muted px-2.5 py-2">
              Energy dollars are modest: roughly $900–$3,000 per MRI scanner per year (Van Sant 2026; Woolen 2023).
              The case is carbon at no capital cost, plus rescued slots and fewer surprises at the scanner door.
            </p>
            <ul className="flex flex-col gap-1.5">
              {SOURCES.map((s) => (
                <li key={s.cite}>
                  {s.claim} <cite className="text-xs text-muted-foreground not-italic" title={FULL_CITES[s.cite]}>{s.cite}</cite>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
