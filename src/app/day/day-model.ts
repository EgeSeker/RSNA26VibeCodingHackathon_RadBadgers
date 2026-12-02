/**
 * Pure view model for the day board (CLAUDE.md §4 `/day`, L2, L5).
 * State and `now` in, lanes with positions (percent of the day window) out.
 * No clock reads, no React.
 */
import { standingVetoes } from '@/components/shared/nap-copy';
import { blockedSlotHint, readinessBySlot } from '@/engine/readiness';
import { atLocal, fmtTime, localDate, toMs } from '@/lib/format';
import type { AppState, ISO, Nap, NapRefusalCode, Readiness, Scanner, Slot } from '@/lib/types';

/** The board shows 6 AM to 8 PM: the opening hours plus overnight wake-ups and tuck-ins. */
export const DAY_FROM = '06:00';
export const DAY_TO = '20:00';

export interface DayWindow { from: ISO; to: ISO; fromMs: number; spanMs: number }

export function dayWindow(now: ISO): DayWindow {
  const date = localDate(now);
  const from = atLocal(date, DAY_FROM);
  const to = atLocal(date, DAY_TO);
  return { from, to, fromMs: toMs(from), spanMs: toMs(to) - toMs(from) };
}

/** Position of an instant in the window, 0–100, clamped. */
export function pct(w: DayWindow, iso: ISO): number {
  return Math.min(100, Math.max(0, ((toMs(iso) - w.fromMs) / w.spanMs) * 100));
}

const inWindow = (w: DayWindow, from: ISO, to: ISO) => toMs(to) > w.fromMs && toMs(from) < w.fromMs + w.spanMs;

/** Hour ticks for the ruler: '6 AM', '7 AM', … */
export function hourTicks(w: DayWindow): { left: number; label: string }[] {
  const out: { left: number; label: string }[] = [];
  const date = localDate(w.from);
  const [h0] = DAY_FROM.split(':').map(Number);
  const [h1] = DAY_TO.split(':').map(Number);
  for (let h = h0; h <= h1; h++) {
    const iso = atLocal(date, `${String(h).padStart(2, '0')}:00`);
    out.push({ left: pct(w, iso), label: fmtTime(iso).replace(':00', '') });
  }
  return out;
}

export interface SlotBar {
  slot: Slot; left: number; width: number;
  label: string; title: string;
  readiness: Readiness;
  /** cancelled, moved or no-show: the time is free again (L4) */
  freed: boolean;
  /** finished, or already over at `now` */
  done: boolean;
  /** L5: "becomes a 45-min gap if not cleared by 8:30 AM" */
  hint?: string;
}

export interface NapBar {
  nap: Nap; left: number; restWidth: number; wakeWidth: number;
  /** planned or offered: not decided yet (drawn lighter) */
  tentative: boolean;
  /** 'Ready 1:45 PM', plus '· 10 min earlier' when a prep plan moved it (L2) */
  readyLabel: string;
  readyLeft: number;
  wakeLeft: number;
  title: string;
}

interface MarkBase { left: number; width: number; gapStart: ISO; gapEnd: ISO }
/**
 * A gap with no power-save and a "Why not?": an engine refusal (§7.3), or `brief_veto`, a nap
 * the day brief removed (§10), which the engine never re-plans and never refuses.
 */
export type WhyNotMark = MarkBase & ({ code: NapRefusalCode } | { code: 'brief_veto'; nap: Nap });

export interface Lane { scanner: Scanner; slots: SlotBar[]; naps: NapBar[]; whyNot: WhyNotMark[] }

const FREED: ReadonlySet<Slot['status']> = new Set(['cancelled', 'moved', 'no_show']);
const SHOWN_NAPS: ReadonlySet<Nap['status']> = new Set(['planned', 'offered', 'accepted', 'napping', 'waking', 'completed', 'woken_early']);
/** Refusals worth a marker on the board. Short gaps and the always-ready ED CT are noise there. */
const SHOWN_REFUSALS: ReadonlySet<NapRefusalCode> = new Set([
  'fleet_rule', 'patient_arrived', 'addon_waiting', 'gap_decision_open', 'below_min_saving',
  'deep_nap_limit', 'on_call_no_quick_state', 'low_conf_no_quick_state', 'brief_shallower_no_quick_state',
]);

function slotLabel(state: AppState, slot: Slot): string {
  if (slot.kind === 'qa') return 'QA';
  if (slot.kind === 'service') return 'Service';
  return state.patients.find((p) => p.id === slot.patientId)?.displayName ?? 'Exam';
}

function earlierBy(nap: Nap): number {
  return nap.reasons
    .map((r) => /^extra_setup_(\d+)$/.exec(r)?.[1])
    .filter((x): x is string => !!x)
    .reduce((m, x) => Math.max(m, Number(x)), 0);
}

export function dayLanes(state: AppState, now: ISO): Lane[] {
  const w = dayWindow(now);
  const readiness = readinessBySlot(state, now);
  const nowMs = toMs(now);

  return state.scanners.map((scanner) => {
    const slots: SlotBar[] = state.slots
      .filter((s) => s.scannerId === scanner.id && inWindow(w, s.start, s.end))
      .sort((a, b) => toMs(a.start) - toMs(b.start))
      .map((slot) => {
        const left = pct(w, slot.start);
        const r = readiness[slot.id] ?? 'ready';
        const freed = FREED.has(slot.status);
        const h = !freed && r === 'blocked' ? blockedSlotHint(slot, state.concerns) : undefined;
        const label = slotLabel(state, slot);
        return {
          slot, left, width: pct(w, slot.end) - left, label, readiness: r, freed,
          done: slot.status === 'completed' || toMs(slot.end) <= nowMs,
          title: `${fmtTime(slot.start)}–${fmtTime(slot.end)} · ${label}${slot.exam ? ` · ${slot.exam.name}` : ''}${freed ? ' · freed' : ''}`,
          hint: h ? `Becomes a ${h.gapMin}-min gap if not cleared by ${fmtTime(h.clearBy)}` : undefined,
        };
      });

    const naps: NapBar[] = state.naps
      .filter((n) => n.scannerId === scanner.id && SHOWN_NAPS.has(n.status) && inWindow(w, n.napStart, n.readyAt))
      .map((nap) => {
        const left = pct(w, nap.napStart);
        const wakeLeft = pct(w, nap.wakeStart);
        const readyLeft = pct(w, nap.readyAt);
        const early = earlierBy(nap);
        const lp = scanner.lowPower.find((l) => l.id === nap.lowPowerId)?.label ?? nap.lowPowerId;
        return {
          nap, left, restWidth: wakeLeft - left, wakeWidth: readyLeft - wakeLeft, wakeLeft, readyLeft,
          tentative: nap.status === 'planned' || nap.status === 'offered',
          readyLabel: localDate(nap.readyAt) !== localDate(now)
            ? `${toMs(nap.readyAt) > nowMs ? 'Tuck-in · ready' : 'Ready'} ${fmtTime(nap.readyAt)} ${toMs(nap.readyAt) > nowMs ? 'tomorrow' : ''}`.trim()
            : `Ready ${fmtTime(nap.readyAt)}${early ? ` · ${early} min earlier` : ''}`,
          title: `${lp} ${fmtTime(nap.napStart)} · wake-up starts ${fmtTime(nap.wakeStart)} · ready ${fmtTime(nap.readyAt)} · ${nap.status}`,
        };
      });

    const refused: WhyNotMark[] = (state.refusals ?? [])
      .filter((r) => r.scannerId === scanner.id && SHOWN_REFUSALS.has(r.code) && inWindow(w, r.gapStart, r.gapEnd))
      .map((r) => {
        const left = pct(w, r.gapStart);
        return { left, width: pct(w, r.gapEnd) - left, code: r.code, gapStart: r.gapStart, gapEnd: r.gapEnd };
      });
    // A window the day brief removed keeps a marker, so the AI decision is never silent (§13).
    const vetoed: WhyNotMark[] = standingVetoes(state, scanner.id)
      .filter(({ nap, gapEnd }) => inWindow(w, nap.gapStart, gapEnd)
        && !naps.some((b) => toMs(b.nap.napStart) < toMs(gapEnd) && toMs(nap.gapStart) < toMs(b.nap.readyAt)))
      .map(({ nap, gapEnd }) => {
        const left = pct(w, nap.gapStart);
        return { left, width: pct(w, gapEnd) - left, code: 'brief_veto' as const, nap, gapStart: nap.gapStart, gapEnd };
      });
    const whyNot = [...refused, ...vetoed].sort((a, b) => toMs(a.gapStart) - toMs(b.gapStart));

    return { scanner, slots, naps, whyNot };
  });
}

// ── Summary cards above the board ───────────────────────────────────────────

export type ActionKind = 'overdue' | 'blocked' | 'attention' | 'fill_or_nap' | 'nap_offer';

export interface ActionItem {
  kind: ActionKind; key: string;
  /** 'Elena M.' / 'MRI 2 · 10:15–11:30 AM freed' / 'CT 1' (power-save offer) */
  title: string;
  /** 'MRI 2 · 10:30 AM · clear by 8:30 AM' */
  detail: string;
  href: string;
  /** sort key: when it must be done */
  dueMs: number;
}

const ACTION_RANK: Record<ActionKind, number> = { overdue: 0, blocked: 1, attention: 2, fill_or_nap: 3, nap_offer: 4 };

/**
 * "Needs action": patients first (overdue, blocked, open concerns on slots that are
 * still to come), then fill-or-nap decisions (L4), then power-save offers waiting
 * for a tap. Patient care before energy (rule 3).
 */
export function dayActions(state: AppState, now: ISO): ActionItem[] {
  const nowMs = toMs(now);
  const readiness = readinessBySlot(state, now);
  const short = (id: string) => {
    const s = state.scanners.find((x) => x.id === id);
    return s ? s.name.split(' · ')[0] : id;
  };
  const out: ActionItem[] = [];

  for (const slot of state.slots) {
    const r = readiness[slot.id];
    if (r !== 'overdue' && r !== 'blocked' && r !== 'attention') continue;
    if (FREED.has(slot.status) || slot.status === 'completed' || toMs(slot.end) <= nowMs) continue;
    const open = state.concerns.filter((c) => c.slotId === slot.id && c.status !== 'resolved');
    const clearBy = open.map((c) => c.resolveBy).sort((a, b) => toMs(a) - toMs(b))[0];
    const due = r === 'overdue' ? 'overdue' : `clear by ${fmtTime(clearBy)}`;
    out.push({
      kind: r, key: slot.id,
      title: slotLabel(state, slot),
      detail: `${short(slot.scannerId)} · ${fmtTime(slot.start)} · ${due}`,
      href: '/board',
      dueMs: toMs(clearBy ?? slot.start),
    });
  }

  for (const g of state.gapDecisions) {
    if (g.status !== 'open') continue;
    out.push({
      kind: 'fill_or_nap', key: g.id,
      title: `${short(g.scannerId)} · ${fmtTime(g.start)}–${fmtTime(g.end)} freed`,
      detail: g.candidates.length ? `${g.candidates.length} standby patient${g.candidates.length > 1 ? 's' : ''} fit · fill or nap` : 'No standby patient fits · fill or nap',
      href: '/board', dueMs: toMs(g.start),
    });
  }

  for (const n of state.naps) {
    if (n.status !== 'offered') continue;
    out.push({
      kind: 'nap_offer', key: n.id,
      title: short(n.scannerId),
      detail: `ready again ${fmtTime(n.readyAt)}`,
      href: `/tech/${n.scannerId}`, dueMs: toMs(n.napStart),
    });
  }

  return out.sort((a, b) => ACTION_RANK[a.kind] - ACTION_RANK[b.kind] || a.dueMs - b.dueMs);
}

export interface RestingItem { scannerId: string; name: string; state: string; readyAt?: ISO }

/** Scanners in power-save now (entering, napping or waking), with when they are ready again. */
export function restingNow(state: AppState): RestingItem[] {
  return state.scanners
    .filter((s) => ['entering', 'napping', 'waking'].includes(s.power.state))
    .map((s) => {
      const nap = state.naps.find((n) => n.scannerId === s.id && ['accepted', 'napping', 'waking'].includes(n.status));
      const lp = s.lowPower.find((l) => l.id === s.power.lowPowerId)?.label ?? 'Power-save';
      return {
        scannerId: s.id, name: s.name.split(' · ')[0],
        state: s.power.state === 'waking' ? 'Waking up' : lp,
        readyAt: nap?.readyAt,
      };
    });
}

export interface NextNapItem { nap: Nap; name: string; earlierMin: number }

/** The next planned power-save windows today, soonest first. Offers waiting for a tap are under Needs action. */
export function nextNaps(state: AppState, now: ISO, limit = 3): NextNapItem[] {
  const today = localDate(now);
  return state.naps
    .filter((n) => n.status === 'planned' && n.kind === 'gap' && localDate(n.napStart) === today)
    .sort((a, b) => toMs(a.napStart) - toMs(b.napStart))
    .slice(0, limit)
    .map((nap) => ({
      nap,
      name: state.scanners.find((s) => s.id === nap.scannerId)?.name.split(' · ')[0] ?? nap.scannerId,
      earlierMin: earlierBy(nap),
    }));
}
