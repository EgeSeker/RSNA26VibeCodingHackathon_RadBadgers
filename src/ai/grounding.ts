/**
 * Number grounding for AI-written text (CLAUDE.md §10). Workstream D. Pure, no I/O, safe to
 * import anywhere.
 *
 * Every number in a brief or summary must exist in the input the text was written from,
 * after the same rounding: "9.0 kWh" is grounded by an input value 9.03 (rounded to the one
 * decimal written), "$1.17" by 1.1739. If any number is not grounded, the caller discards
 * the text and uses its template (rule 7: no number on screen that state did not produce).
 */

/** A number as written in text: its value and how many decimals it was written with. */
export interface WrittenNumber { raw: string; value: number; decimals: number }

// Digits with optional thousands commas and decimals, not glued to a name on the left
// ("CO2", "T6", and "MR-2" after a letter and a hyphen are not numbers). A leading '-' is not
// part of a number: ranges like "25–33%" and "8-10" read as two numbers.
const NOT_IN_NAME = '(?<![A-Za-z0-9_.])(?<![A-Za-z]-)';
const NUMBER_RE = new RegExp(
  `${NOT_IN_NAME}\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|${NOT_IN_NAME}(?<!,)\\d+(?:\\.\\d+)?`, 'g',
);

/** Every number written in `text`, in order. "1,498.7" is one number; "CO2" and "MR-2" are none. */
export function writtenNumbers(text: string): WrittenNumber[] {
  return [...text.matchAll(NUMBER_RE)].map((m) => {
    const raw = m[0];
    const plain = raw.replace(/,/g, '');
    const dot = plain.indexOf('.');
    return { raw, value: Number(plain), decimals: dot < 0 ? 0 : plain.length - dot - 1 };
  });
}

/** Every finite number anywhere inside `input` (objects, arrays, nested). Strings are not read. */
export function inputNumbers(input: unknown, out: number[] = []): number[] {
  if (typeof input === 'number') {
    if (Number.isFinite(input)) out.push(input);
  } else if (Array.isArray(input)) {
    for (const v of input) inputNumbers(v, out);
  } else if (input && typeof input === 'object') {
    for (const v of Object.values(input)) inputNumbers(v, out);
  }
  return out;
}

const roundTo = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

/** Numbers in `text` that no input value matches at the precision they were written with. */
export function ungroundedNumbers(text: string, input: unknown): string[] {
  const values = inputNumbers(input);
  return writtenNumbers(text)
    .filter((w) => !values.some((v) => roundTo(v, w.decimals) === w.value))
    .map((w) => w.raw);
}

/** True when every number in every string is grounded in `input`. */
export function isGrounded(texts: readonly string[], input: unknown): boolean {
  return texts.every((t) => ungroundedNumbers(t, input).length === 0);
}

// ── Clock times (the day brief) ─────────────────────────────────────────────
// "12:22 PM" would read as the two numbers 12 and 22, which a brief's input does not hold
// as numbers: its times are strings formatted the way the screen shows them (fmtTime). A time
// is grounded when the same clock time is written somewhere in the input's strings; the time
// is then removed from the text before its other numbers are checked (CLAUDE.md §10: "the LLM
// never produces times ... of its own").

const TIME_RE = /(?<![\d:.])(1[0-2]|0?[1-9]):([0-5]\d)(?![\d:])(?:\s?([AaPp])(?:\.\s?[Mm]\.|\s?[Mm])(?![A-Za-z]))?/g;

/** A clock time as written: 'h:mm', plus 'AM' / 'PM' when the text says which. */
export interface WrittenTime { raw: string; hm: string; ampm?: 'AM' | 'PM' }

/** Every 12-hour clock time written in `text` ("6:45 AM", "12:22pm", "1:35"), in order. */
export function writtenTimes(text: string): WrittenTime[] {
  return [...text.matchAll(TIME_RE)].map((m) => ({
    raw: m[0], hm: `${Number(m[1])}:${m[2]}`,
    ...(m[3] ? { ampm: (m[3].toUpperCase() === 'A' ? 'AM' : 'PM') as 'AM' | 'PM' } : {}),
  }));
}

/** Every clock time written in the strings anywhere inside `input`, as 'h:mm AM' (or 'h:mm' without a suffix). */
export function inputTimes(input: unknown, out = new Set<string>()): Set<string> {
  if (typeof input === 'string') {
    for (const t of writtenTimes(input)) out.add(t.ampm ? `${t.hm} ${t.ampm}` : t.hm);
  } else if (Array.isArray(input)) {
    for (const v of input) inputTimes(v, out);
  } else if (input && typeof input === 'object') {
    for (const v of Object.values(input)) inputTimes(v, out);
  }
  return out;
}

/** Anything clock-like left once the 12-hour times are taken out ("16:00", "0:30"): never grounded. */
const OTHER_CLOCK_RE = /\d{1,2}:\d{2}/g;

/**
 * Times in `text` that the input does not hold, then numbers that no input value matches.
 * A time written with AM/PM must match an input time exactly; one written without must match
 * the h:mm of some input time. A 24-hour time ("16:00") is never grounded: the inputs write
 * times the way the screen does. So for an input with no times at all (the weekly summary),
 * every clock time in the text is refused, where plain number grounding would read "4:00" as
 * the two numbers 4 and 0.
 */
export function ungroundedTimesAndNumbers(text: string, input: unknown): string[] {
  const times = inputTimes(input);
  const hms = new Set([...times].map((t) => t.split(' ')[0]));
  const badTimes = writtenTimes(text)
    .filter((t) => (t.ampm ? !times.has(`${t.hm} ${t.ampm}`) : !hms.has(t.hm)))
    .map((t) => t.raw);
  const rest = text.replace(TIME_RE, ' ');
  const otherClocks = rest.match(OTHER_CLOCK_RE) ?? [];
  return [...badTimes, ...otherClocks, ...ungroundedNumbers(rest.replace(OTHER_CLOCK_RE, ' '), input)];
}

/** True when every clock time and every number in every string is grounded in `input`. */
export function isGroundedWithTimes(texts: readonly string[], input: unknown): boolean {
  return texts.every((t) => ungroundedTimesAndNumbers(t, input).length === 0);
}
