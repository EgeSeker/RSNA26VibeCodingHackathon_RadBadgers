import { describe, expect, it } from 'vitest';
import seedJson from '../../../data/seed.json';
import { ASSUMPTION_BOUNDS, DEFAULT_ASSUMPTIONS } from '@/lib/config';
import { ActionSchema } from '@/lib/actions';
import type { AppState } from '@/lib/types';
import {
  EDITABLE_KEYS, FULL_CITES, SOURCES, assumptionFields, co2Choice, parseAssumption, powerRows, restoreDefaultsActions,
} from './about-model';

const SEED = seedJson as unknown as AppState;
const withAssumptions = (assumptions: Record<string, number>): AppState => ({ ...SEED, assumptions });

describe('assumptionFields', () => {
  it('shows the six numeric assumptions with defaults and the config.set bounds', () => {
    const fields = assumptionFields(withAssumptions({}));
    expect(fields.map((f) => f.key)).toEqual([
      'PREP_LEAD_MIN', 'SAFETY_BUFFER_MIN', 'EXTRA_SETUP_CAP_MIN', 'MIN_NAP_MIN', 'MIN_SAVED_KWH', 'ELECTRICITY_USD_PER_KWH',
    ]);
    for (const f of fields) {
      expect(f).toMatchObject({ value: DEFAULT_ASSUMPTIONS[f.key], changed: false, ...ASSUMPTION_BOUNDS[f.key] });
      expect(f.label.length).toBeGreaterThan(0);
    }
  });

  it('marks an edited value as changed', () => {
    const price = assumptionFields(withAssumptions({ ELECTRICITY_USD_PER_KWH: 0.2 })).find((f) => f.key === 'ELECTRICITY_USD_PER_KWH')!;
    expect(price).toMatchObject({ value: 0.2, defaultValue: 0.13, changed: true });
  });
});

describe('parseAssumption', () => {
  it('accepts numbers inside the bounds, with an optional $', () => {
    expect(parseAssumption('ELECTRICITY_USD_PER_KWH', ' $0.20 ')).toEqual({ ok: true, value: 0.2 });
    expect(parseAssumption('PREP_LEAD_MIN', '15')).toEqual({ ok: true, value: 15 });
  });

  it('refuses blanks, words and values config.set would reject', () => {
    expect(parseAssumption('PREP_LEAD_MIN', '')).toEqual({ ok: false, error: 'Enter a number.' });
    expect(parseAssumption('PREP_LEAD_MIN', 'ten')).toEqual({ ok: false, error: 'Enter a number.' });
    expect(parseAssumption('SAFETY_BUFFER_MIN', '-5')).toEqual({ ok: false, error: 'Enter a number from 0 to 30.' });
    expect(parseAssumption('MIN_NAP_MIN', '0')).toEqual({ ok: false, error: 'Enter a number from 1 to 120.' });
  });

  it('agrees with the config.set schema at the edges', () => {
    for (const key of EDITABLE_KEYS) {
      const { min, max } = ASSUMPTION_BOUNDS[key];
      for (const value of [min, max, min - 1, max + 1]) {
        const ours = parseAssumption(key, String(value)).ok;
        const schema = ActionSchema.safeParse({ type: 'config.set', key, value }).success;
        expect(ours, `${key}=${value}`).toBe(schema);
      }
    }
  });
});

describe('CO2 factor and restore defaults', () => {
  it('knows the two EPA choices and flags anything else as custom', () => {
    expect(co2Choice(withAssumptions({}))).toEqual({ value: 0.394, isChoice: true });
    expect(co2Choice(withAssumptions({ GRID_KG_CO2_PER_KWH: 0.672 }))).toEqual({ value: 0.672, isChoice: true });
    expect(co2Choice(withAssumptions({ GRID_KG_CO2_PER_KWH: 0.5 }))).toEqual({ value: 0.5, isChoice: false });
  });

  it('restores only what changed, with valid config.set actions', () => {
    expect(restoreDefaultsActions(withAssumptions({}))).toEqual([]);
    const actions = restoreDefaultsActions(withAssumptions({ ELECTRICITY_USD_PER_KWH: 0.2, GRID_KG_CO2_PER_KWH: 0.672, SHALLOW_PREFERENCE: 0.2 }));
    expect(actions).toEqual([
      { type: 'config.set', key: 'ELECTRICITY_USD_PER_KWH', value: 0.13 },
      { type: 'config.set', key: 'GRID_KG_CO2_PER_KWH', value: 0.394 },
    ]);
    for (const a of actions) expect(ActionSchema.safeParse(a).success).toBe(true);
  });
});

describe('powerRows', () => {
  it('lists each scanner’s ready power and low-power states; CT-ED never naps', () => {
    const rows = powerRows(SEED);
    expect(rows.find((r) => r.id === 'MR-2')).toEqual({
      id: 'MR-2', name: 'MRI 2 · 3T', readyKw: '16.0 kW', exempt: false,
      states: 'Eco 10.0 kW (5 min) · Standby 7.4 kW (20 min)',
    });
    expect(rows.find((r) => r.id === 'CT-ED')).toMatchObject({ exempt: true, states: 'Always ready, never naps' });
  });
});

describe('sources', () => {
  it('every short cite has a full reference', () => {
    for (const s of SOURCES) expect(FULL_CITES[s.cite], s.cite).toBeTruthy();
  });
});
