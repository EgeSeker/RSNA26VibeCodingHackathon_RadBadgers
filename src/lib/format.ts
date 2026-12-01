/**
 * Time and unit helpers (CLAUDE.md §13 formats). Owned by workstream A.
 * Pure: no clock reads. Every function takes the time it works on.
 *
 * Relative imports carry the .ts extension so scripts/ can load this file
 * directly with Node.
 */
import { DEMO_TZ } from './config.ts';
import type { ISO } from './types.ts';

const MIN_MS = 60_000;

// ── Parsing and arithmetic ──────────────────────────────────────────────────

/** Epoch milliseconds of an ISO string. Throws on an invalid string. */
export function toMs(iso: ISO): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid ISO time: ${iso}`);
  return ms;
}

/** Whole or fractional minutes from a to b (positive when b is later). */
export function minutesBetween(a: ISO, b: ISO): number {
  return (toMs(b) - toMs(a)) / MIN_MS;
}

/** a + minutes, returned in the time zone's local offset. */
export function addMinutes(iso: ISO, minutes: number, tz: string = DEMO_TZ): ISO {
  return toZonedISO(toMs(iso) + minutes * MIN_MS, tz);
}

/** Earlier / later of two times. */
export function minISO(a: ISO, b: ISO): ISO { return toMs(a) <= toMs(b) ? a : b; }
export function maxISO(a: ISO, b: ISO): ISO { return toMs(a) >= toMs(b) ? a : b; }

/** Compare for sorting. */
export function compareISO(a: ISO, b: ISO): number { return toMs(a) - toMs(b); }

// ── Time zones ──────────────────────────────────────────────────────────────

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsCache.set(tz, f);
  }
  return f;
}

interface LocalParts { y: number; mo: number; d: number; h: number; mi: number; s: number }

function localParts(ms: number, tz: string): LocalParts {
  const p: Record<string, string> = {};
  for (const part of partsFormatter(tz).formatToParts(new Date(ms))) p[part.type] = part.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

/** Offset of the zone from UTC at this instant, in minutes (Chicago in December: -360). */
function offsetMin(ms: number, tz: string): number {
  const l = localParts(ms, tz);
  const asUtc = Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, l.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MIN_MS);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Epoch ms → 'YYYY-MM-DDTHH:mm:ss±HH:MM' in the zone. */
export function toZonedISO(ms: number, tz: string = DEMO_TZ): ISO {
  const l = localParts(ms, tz);
  const off = offsetMin(ms, tz);
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${l.y}-${pad(l.mo)}-${pad(l.d)}T${pad(l.h)}:${pad(l.mi)}:${pad(l.s)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Local wall time on a date → ISO with the right offset. `hhmm` may be '24:00' (end of day). */
export function atLocal(date: string, hhmm: string, tz: string = DEMO_TZ): ISO {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes settle the offset, including across DST changes.
  let ms = wallAsUtc - offsetMin(wallAsUtc, tz) * MIN_MS;
  ms = wallAsUtc - offsetMin(ms, tz) * MIN_MS;
  return toZonedISO(ms, tz);
}

/** Local calendar date 'YYYY-MM-DD' of an instant. */
export function localDate(iso: ISO, tz: string = DEMO_TZ): string {
  const l = localParts(toMs(iso), tz);
  return `${l.y}-${pad(l.mo)}-${pad(l.d)}`;
}

/** Local wall time 'HH:mm' (24 h) of an instant. */
export function localHHmm(iso: ISO, tz: string = DEMO_TZ): string {
  const l = localParts(toMs(iso), tz);
  return `${pad(l.h)}:${pad(l.mi)}`;
}

/** 'YYYY-MM-DD' plus n days (calendar arithmetic, no time zone involved). */
export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

// ── Display (§13: times as h:mm a in DEMO_TZ, always show units) ───────────

const timeCache = new Map<string, Intl.DateTimeFormat>();

/** '2:10 PM' in the zone. */
export function fmtTime(iso: ISO, tz: string = DEMO_TZ): string {
  let f = timeCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true });
    timeCache.set(tz, f);
  }
  // ICU uses a narrow no-break space before AM/PM; normalize to a plain space.
  return f.format(new Date(toMs(iso))).replace(/[  ]/g, ' ');
}

/** 'Tue, Dec 1' in the zone. */
export function fmtDay(iso: ISO, tz: string = DEMO_TZ): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' })
    .format(new Date(toMs(iso)));
}

/** 45 → '45 min', 130 → '2 h 10 min', 120 → '2 h'. Negative values keep their sign. */
export function fmtDuration(minutes: number): string {
  const sign = minutes < 0 ? '-' : '';
  const m = Math.round(Math.abs(minutes));
  if (m < 60) return `${sign}${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${sign}${h} h ${r} min` : `${sign}${h} h`;
}

/** Energy: 1 decimal on cards, 2 in tables (§13). */
export function fmtKwh(kwh: number, decimals = 1): string {
  return `${kwh.toFixed(decimals)} kWh`;
}

export function fmtUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

export function fmtKgCo2(kg: number, decimals = 1): string {
  return `${kg.toFixed(decimals)} kg CO2`;
}

export function fmtKw(kw: number, decimals = 1): string {
  return `${kw.toFixed(decimals)} kW`;
}
