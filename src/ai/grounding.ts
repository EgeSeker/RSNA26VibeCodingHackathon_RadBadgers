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
