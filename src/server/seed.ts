/**
 * Initial state: a deep copy of data/seed.json, with assumption overrides from
 * env (ELECTRICITY_USD_PER_KWH, GRID_KG_CO2_PER_KWH) applied once (CLAUDE.md §5).
 * `sim.reset` calls this again, so reset always returns to the same day.
 */
import { envAssumptionOverrides } from '@/lib/config';
import type { AppState } from '@/lib/types';
import seedJson from '../../data/seed.json';

export function loadSeed(): AppState {
  const state = structuredClone(seedJson) as unknown as AppState;
  state.assumptions = { ...state.assumptions, ...envAssumptionOverrides() };
  return state;
}
