/**
 * Wording fences for AI-written staff text: the day brief (src/ai/brief.ts) and the weekly
 * summary (src/ai/summary.ts). Pure, no I/O, client-safe. Each check returns the problem in
 * plain words, or undefined; the callers discard the whole AI text and keep the template on
 * any problem (rule 11), the same way number grounding does (src/ai/grounding.ts).
 *
 * - MRI wording (rule 4): the magnet is always on. A sentence may say something is off, turned
 *   off, shut down or powered down only when it names a CT and no MRI ("CT-1 goes to shutdown":
 *   shutdown is the name of a CT low-power state in the scanner profiles). Any other such
 *   sentence is refused, even one with no MRI name in it: in "MR-2 rests over lunch. It is off
 *   until 1 PM." the pronoun says the MRI is off, and a brief line can lean on the line before
 *   it the same way.
 * - Safety questions (rule 5): AI never clears one, so no "is safe", "cleared for", "approved for".
 * - Tone (§13): calm and plain, so no exclamation marks and no hype words.
 */

const MR = /\bMR-\d|\bMRIs?\b|\bmagnets?\b/i;
const OFF = /\b(?:turn|switch|power|shut)(?:s|ed|ing)?\s+(?:\S+\s+){0,3}?(?:off|down)\b|\b(?:is|are|was|were|be|been|stays?|goes|go|went|gets?|got)\s+(?:\w+\s+)?off\b|\bshut-?down\b|\boff\s+overnight\b/i;
const CLEARANCE = /\b(?:is|are|was|were|be|been|now|fully)\s+(?:now\s+)?(?:safe|cleared|approved)\b|\bsafe\s+(?:to|for)\b|\b(?:cleared|approved)\s+(?:to|for)\b|\bclearance\s+(?:given|granted)\b/i;
const HYPE = /!|\b(?:revolutionary|game[- ]?chang\w*|amazing|incredible|massive|huge|skyrocket\w*|dramatic(?:ally)?|unprecedented|groundbreaking|cutting[- ]edge|spectacular|astonishing|stunning|world[- ]class|best[- ]in[- ]class)\b/i;

/** A CT named in a sentence: "CT", "CTs", "CT-1", "CT-ED" (case-sensitive). */
const CT = /\bCTs?\b/;

/** Sentences of a text: split after . ? ! ; and on line breaks ("0.13" stays whole). */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.?!;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Rule 4: no sentence says an MRI is off. "Off" wording passes only in a sentence that names a
 * CT and no MRI: without a CT name, "it" or "they" may well be an MRI.
 */
export function mriOffProblem(text: string): string | undefined {
  const bad = sentences(text).find((s) => OFF.test(s) && (MR.test(s) || !CT.test(s)));
  if (!bad) return undefined;
  return MR.test(bad) ? `says an MRI is off: "${bad}"` : `says a scanner is off without naming a CT: "${bad}"`;
}

/** Rule 5: AI text never sounds like a safety question was cleared. */
export function clearanceProblem(text: string): string | undefined {
  const m = text.match(CLEARANCE);
  return m ? `sounds like a clearance: "${m[0]}"` : undefined;
}

/** §13: no hype words, no exclamation marks. */
export function hypeProblem(text: string): string | undefined {
  const m = text.match(HYPE);
  return m ? `not plain in tone: "${m[0]}"` : undefined;
}

/** The first wording problem in any of `texts`, or undefined when all pass. */
export function wordingProblem(texts: readonly string[]): string | undefined {
  for (const t of texts) {
    const p = mriOffProblem(t) ?? clearanceProblem(t) ?? hypeProblem(t);
    if (p) return p;
  }
  return undefined;
}
