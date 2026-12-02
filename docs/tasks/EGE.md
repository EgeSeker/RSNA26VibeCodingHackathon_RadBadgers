# Ege — Core, sim, scenario and PowerNap engine

Workstream A, plus the engine files of C. Spec: `CLAUDE.md`. Start each session with: `Read CLAUDE.md. I own workstream A. Goal for this session: <task>.`

**You own:** `src/lib`, `src/server`, `data`, `scripts`, `/`, `/api`, and `src/engine/{gaps,powernap,backfill}.ts` with their tests.
**Others build against:** your contracts and seed. Ship those first.

## Phase 0 — Contracts (Mon 9:00 AM, 30 min, with the team)

- [x] Scaffold with `create-next-app@latest` (TypeScript, Tailwind, App Router). Add shadcn/ui, lucide-react, Recharts, zod, Vitest, qrcode.
- [x] Write `src/lib/types.ts` from §6, `src/lib/actions.ts` (zod union), `src/lib/config.ts` (§7.1 constants, env).
- [x] Write a tiny `data/seed.json`: 6 scanners, Marcus's slot (2:10 PM on MR-2), Elena's slot, a few concerns.
- [x] Add npm scripts: `dev`, `check` (typecheck, lint, tests, grep guard for `Date.now(` / `new Date()` outside `clock.ts`), `test`, `seed`, `bake-ai`, `demo`.
- [x] Commit, tag `demo-safe-0`, and tell the team to branch.

Done when: everyone can import the types and load the seed.

## Phase 1 — Core (Mon, M0 to M1)

1. **Store** (`src/server/store.ts`): in-memory singleton on `globalThis`, `dispatch(action)`, version counter, action log, seeded from `data/seed.json`.
2. **Reducers** (`src/server/reducers/{concerns,slots,naps,sim}.ts`): one per action in §6. `concern.resolve` must store `extraSetupMin`.
3. **Clock** (`src/server/clock.ts`): `now()`, speeds 1×/60×/300×, pause, `sim.jump`, `sim.reset`, tick every 500 ms real.
4. **API:** `GET /api/state?v=N` (returns `{ unchanged: true }`; `history` and `log` only with `?include=`), `POST /api/actions` (zod, 600-char cap on free text, rate limit).
5. **Demo hub** `/`: role links, QR to a patient page, sim controls, scenario picker, `Simulated data` badge, app name from `NEXT_PUBLIC_APP_NAME`.

Done when: you can POST `concern.submit` with curl and see state change at `/api/state`.

## Phase 2 — PowerNap engine (Mon, M1) — write the tests first

1. **Golden tests T1–T8** (§7.5) in `src/engine/powernap.test.ts`. Times exact, kWh within ±0.01.
2. `gaps.ts`: busy intervals, gap from `max(now, previous end)`, overnight gap.
3. `powernap.ts`: `readyBy`, `wakeDone`, state choice with the 10% shallow preference, confidence (§7.2 step 7), lifecycle and re-validation, `realizedKwh`.
4. `validateNap` (§7.3): `alwaysReady`, fleet rule, `onCall`, arrived patient, deep-nap limit, safety buffer. Every refusal returns a reason code.
5. `backfill.ts` (§9): candidate filters, 5-minute rounding, ranking.
6. Reducer wiring: `nap.accept`, `nap.decline`, `nap.wake`, `gap.release`, `slot.backfill`, and recompute naps after every action.

Done when: T1–T8 pass and `npm run check` is green. T1 → T2 must move wake from 1:35 to 1:25 PM.

## Phase 3 — Seed and scenario (Tue morning, M2)

- [x] `scripts/gen-seed.ts`: seeded RNG, fixed demo date 2026-12-01, ~60 slots, 7 days of history, ~150 past concerns, 6 standby patients. Fixed IDs for Marcus, Elena, Priya, Lakeside scanners.
- [x] Scenario runner (`src/server/scenario.ts`): timed actions, autoplay and interactive modes, `"p1": true` rows skipped until built.
- [x] `data/scenarios/a-day-at-lakeside.json` following the table in §11.
- [x] Verify the whole day plays hands-free, and that `sim.reset` restores everything.

Done when: autoplay runs 6:30 AM to 7:05 PM with no errors. Tag `demo-safe-2`.

## Phase 4 — Extras (Tue afternoon, all optional)

Do these in this order. Each is independent; stop wherever time runs out.

1. `scripts/bake-ai.ts` and `data/ai-cache.json` (needs the API key in `.env.local`).
2. Overnight tuck-in end-of-day prompt wiring (P1-11).
3. STAT add-on action and early-wake plumbing (P1-15).
4. Second scenario `no-standby.json` for T8.
5. Public deploy: one Node container, rate limits on, then run the ArgosX scan once (P2-18).
6. FHIR-shaped read-only export under `/api/fhir/*` (P2-19).
7. Bedrock and Foundry adapters, only if there is a sponsor prize.

## Phase 5 — Wednesday

- [x] Production build from `npm run demo` with `AI_PROVIDER=mock` and no API key: scripted day plays end to end, no console errors (Dec 2, 00:20). Not yet repeated with Wi-Fi physically off.
- [ ] Merge final fixes, tag `demo-safe-3` (done overnight), confirm the repo is public (human step) and the README is accurate.
- [ ] Submit by 11:30 AM CT.

## Hand-off from Shambavi (Dec 1)

- [x] Review and merge `shambavi/headsup` (HeadsUp pages, `src/ai/fallback.ts`, `src/engine/readiness.ts`). The only core file it touches is the documented one-line triage switch in `src/server/triage.ts`. *(Ege, Dec 1: merged into main.)*
- [x] `npm run bake-ai` (your `scripts/bake-ai.ts`): live AI triage now caches by `cacheKey('triage', input)` from `src/ai/cache.ts`, and `cacheEntries()` returns everything cached. Writing those entries for Elena's and Marcus's scripted inputs to `data/ai-cache.json` makes the demo show `AI` results offline with AI_PROVIDER=mock. Easiest route: run the scenario on a server with AI_PROVIDER=anthropic, then dump `cacheEntries()`.
- [x] `src/server/reducers/concerns.ts` still imports `chipLabels` from `../fallback-stub`. Switch it to `@/ai/fallback` (same labels). Then `fallback-stub.ts` and its test can be deleted. *(Ege, Dec 1: done in the merge.)*

## Rules to keep in mind

Never use `Date.now()` in `src/`. `src/engine/**` stays pure. Contract changes are additive only and announced. Append decisions to `docs/DECISIONS.md`. Stuck for 20 minutes: stub it and move on.