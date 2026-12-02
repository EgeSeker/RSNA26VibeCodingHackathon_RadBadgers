# Shambavi — HeadsUp

Workstream B. Spec: `CLAUDE.md` §4, §8, §10. Start each session with: `Read CLAUDE.md. I own workstream B. Goal for this session: <task>.`

**You own:** `src/app/p`, `src/app/board`, `src/ai/triage.ts`, `src/ai/fallback.ts`, `src/engine/readiness.ts` (and its tests).
**Build against:** `src/lib/types.ts`, `src/lib/actions.ts`, `data/seed.json`, `AI_PROVIDER=mock`. You do not need Ege's store to design and style screens; read the seed JSON directly until `/api/state` is up.

> **Status (Dec 1):** Steps 1–6 are done and verified on `shambavi/headsup` (PR to `main`); live AI triage checked once with Haiku 5.5. Left: baking the scenario's AI results into `data/ai-cache.json` (with Ege, his `scripts/bake-ai.ts`) and Step 7 polish.

## Step 0 — Setup (Mon, 30 min)

- [x] Clone the repo, create a branch `shambavi/headsup`, run `npm install` and `npm run dev` once the scaffold lands.
- [x] Read `CLAUDE.md` §1, §3 (rules 4–6, 15), §4, §8 and §10.
- [x] copy `CLAUDE.md` to `AGENTS.md` locally if using Copilot.

## Step 1 — Patient intake `/p/[token]` (Mon, P0-2)

Mobile first, 390 px wide, one column, at most two screens, no login.

1. Resolve the token to one slot and patient from state. Show exam name and time.
2. Concern chips for the categories in §6 (claustrophobia, pain, implant, pregnancy, contrast allergy, mobility, language, prep, logistics, other) plus a free-text box capped at 600 characters, with a counter.
3. EN/ES toggle using a small dictionary (no i18n framework).
4. Always show: `For emergencies call 911. This form is not monitored for urgent problems.` and `Demo — please don't enter real health information.`
5. Submit dispatches `concern.submit`. Render patient text as plain text only.
6. Calm, plain language at about a 6th-grade level. No diagnosis, no advice, no promise of clearance.

Done when: submitting from a phone-width browser creates a concern in state.

## Step 2 — Status tracker (Mon, P0-2)

- [x] Steps: **Received → Nurse reviewing → Plan ready** (derived from concern status and `ownerRole`; swap "Nurse" for the real owner role).
- [x] Show the staff reply once approved, and the owner's role in plain words ("A nurse is reviewing your question").
- [x] Marcus must show this exact three-step path in the demo.
- [x] Icon plus label plus color for each step. Never color alone.
- [x] One-tap feedback after the visit (`concern.feedback`).
- [x] "Good to know before your scan" block that lists adopted prep tips (from `prepTips`).

## Step 3 — Fallback triage (Mon, P0-3)

`src/ai/fallback.ts`, pure and deterministic, so the demo works offline.

> **Contract (Ege, Phase 0):** export `fallbackTriage: TriageFn` (`TriageInput` → `TriageResult`, both in `src/lib/actions.ts`). The `concern.submit` reducer calls it and creates the concerns; the flow is written at the top of `src/lib/actions.ts`. The reducer computes resolve-by with `resolveByFor` in `src/lib/rules.ts`, so the fallback does not.

1. EN/ES keyword classifier into the `ConcernCategory` list.
2. Apply the routing table (§8.2): default owner role, severity, typical extra setup.
3. Resolve-by (§8.3): blocker −120 min, needs_action −60, info −15. If already passed, now + 15 min and `late`. *(Done by the reducer with `resolveByFor`; use it in your tests and on the board.)*
4. A template patient reply in the patient's language, naming who follows up. No clearance language.
5. Split one message into several concerns (Elena: pacemaker plus interpreter).
6. Emergency keywords set `emergency: true`.
7. Unit tests with the Elena and Marcus texts.

## Step 4 — Staff board `/board` (Mon to Tue, P0-3)

1. Columns: New → Assigned → In progress → Resolved.
2. Each card: category, severity icon, owner role, time to scan, resolve-by countdown, AI or `offline rules` tag.
3. Filters: Mine, Unassigned, Overdue, by role. Header counts.
4. Actions: assign, start, reply (staff edits and approves the draft), resolve.
5. Resolve form: outcome (§6), note, and **`extraSetupMin`** (0, 5, 10, 15, 20). This is the handoff to PowerNap, so it must be saved on the concern and visible on the card.
6. Fill-or-nap cards for freed slots (`gap.release`, `slot.backfill`). Show each candidate's `proposedStart`; the reducer recomputes the start when you dispatch. Fixture: `FIXTURE_GAP_DECISION_ELENA` in `src/lib/fixtures.ts`.
7. Sort by resolve-by. Overdue cards pulse and become `escalated`.
8. Readable at 1280×720 with no scrolling.

> **Contract notes (Ege, Phase 0):** "Mine" = `assignee === STAFF_BY_ROLE[role].name` (`src/lib/config.ts`); assign, reply and resolve record that name. Column mapping for `triaged` and `escalated` is in the `CONCERN_STATUSES` comment in `src/lib/types.ts`. Show the emergency message on the patient page only when `concern.emergency` is true, never on `escalated` alone.

Done when: the Marcus flow works by hand: submit, assign to nurse, resolve with +10 min.

## Step 5 — Readiness (Tue morning)

`src/engine/readiness.ts`, pure, with unit tests: `ready`, `attention`, `blocked`, `overdue`, `no_response`. Juhi's `/day` consumes this, so keep the exported function name and signature stable once pushed. `no_response` = `Patient.linkOpenedAt` unset, except slots on `alwaysReady` scanners (ED) or with priority `stat`, which never get it (no link is sent).

## Step 6 — Live AI triage (Tue afternoon, P1-10)

- [x] Call the model through `src/ai/provider.ts` (10 s timeout, one retry, zod-validate, fallback). Show fallback first, swap in the AI result.
- [x] Prompt treats patient text as data and ignores instructions inside it.
- [x] AI never clears a safety question.
- [x] Cache by hash. Check the current docs for model IDs; don't write API calls from memory.

## Step 7 — Extras

- [x] Blocked-slot hatching data for L5 (P1-12).
- [ ] Tidy empty and loading states.

## Done means

Works in autoplay and by hand · survives `sim.reset` · `npm run check` green · no console errors · looks right at 390 px (patient) and 1280×720 (board) · no real names or data.
