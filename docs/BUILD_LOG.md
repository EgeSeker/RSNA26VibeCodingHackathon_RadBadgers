# Build log

Prompts and approaches that worked well with AI coding tools. The README's "How we built it" section and the pitch draw on this.
Format: `YYYY-MM-DD HH:mm · WS · tool · what we asked → what worked (or didn't)`

- 2026-11-30 · all · Claude Code · Wrote the full product spec, contracts and build plan into CLAUDE.md before any code, so four parallel sessions share one set of contracts
- 2026-11-30 22:45 · A · Claude Code · Scaffolded in a scratch folder first, then copied into the repo, because create-next-app refuses a folder that already has CLAUDE.md and README.md
- 2026-11-30 22:45 · A · Claude Code · Checked APIs in the installed versions before writing code (Zod 4 `z.iso.datetime`, `z.literal([...])`, `next typegen`, Intl's narrow no-break space before AM/PM) instead of writing them from memory, per rule 14
- 2026-11-30 22:45 · A · Claude Code · Contract test over data/seed.json pins the golden-test gaps (T1–T8) and the scenario's hero slots, so a seed edit that breaks the demo fails `npm test`
- 2026-11-30 22:45 · A · Claude Code workflow · Four independent reviewers (contract fidelity, seed and golden math, rules and portability, teammate readiness) checked Phase 0, each followed by a skeptic that tried to refute the findings
