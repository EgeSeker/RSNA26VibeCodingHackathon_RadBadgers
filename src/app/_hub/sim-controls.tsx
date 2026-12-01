'use client';
/** Presenter controls for the sim clock and scenarios (CLAUDE.md §4 `/`, §11). */
import { FastForward, Pause, Play, RotateCcw, SkipForward } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { ActionInput } from '@/lib/actions';
import { SIM_SPEEDS } from '@/lib/config';
import { addMinutes } from '@/lib/format';
import type { AppState, ScenarioMode } from '@/lib/types';
import { initialScenarioPick } from './hub-model';

/** Scenario files are added by the integrator under data/scenarios/; the picker only names them. */
const SCENARIOS = [
  { id: 'a-day-at-lakeside', label: 'A day at Lakeside' },
  { id: 'no-standby', label: 'No standby' },
  { id: '', label: 'None' },
] as const;

const ACTOR = 'presenter';

export function SimControls({
  state, send,
}: {
  state: AppState;
  send: (action: ActionInput, actor: string) => Promise<{ ok: boolean; error?: string }>;
}) {
  // Not keyed on the running scenario, so the presenter's last pick survives a Reset (#21).
  const [scenario, setScenario] = useState<string>(() => initialScenarioPick(state));
  const [mode, setMode] = useState<ScenarioMode>(state.scenario?.mode ?? 'autoplay');
  const [error, setError] = useState<string>();
  const { playing, speed, now } = state.clock;

  const run = async (action: ActionInput) => {
    const r = await send(action, ACTOR);
    setError(r.ok ? undefined : r.error);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="lg" className="h-11 min-w-28 text-base" onClick={() => run({ type: playing ? 'sim.pause' : 'sim.play' })}>
          {playing ? <Pause /> : <Play />}
          {playing ? 'Pause' : 'Play'}
        </Button>
        <div className="flex gap-1" role="group" aria-label="Sim speed">
          {SIM_SPEEDS.map((s) => (
            <Button
              key={s} size="lg" className="h-11 min-w-14 text-base" variant={s === speed ? 'default' : 'outline'}
              aria-pressed={s === speed} onClick={() => run({ type: 'sim.speed', speed: s })}
            >
              {s}×
            </Button>
          ))}
        </div>
        <Button size="lg" variant="outline" className="h-11 text-base" onClick={() => run({ type: 'sim.jump', to: addMinutes(now, 15) })}>
          <FastForward /> +15 min
        </Button>
        <Button size="lg" variant="outline" className="h-11 text-base" onClick={() => run({ type: 'sim.jump' })} title="Jump to the next scripted event, or 15 minutes if there is none">
          <SkipForward /> Next event
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-muted-foreground">Scenario</span>
        {SCENARIOS.map((s) => (
          <Button
            key={s.id || 'none'} variant={scenario === s.id ? 'default' : 'outline'} aria-pressed={scenario === s.id}
            className="h-9" onClick={() => setScenario(s.id)}
          >
            {s.label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-muted-foreground">Mode</span>
        {(['autoplay', 'interactive'] as const).map((m) => (
          <Button
            key={m} variant={mode === m ? 'default' : 'outline'} aria-pressed={mode === m} className="h-9 capitalize"
            onClick={() => setMode(m)}
          >
            {m}
          </Button>
        ))}
        <Button
          variant="destructive" className="h-9"
          onClick={() => run(scenario ? { type: 'sim.reset', scenario, mode } : { type: 'sim.reset', mode })}
        >
          <RotateCcw /> Reset day
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
