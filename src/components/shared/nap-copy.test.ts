/**
 * Nap card copy (CLAUDE.md §7.6): the exact Marcus lines for T1 and T2, built the way
 * /tech builds them (engine state → templates), plus "Why not?" sentences.
 */
import { describe, expect, it } from 'vitest';
import { FIXTURE_NAP_T2_OFFERED } from '@/lib/fixtures';
import { resolveAssumptions } from '@/lib/config';
import type { AppState, Nap, NapRefusal } from '@/lib/types';
import { MARCUS_TEXT, MARCUS_TOKEN, advanceTo, apply, seedAt } from '@/server/test-helpers';
import {
  MAGNET_LINE, allReasons, extraSetupCategory, headlineReason, isNotableReason, napHeader, napTimeline, timelineSteps,
  reasonSentence, refusalSentence, savingsFor, savingsLine,
} from './nap-copy';

const NAP_ID = 'nap-MR-2-slot-marcus';
const a = resolveAssumptions();

function scanner(state: AppState, id = 'MR-2') {
  return state.scanners.find((s) => s.id === id)!;
}

function card(state: AppState, nap: Nap) {
  const s = scanner(state, nap.scannerId);
  const ctx = { scanner: s, nap, planCategory: extraSetupCategory(state, nap.nextSlotId) };
  return {
    header: napHeader(nap, s),
    timeline: napTimeline(nap, s),
    reason: headlineReason(ctx),
    savings: savingsLine(savingsFor(nap.projectedKwh, a)),
  };
}

/** Marcus writes at 11:05; the nurse resolves with a comfort plan, +10 min, at 11:20 (§11). */
function afterComfortPlan(): AppState {
  let s = apply(seedAt('11:05'), { type: 'concern.submit', token: MARCUS_TOKEN, text: MARCUS_TEXT }, 'patient').state;
  const c = s.concerns.find((x) => x.slotId === 'slot-marcus' && x.status !== 'resolved')!;
  s = advanceTo(s, '11:20');
  s = apply(s, {
    type: 'concern.resolve', concernId: c.id, outcome: 'plan_in_place',
    note: 'Comfort plan agreed.', extraSetupMin: 10, by: 'Dana K.',
  }, 'Dana K.').state;
  return s;
}

describe('nap card copy (§7.6)', () => {
  it('T1: planned lunch nap before any comfort plan', () => {
    const s = seedAt('11:00');
    const nap = s.naps.find((n) => n.id === NAP_ID)!;
    expect(card(s, nap)).toEqual({
      header: 'POWER-SAVE WINDOW · MRI 2',
      timeline: 'Standby from 12:22 PM → wake-up starts 1:35 PM → ready 1:55 PM',
      reason: 'Standby saves the most in this gap and still wakes in time',
      savings: 'Saves about 10.5 kWh · $1.36 · 4.1 kg CO2',
    });
  });

  it('T2: the comfort plan moves wake-up 10 min earlier and the card says why (L2)', () => {
    const s = afterComfortPlan();
    const nap = s.naps.find((n) => n.id === NAP_ID)!;
    expect(nap.reasons).toContain('extra_setup_10');
    expect(card(s, nap)).toEqual({
      header: 'POWER-SAVE WINDOW · MRI 2',
      timeline: 'Standby from 12:22 PM → wake-up starts 1:25 PM → ready 1:45 PM',
      reason: 'Ready 10 min earlier than usual: comfort plan for the next patient',
      savings: 'Saves about 9.0 kWh · $1.17 · 3.6 kg CO2',
    });
  });

  it('T2 offered at 12:20: "Standby now", exactly as in §7.6', () => {
    const s = afterComfortPlan();
    const nap: Nap = { ...s.naps.find((n) => n.id === NAP_ID)!, status: 'offered' };
    expect(napTimeline(nap, scanner(s))).toBe('Standby now → wake-up starts 1:25 PM → ready 1:45 PM');
    // The fixture agrees with the engine.
    expect(napTimeline(FIXTURE_NAP_T2_OFFERED, scanner(s))).toBe(napTimeline(nap, scanner(s)));
  });

  it('timeline as three steps, and the reason strip only when something changed the plan', () => {
    const t1 = seedAt('11:00').naps.find((n) => n.id === NAP_ID)!;
    expect(isNotableReason(t1)).toBe(false);
    const s = afterComfortPlan();
    const t2: Nap = { ...s.naps.find((n) => n.id === NAP_ID)!, status: 'offered' };
    expect(isNotableReason(t2)).toBe(true);
    expect(timelineSteps(t2, scanner(s))).toEqual([
      { label: 'Standby', value: 'now' },
      { label: 'Wake-up starts', value: '1:25 PM' },
      { label: 'Ready', value: '1:45 PM' },
    ]);
    expect(timelineSteps(t1, scanner(s))[0]).toEqual({ label: 'Standby from', value: '12:22 PM' });
  });

  it('never uses forbidden MRI wording', () => {
    const s = afterComfortPlan();
    const nap = s.naps.find((n) => n.id === NAP_ID)!;
    const ctx = { scanner: scanner(s), nap, planCategory: 'claustrophobia_anxiety' as const };
    const text = [...Object.values(card(s, nap)), ...allReasons(ctx), MAGNET_LINE].join(' ').toLowerCase();
    expect(text).not.toMatch(/turn(ed)? off|mri is off|switch(ed)? off/);
    expect(MAGNET_LINE).toBe('Magnet is always ON — MR safety zones unchanged');
  });

  it('every engine reason code has a sentence', () => {
    const s = seedAt('11:00');
    const nap = s.naps.find((n) => n.id === NAP_ID)!;
    const ctx = { scanner: scanner(s), nap };
    for (const code of [
      'deepest_saving', 'shallow_preferred', 'deep_infeasible', 'overnight', 'conf_overrun_risk',
      'conf_inpatient_hours', 'conf_new_gap', 'low_conf_quick_wake_only', 'on_call_quick_wake_only',
      'deep_nap_limit_reached', 'readyby_moved_earlier', 'woken_early', 'stat_wake', 'brief_veto', 'brief_shallower',
    ]) {
      expect(reasonSentence(code, ctx), code).toBeTruthy();
    }
    expect(reasonSentence('extra_setup_5', ctx)).toBe('Ready 5 min earlier than usual: prep plan for the next patient');
  });
});

describe('"Why not?" sentences', () => {
  const s = seedAt('11:00');
  const r = (code: NapRefusal['code'], detail?: NapRefusal['detail']): NapRefusal =>
    ({ scannerId: 'CT-1', gapStart: '', gapEnd: '', code, detail });

  it('T4 and T7 and the fleet rule', () => {
    expect(refusalSentence(r('below_min_saving', { bestSavedKwh: 0.083 }), scanner(s, 'CT-1'), a))
      .toBe('Would save only 0.08 kWh, under the 0.25 kWh threshold');
    expect(refusalSentence(r('always_ready'), scanner(s, 'CT-ED'), a))
      .toBe('CT ED is always ready for emergencies, so it never power-saves');
    expect(refusalSentence(r('fleet_rule'), scanner(s, 'CT-2'), a))
      .toBe('Fleet rule: at least one CT scanner stays ready during opening hours');
  });
});
