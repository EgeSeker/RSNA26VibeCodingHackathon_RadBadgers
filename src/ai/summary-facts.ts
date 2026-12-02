/**
 * Field checks for weekly-summary text (CLAUDE.md §10, §12, rule 7). Workstream D. Pure and
 * client-safe, no I/O: used by the AI guard (src/ai/summary.ts) and by /impact's "does the stored
 * AI text still match the screen" check (summaryMatchesInput in src/ai/summary-template.ts).
 *
 * Number grounding (src/ai/grounding.ts) accepts a number that appears anywhere in the input, so
 * on its own it lets a number stand for the wrong field: "PowerNap caused 4 patient delays" passes
 * when 4 is the slots-rescued count, and "Finished naps saved 367.8 kWh" passes when 367.8 is the
 * kWh that was missed. These checks tie the numbers that matter to their own fields:
 *
 * - Patient delays caused by PowerNap (§12: it must be 0, and it is shown). A sentence about
 *   delays may write no number but `care.patientDelaysToday`. When the count is above 0 it must
 *   write it ("no delays" would be false); when it is 0 it may not say "one", "a few" or "several".
 * - Units: "$x" must be a dollar field, "x kWh" a kWh field, "x kg" a kg field, "x%" a percent
 *   field and "x min" a minutes field.
 * - Saved apart from missed (rule 7): in a clause that says saved, saving(s) or avoided and not
 *   missed, offered or not taken, "x kWh" must be a saved kWh; in a clause that says missed,
 *   offered or not taken and not saved, it must be a missed kWh.
 *
 * Each check is strict on purpose: a false alarm only means the template is shown instead.
 */
import { writtenNumbers, type WrittenNumber } from './grounding.ts';
import type { SummaryInput } from './summary-template.ts';
import { sentences } from './text-guards.ts';

const roundTo = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
const isField = (values: readonly number[], w: WrittenNumber) => values.some((v) => roundTo(v, w.decimals) === w.value);
const present = (xs: readonly (number | null)[]): number[] => xs.filter((x): x is number => x !== null);

const DELAY = /\bdela(?:y|ys|yed|ying)\b|\blate\s+starts?\b/i;
const COUNT_WORDS = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?|several|few|many|multiple|couple)\b/i;

/** A number as written in text ("1,498.7", "0.13"), captured as group 1. */
const NUM_BODY = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
/** The same, not glued to a name on its left ("CO2", "MR-2"), as in grounding.ts. */
const NUM = String.raw`(?<![A-Za-z0-9_.])(?<![A-Za-z]-)${NUM_BODY}`;
const UNITS: { name: string; re: RegExp; values: (i: SummaryInput) => number[] }[] = [
  { name: 'dollar', re: new RegExp(String.raw`\$\s?${NUM_BODY}`, 'g'), values: (i) => [i.cost.savedUsd, i.cost.usdPerKwh] },
  {
    name: 'kWh', re: new RegExp(String.raw`${NUM}\s?(?:kWh|kilowatt[- ]hours?)\b`, 'gi'),
    values: (i) => [i.cost.savedKwh, i.cost.missedKwh, ...i.scanners.flatMap((s) => [s.savedKwh, s.missedKwh])],
  },
  { name: 'kg', re: new RegExp(String.raw`${NUM}\s?(?:kg|kilograms?)\b`, 'gi'), values: (i) => [i.carbon.savedKgCo2, i.carbon.kgCo2PerKwh] },
  {
    name: 'percent', re: new RegExp(String.raw`${NUM}\s?(?:%|percent\b|per\s?cent\b)`, 'gi'),
    values: (i) => present([i.care.resolvedBeforeArrivalPct, i.care.feedbackHelpfulPct, ...i.scanners.map((s) => s.captureRatePct)]),
  },
  { name: 'minutes', re: new RegExp(String.raw`${NUM}\s?(?:min|mins|minutes?)\b`, 'gi'), values: (i) => present([i.care.medianMinToOwner]) },
];
const KWH = UNITS[1].re;

const SAVED = /\b(?:saved|saves|saving|savings|avoided)\b/i;
const MISSED = /\b(?:missed|miss|offered|not\s+taken|declined|expired)\b/i;
/** Clauses of a sentence, so "saved 9.0 kWh, and 367.8 kWh was missed" is checked part by part. */
const clauses = (s: string) => s.split(/[,;:()]|\s[–—-]\s|\b(?:and|but|while|plus|with|whereas)\b/i);

/** Numbers written with `unit` in `text`. */
function unitNumbers(text: string, re: RegExp): WrittenNumber[] {
  return [...text.matchAll(re)].flatMap((m) => writtenNumbers(m[1]));
}

/** The first field problem in any of `texts`, or undefined when every checked number is in its own field. */
export function summaryFactProblem(texts: readonly string[], input: SummaryInput): string | undefined {
  const delays = input.care.patientDelaysToday;
  for (const text of texts) {
    for (const s of sentences(text)) {
      if (DELAY.test(s)) {
        const nums = writtenNumbers(s);
        if (nums.some((w) => w.value !== delays)) return `a sentence about delays writes a number that is not the delay count (${delays}): "${s}"`;
        if (delays === 0 && COUNT_WORDS.test(s)) return `a sentence about delays suggests delays when there were none: "${s}"`;
        if (delays > 0 && !nums.some((w) => w.value === delays)) return `a sentence about delays does not give the count (${delays}): "${s}"`;
      }
      for (const u of UNITS) {
        const bad = unitNumbers(s, u.re).find((w) => !isField(u.values(input), w));
        if (bad) return `${bad.raw} is not a ${u.name} figure in the input: "${s}"`;
      }
      for (const c of clauses(s)) {
        const saved = SAVED.test(c);
        const missed = MISSED.test(c);
        if (saved === missed) continue;
        const allowed = saved
          ? [input.cost.savedKwh, ...input.scanners.map((x) => x.savedKwh)]
          : [input.cost.missedKwh, ...input.scanners.map((x) => x.missedKwh)];
        const bad = unitNumbers(c, KWH).find((w) => !isField(allowed, w));
        if (bad) return `${bad.raw} kWh is not a ${saved ? 'saved' : 'missed'} figure in the input: "${s}"`;
      }
    }
  }
  return undefined;
}
