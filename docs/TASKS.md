# ScanReady — Task Split

Numbers like P0-4 refer to the build-plan items in `CLAUDE.md` §14. Start each session with: `Read CLAUDE.md. I own workstream X. Goal for this session: <task>.`

## Owners

| Person | Workstream | Notes |
|---|---|---|
| Ege | A · Core, sim and scenario, plus the PowerNap engine (C, engine files only) | Two Claude accounts, so he takes the largest share and the optional extras |
| Shambavi | B · HeadsUp | Patient form, board, triage |
| Hongkun | D · Impact and story | Metrics, `/impact`, `/about`, README, video |
| Juhi | C · PowerNap screens (`/tech`, `/day`) plus the visual polish pass | Builds against the `Nap` contract and golden-test fixtures, not Ege's finished engine |

Below, "Person C" is split: Ege does the engine tasks, Juhi the screens and polish.

Everyone can start immediately after the 30-minute contracts session: use `data/seed.json` fixtures and `AI_PROVIDER=mock`.

## Person A — Core, sim and scenario (largest share)

Owns `src/lib`, `src/server`, `data`, `scripts`, `/`, `/api`.

**P0**
- [x] Scaffold Next.js, `npm run check` (with the `Date.now(` guard), `npm test`, `npm run demo` (P0-1)
- [x] `store.dispatch`, reducers (`concerns`, `slots`, `naps`, `sim`), action log, `globalThis` singleton
- [x] Sim clock (1×, 60×, 300×, pause, `sim.jump`, `sim.reset`)
- [x] `gen-seed.ts`: 6 scanners, ~60 slots, ~150 past concerns, 7 days of history, 6 standby patients. Fixed IDs for Marcus, Elena, Priya
- [x] `/api/state` (versioned polling) and `/api/actions` (zod, rate limit)
- [x] Demo hub `/` with role links, QR, sim controls, scenario picker
- [x] Scenario runner and `a-day-at-lakeside.json`, autoplay and interactive modes (P0-9)
- [x] Reducer for `gap.release` and `slot.backfill` (the L4 plumbing used by B and C)

**Extra (P1/P2, all optional and independent)**
- [x] `bake-ai` script and `data/ai-cache.json` (P1-10)
- [x] Second scenario `no-standby.json` (T8)
- [x] Overnight tuck-in end-of-day prompt wiring (P1-11)
- [x] STAT add-on action and early-wake plumbing (P1-15)
- [x] Public deployment container and QR for judges (P2-18)
- [x] FHIR-shaped read-only export (P2-19)

## Person B — HeadsUp

Owns `src/app/p`, `src/app/board`, `src/ai/triage.ts`, `src/ai/fallback.ts`, `src/engine/readiness.ts`.

- [x] `/p/[token]` intake: chips, free text (600-char cap), EN/ES, safety banners (P0-2)
- [x] Status tracker: Received → Nurse reviewing → Plan ready, with owner role and staff reply
- [x] Fallback triage: EN/ES keywords + routing table (§8.2), resolve-by rules (§8.3) (P0-3)
- [x] `/board`: columns, filters, countdowns, assign → resolve with `extraSetupMin`, fill-or-nap cards
- [x] `readiness.ts` with unit tests (ready, attention, blocked, overdue, no_response)
- [x] Live LLM triage with timeout, zod, fallback, `AI` / `offline rules` tag (P1-10)
- [x] Post-visit feedback tap; "Good to know before your scan" block for adopted tips
- [x] Blocked-slot hatching data for L5 (P1-12)

## Person C — PowerNap

Owns `src/engine/{gaps,powernap,backfill}.ts`, `src/app/tech`, `src/app/day`.

- [x] Golden tests T1–T8 first (P0-4)
- [x] `gaps.ts`, `powernap.ts` (state choice, confidence), `validateNap` hard constraints
- [x] `backfill.ts` ranking and fit rules
- [x] `/tech/[scannerId]`: nap card with accept, decline-with-reason, wake countdown, `Wake now`, realized kWh (P0-5)
- [x] `/day` timeline: lanes, readiness colors, naps, wake markers, now-line (P0-6)
- [x] L2: `extraSetupMin` moves wake earlier (T1 → T2), card says why (P0-7)
- [x] L3 confidence, "Why?" and "Why not?" from reason codes
- [x] Tech heads-up prep checklist (P1-12)
- [x] Power trace per scanner (P1-16)

## Person D — Impact and story

Owns `src/engine/metrics.ts`, `src/app/impact`, `src/app/about`, `src/ai/{brief,summary}.ts`, README, video, pitch.

- [x] `metrics.ts` with tests: realized vs projected kWh, cost, CO2, capture rate, slots rescued, 0 patient delays (P0-8)
- [x] `/impact`: counters, leaderboard (CT-ED exempt), Care · Cost · Carbon
- [x] `/about`: how it works, editable assumptions, sources, limits, "simulated" statement
- [x] Trends and prep suggestions with Adopt (P1-13)
- [x] Day brief and weekly summary with number grounding and template fallback
- [x] What-if projection (P1-17)
- [x] `docs/DECISIONS.md`, `docs/BUILD_LOG.md`, README checklist (§15), maintain `docs/PITCH.md`
- [x] Video: script and a narrated 2:52 draft (`docs/media/demo-video-draft.webm`, synthetic voice). [ ] Final cut with a human voice, if wanted, and the upload are Wednesday human steps

## Shared seams (no waiting required)

| Seam | Producer | Consumer | Until it exists |
|---|---|---|---|
| State shape | contracts session | everyone | use `seed.json` fixtures |
| `extraSetupMin` on resolved concern | B (board) | C (engine) | C hardcodes a fixture concern |
| Nap and metrics data | C | D | D uses seeded `history` |
| AI results | B, D | UI | `AI_PROVIDER=mock` |

## Tools and how to use them

| Tool | Use for | Owner |
|---|---|---|
| GitHub Copilot Max (code `rsna2026-new`, redeem at github.com/redeem, personal accounts only) | Everyday coding in VS Code; copy `CLAUDE.md` to `AGENTS.md` | everyone |
| Anthropic API credits ($100) | Live triage, day brief, weekly summary, and the one-off `bake-ai` run. Key stays in `.env.local` | Ege (key), B and D (prompts) |
| Kiro | Second opinion, or scaffolding a screen in parallel | Juhi |
| ArgosX scan (3 Pro scans per team, code expires Dec 4) | Scan the deployed demo once, after the P2 deploy. Synthetic data only | Ege |
| SIIM FHIR/DICOMweb (key stops Dec 2, 6 PM CT) | Optional P2 FHIR-shaped export. Not needed for the core demo | Ege, only if time |
| AWS credits, WintEHR, MIRA datasets, Adaption | Not needed. `CLAUDE.md` §17 rules out real integrations | skip |

## Polish pass (Juhi, Tue 1:00–5:00 PM, after the feature freeze approaches)

- [x] One consistent look across all views: spacing, type scale, shadcn defaults unchanged
- [x] 1280×720 check on every staff view, 390 px on the patient page
- [x] Status icons plus labels, not color alone; empty and loading states
- [x] `?present=1` presenter mode
- [x] Screenshots and the 60-second GIF for the README (hand to Hongkun)