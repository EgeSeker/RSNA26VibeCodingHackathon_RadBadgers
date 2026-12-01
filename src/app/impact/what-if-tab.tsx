'use client';
/**
 * /impact → What-if (CLAUDE.md §12, P1-17): scanners × naps per day × average saving per nap ×
 * days per year → a year's kWh, dollars and CO2, always labeled a projection. The inputs are
 * local to this page (nothing is dispatched); defaults come from the fleet and the full days of
 * history (`whatIfDefaults` in src/engine/metrics.ts). Price and CO2 factor are the ones in use.
 */
import { Calculator, TrendingUp } from 'lucide-react';
import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import type { AppState } from '@/lib/types';
import { whatIfDefaults, type WhatIfInput } from '@/engine/metrics';
import { parseWhatIf, whatIfFields, whatIfView, type WhatIfField } from './impact-model';

/** `onChange(null)` while the text is not a valid number, so the results can show they are stale. */
function Field({ field, value, onChange }: { field: WhatIfField; value: number; onChange: (v: number | null) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const invalid = draft !== null && parseWhatIf(field.key, draft) === null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium">{field.label}</label>
        <span className="flex items-center gap-1.5">
          <Input
            id={id} inputMode="decimal" autoComplete="off"
            value={draft ?? String(value)}
            onChange={(e) => {
              setDraft(e.target.value);
              onChange(parseWhatIf(field.key, e.target.value));
            }}
            // Leaving the field drops invalid text and shows the last valid value again.
            onBlur={() => { setDraft(null); onChange(value); }}
            aria-invalid={invalid || undefined}
            aria-describedby={`${id}-hint`}
            className="h-8 w-24 text-right tabular-nums"
          />
          <span className="w-16 text-xs text-muted-foreground">{field.unit}</span>
        </span>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground" aria-live="polite">
        {invalid
          ? <span className="text-destructive">Enter a number from {field.min} to {field.max}.</span>
          : field.hint}
      </p>
    </div>
  );
}

export function WhatIfTab({ state }: { state: AppState }) {
  const defaults = whatIfDefaults(state);
  const [input, setInput] = useState<WhatIfInput>(() => ({
    scanners: defaults.scanners, napsPerDay: defaults.napsPerDay, kwhPerNap: defaults.kwhPerNap, daysPerYear: defaults.daysPerYear,
  }));
  const [version, setVersion] = useState(0);   // remounts the fields on reset, dropping any draft text
  const [invalid, setInvalid] = useState<ReadonlySet<keyof WhatIfInput>>(new Set());
  const v = whatIfView(input, state);
  const stale = invalid.size > 0;
  const set = (key: keyof WhatIfInput) => (value: number | null) => {
    setInvalid((prev) => {
      const next = new Set(prev);
      if (value === null) next.add(key); else next.delete(key);
      return next;
    });
    if (value !== null) setInput((p) => ({ ...p, [key]: value }));
  };

  return (
    <div className="grid grid-cols-[1fr_1.1fr] items-start gap-3">
      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Calculator className="size-4 text-muted-foreground" aria-hidden /> What if every scanner rested like this?
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {whatIfFields(defaults).map((f) => (
            <Field key={`${f.key}-${version}`} field={f} value={input[f.key]} onChange={set(f.key)} />
          ))}
          <div className="flex items-center justify-between gap-3 border-t pt-2">
            <p className="text-xs text-muted-foreground">
              Scanners × naps per day × saving per nap × days per year. Changes stay on this page.
            </p>
            <Button
              variant="outline" size="sm"
              onClick={() => {
                setInput({ scanners: defaults.scanners, napsPerDay: defaults.napsPerDay, kwhPerNap: defaults.kwhPerNap, daysPerYear: defaults.daysPerYear });
                setInvalid(new Set());
                setVersion((n) => n + 1);
              }}
            >
              Use defaults
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <TrendingUp className="size-4 text-muted-foreground" aria-hidden /> A year, projected
            <Badge variant="outline" className="ml-1">Projection</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3" aria-live="polite">
          {stale && (
            <p role="status" className="text-sm text-destructive">Fix the highlighted input; these figures use its last valid value.</p>
          )}
          <div className={`flex flex-col gap-3 ${stale ? 'opacity-40' : ''}`}>
          <div>
            <p className="text-sm text-muted-foreground">Energy a year</p>
            <p className="text-5xl font-semibold tracking-tight">{v.kwh}</p>
          </div>
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border px-3 py-2">
              <dt className="text-sm text-muted-foreground">Dollars a year</dt>
              <dd className="text-2xl font-semibold">{v.usd}</dd>
              <dd className="text-xs text-muted-foreground">at {v.priceNote}</dd>
            </div>
            <div className="rounded-lg border px-3 py-2">
              <dt className="text-sm text-muted-foreground">CO2 avoided a year</dt>
              <dd className="text-2xl font-semibold">{v.co2}</dd>
              <dd className="text-xs text-muted-foreground">at {v.co2Note}</dd>
            </div>
          </dl>
          <p className="text-sm">
            That is <span className="font-semibold">{v.usdPerScanner}</span> per scanner a year. Published estimates for low-power
            strategies are roughly $900–$3,000 per MRI scanner per year (Van Sant 2026; Woolen 2023).
          </p>
          </div>
          <p className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
            A projection from simulated days and illustrative power profiles, not a measurement. Meter real scanners before
            quoting savings. Price and CO2 factor can be changed on About.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
