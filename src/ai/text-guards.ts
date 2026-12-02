/**
 * Wording fences for AI-written staff text: the day brief (src/ai/brief.ts) and the weekly
 * summary (src/ai/summary.ts). Pure, no I/O, client-safe. Each check returns the problem in
 * plain words, or undefined; the callers discard the whole AI text and keep the template on
 * any problem (rule 11), the same way number grounding does (src/ai/grounding.ts).
 *
 * - MRI wording (rule 4): the magnet is always on. A sentence that names an MRI (MR-1, MRI,
 *   magnet) may not say it is off, turned off, shut down or powered down. CT sentences may say
 *   "shutdown": it is the name of a CT low-power state in the scanner profiles.
 * - Safety questions (rule 5): AI never clears one, so no "is safe", "cleared for", "approved for".
 * - Tone (§13): calm and plain, so no exclamation marks and no hype words.
 */

const MR = /\bMR-\d|\bMRIs?\b|\bmagnets?\b/i;
const OFF = /\b(?:turn|switch|power|shut)(?:s|ed|ing)?\s+(?:\S+\s+){0,3}?(?:off|down)\b|\b(?:is|are|was|were|be|been|stays?|goes|go|went|gets?|got)\s+(?:\w+\s+)?off\b|\bshut-?down\b|\boff\s+overnight\b/i;
const CLEARANCE = /\b(?:is|are|was|were|be|been|now|fully)\s+(?:now\s+)?(?:safe|cleared|approved)\b|\bsafe\s+(?:to|for)\b|\b(?:cleared|approved)\s+(?:to|for)\b|\bclearance\s+(?:given|granted)\b/i;
const HYPE = /!|\b(?:revolutionary|game[- ]?chang\w*|amazing|incredible|massive|huge|skyrocket\w*|dramatic(?:ally)?|unprecedented|groundbreaking|cutting[- ]edge|spectacular|astonishing|stunning|world[- ]class|best[- ]in[- ]class)\b/i;

/** Sentences of a text: split after . ? ! ; and on line breaks. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.?!;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** Rule 4: no sentence about an MRI says it is off. */
export function mriOffProblem(text: string): string | undefined {
  const bad = sentences(text).find((s) => MR.test(s) && OFF.test(s));
  return bad ? `says an MRI is off: "${bad}"` : undefined;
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
