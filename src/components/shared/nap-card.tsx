'use client';
/**
 * PowerNap card (CLAUDE.md §7.6). Tablet at arm's length: 44 px+ touch targets, one
 * primary action, big times. All copy comes from templates in nap-copy.ts.
 *
 * Every line of §7.6 is on the card, laid out so it reads in a glance:
 *
 *   ☾ POWER-SAVE WINDOW · MRI 2                               confidence: high
 *   Next patient
 *   2:10 PM · Marcus B.  MRI brain
 *   ┌ STANDBY ─────┐   ┌ WAKE-UP STARTS ┐   ┌ READY ───┐
 *   │ now          │ → │ 1:25 PM        │ → │ 1:45 PM  │
 *   └──────────────┘   └────────────────┘   └──────────┘
 *   ⏱ Ready 10 min earlier than usual: comfort plan for the next patient   (only when notable)
 *   Saves about  9.0 kWh · $1.17 · 3.6 kg CO2
 *   [ Power-save now ]   [ Not now ▾ ]   Why?
 *   ─────────────────────────────────────────
 *   Magnet is always ON — MR safety zones unchanged
 */
import { ArrowRight, ChevronDown, HelpCircle, Magnet, Moon, Sunrise, Timer } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { resolveAssumptions } from '@/lib/config';
import { fmtDay, fmtDuration, fmtKgCo2, fmtKwh, fmtTime, fmtUsd, localDate, minutesBetween, toMs } from '@/lib/format';
import { cn } from '@/lib/utils';
import { DECLINE_REASONS, type AppState, type DeclineReason, type ISO, type Nap, type Scanner } from '@/lib/types';
import {
  CONFIDENCE_LABEL, DECLINE_LABEL, MAGNET_LINE, allReasons, extraSetupCategory, headlineReason,
  isNotableReason, napHeader, reasonSentence, savingsFor, stateLabel, timelineSteps,
} from './nap-copy';

export interface NapCardActions {
  accept: () => void;
  decline: (reason: DeclineReason) => void;
  wake: () => void;
}

const CONF_CODES = ['conf_overrun_risk', 'conf_inpatient_hours', 'conf_new_gap'];

function WhyPanel({ state, nap, scanner }: { state: AppState; nap: Nap; scanner: Scanner }) {
  const a = resolveAssumptions(state.assumptions);
  const ctx = { scanner, nap, planCategory: extraSetupCategory(state, nap.nextSlotId) };
  const reasons = allReasons({ ...ctx, nap: { ...nap, reasons: nap.reasons.filter((c) => !CONF_CODES.includes(c)) } });
  const conf = nap.reasons.filter((c) => CONF_CODES.includes(c)).map((c) => reasonSentence(c, ctx)!);
  const next = nap.nextSlotId ? state.slots.find((s) => s.id === nap.nextSlotId) : undefined;
  const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId);
  const extraMin = next ? Math.max(0, Math.round(minutesBetween(nap.readyAt, next.start) - a.PREP_LEAD_MIN - a.SAFETY_BUFFER_MIN)) : 0;

  return (
    <div className="flex flex-col gap-3 text-base">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      {next && (
        <div>
          <p className="font-medium">Ready {fmtTime(nap.readyAt)} for the {fmtTime(next.start)} patient</p>
          <p className="text-sm text-muted-foreground">
            {a.PREP_LEAD_MIN} min prep{extraMin > 0 && <> + {extraMin} min extra setup</>} + {a.SAFETY_BUFFER_MIN} min safety margin
            {lp && <>. Wake-up takes {lp.wakeMin} min.</>}
          </p>
        </div>
      )}
      <div>
        <p className="font-medium">Confidence {CONFIDENCE_LABEL[nap.confidence]}</p>
        <p className="text-sm text-muted-foreground">
          {conf.length ? conf.join('. ') : 'Nothing on the schedule suggests an overrun.'}
        </p>
      </div>
      <p className="border-t pt-2 text-sm text-muted-foreground">
        This records your decision. Change the power state on the scanner console.
      </p>
    </div>
  );
}

function Timeline({ nap, scanner }: { nap: Nap; scanner: Scanner }) {
  const steps = timelineSteps(nap, scanner);
  return (
    <ol className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2" aria-label="Power-save timeline">
      {steps.map((s, i) => (
        <li key={s.label} className="contents">
          {i > 0 && <ArrowRight className="size-6 text-indigo-400" aria-hidden />}
          <div className={cn('rounded-xl px-4 py-3', i === 2 ? 'bg-emerald-50' : 'bg-indigo-50')}>
            <p className={cn('text-sm font-semibold uppercase tracking-wide', i === 2 ? 'text-emerald-800' : 'text-indigo-800')}>
              {s.label}
            </p>
            <p className="text-3xl font-semibold tabular-nums text-foreground">{s.value}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Stat({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="tabular-nums">
      <b className="text-lg font-semibold">{value}</b> <span className="text-muted-foreground">{unit}</span>
    </span>
  );
}

export function NapCard({
  state, nap, scanner, now, actions, busy = false, savedSoFar,
}: {
  state: AppState; nap: Nap; scanner: Scanner; now: ISO;
  actions: NapCardActions; busy?: boolean;
  /** kWh saved so far while resting or waking. Passed in so the number has one source. */
  savedSoFar?: number;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  const a = resolveAssumptions(state.assumptions);
  const next = nap.nextSlotId ? state.slots.find((s) => s.id === nap.nextSlotId) : undefined;
  const patient = next?.patientId ? state.patients.find((p) => p.id === next.patientId) : undefined;
  const ctx = { scanner, nap, planCategory: extraSetupCategory(state, nap.nextSlotId) };
  const reason = isNotableReason(nap) ? headlineReason(ctx) : undefined;
  const savings = savingsFor(nap.projectedKwh, a);
  const label = stateLabel(scanner, nap.lowPowerId);
  const active = nap.status === 'accepted' || nap.status === 'napping' || nap.status === 'waking';
  const tomorrow = next && localDate(next.start) !== localDate(now);
  // Split "1.2 kWh" → value and unit for the stat row.
  const split = (s: string) => { const i = s.indexOf(' '); return { value: s.slice(0, i), unit: s.slice(i + 1) }; };

  return (
    <Card className={cn('border-2', active ? 'border-indigo-500' : 'border-indigo-200', nap.status === 'planned' && 'opacity-90')}>
      <CardContent className="flex flex-col gap-4 px-6 pt-1">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-base font-semibold tracking-wide text-indigo-800">
            <Moon className="size-5" aria-hidden /> {napHeader(nap, scanner)}
          </p>
          <span className="rounded-full border px-3 py-1 text-sm">confidence: <b>{CONFIDENCE_LABEL[nap.confidence]}</b></span>
        </div>

        {/* Next patient */}
        {next && (
          <div>
            <p className="text-sm text-muted-foreground">Next patient</p>
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-2xl font-semibold tabular-nums">
                {tomorrow ? `${fmtDay(next.start)}, ` : ''}{fmtTime(next.start)}{patient && <> · {patient.displayName}</>}
              </span>
              {next.exam && <span className="text-lg text-muted-foreground">{next.exam.name}</span>}
            </p>
          </div>
        )}

        {/* The three big steps */}
        <Timeline nap={nap} scanner={scanner} />

        {/* Only when something changed the plan */}
        {reason && (
          <p className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-base text-amber-950">
            <Timer className="size-5 shrink-0 text-amber-700" aria-hidden /> {reason}
          </p>
        )}

        {/* Live status while accepted / resting / waking */}
        {nap.status === 'napping' && (
          <div className="grid grid-cols-2 gap-4 rounded-xl bg-indigo-100/60 px-5 py-3" aria-live="polite">
            <div>
              <p className="text-sm text-indigo-900">{label} · wake-up starts in</p>
              <p className="text-4xl font-semibold tabular-nums text-indigo-950">
                {fmtDuration(Math.max(0, minutesBetween(now, nap.wakeStart)))}
              </p>
            </div>
            <div>
              <p className="text-sm text-indigo-900">Saved so far</p>
              <p className="text-4xl font-semibold tabular-nums text-indigo-950">{fmtKwh(savedSoFar ?? 0, 2)}</p>
            </div>
          </div>
        )}
        {nap.status === 'waking' && (
          <div className="flex items-center gap-3 rounded-xl bg-amber-50 px-5 py-4" aria-live="polite">
            <Sunrise className="size-8 text-amber-700" aria-hidden />
            <div>
              <p className="text-2xl font-semibold tabular-nums">
                Waking up · ready in {fmtDuration(Math.max(0, minutesBetween(now, nap.readyAt)))}
              </p>
              <p className="text-base tabular-nums text-muted-foreground">Saved {fmtKwh(savedSoFar ?? 0, 2)}</p>
            </div>
          </div>
        )}
        {nap.status === 'accepted' && (
          <p className="rounded-xl bg-indigo-100/60 px-5 py-4 text-lg text-indigo-950">
            Accepted · {label.toLowerCase()} {toMs(nap.napStart) <= toMs(now) ? 'starting now' : `at ${fmtTime(nap.napStart)}`}
          </p>
        )}

        {/* Projected savings: hidden once waking, where "Saved" above is the real number */}
        {nap.status !== 'waking' && <p className="flex flex-wrap items-baseline gap-x-2 text-base">
          <span className="text-muted-foreground">Saves about</span>
          <Stat {...split(fmtKwh(savings.kwh))} />
          <span className="text-muted-foreground">·</span>
          <Stat value={fmtUsd(savings.usd)} unit="" />
          <span className="text-muted-foreground">·</span>
          <Stat {...split(fmtKgCo2(savings.kgCo2))} />
        </p>}

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-3">
          {nap.status === 'offered' && (
            <>
              <Button className="h-14 min-w-60 bg-indigo-700 px-6 text-lg hover:bg-indigo-800" disabled={busy} onClick={actions.accept}>
                <Moon className="size-5" aria-hidden /> Power-save now
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  disabled={busy}
                  className="inline-flex h-14 items-center gap-2 rounded-lg border bg-background px-5 text-lg font-medium hover:bg-muted disabled:opacity-50"
                >
                  Not now <ChevronDown className="size-5" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-60">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Reason</DropdownMenuLabel>
                    {DECLINE_REASONS.map((r) => (
                      <DropdownMenuItem key={r} className="h-11 text-base" onClick={() => actions.decline(r)}>
                        {DECLINE_LABEL[r]}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          {(nap.status === 'napping' || nap.status === 'accepted') && (
            <Button variant="outline" className="h-14 min-w-44 px-6 text-lg" disabled={busy} onClick={actions.wake}>
              <Sunrise className="size-5" aria-hidden /> {nap.status === 'napping' ? 'Wake now' : 'Cancel power-save'}
            </Button>
          )}
          {nap.status === 'planned' && (
            <p className="text-base text-muted-foreground">Opens for a decision at {fmtTime(nap.gapStart)}</p>
          )}
          <Popover open={whyOpen} onOpenChange={setWhyOpen}>
            <PopoverTrigger className="ml-auto inline-flex h-14 items-center gap-2 rounded-lg px-4 text-lg font-medium underline-offset-4 hover:bg-muted hover:underline">
              <HelpCircle className="size-5" aria-hidden /> Why?
            </PopoverTrigger>
            <PopoverContent className="w-[26rem] p-4" side="top" align="end">
              <WhyPanel state={state} nap={nap} scanner={scanner} />
            </PopoverContent>
          </Popover>
        </div>

      </CardContent>
      {/* Safety footer on every MRI card (rule 4) */}
      {scanner.modality === 'MR' && (
        <CardFooter className="gap-2 px-6 py-3 text-sm font-medium text-slate-700">
          <Magnet className="size-4" aria-hidden /> {MAGNET_LINE}
        </CardFooter>
      )}
    </Card>
  );
}
