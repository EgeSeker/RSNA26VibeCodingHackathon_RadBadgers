# Hongkun — Impact, metrics and story

Workstream D. Spec: `CLAUDE.md` §10, §12, §15. Start each session with: `Read CLAUDE.md. I own workstream D. Goal for this session: <task>.`

**You own:** `src/engine/metrics.ts` (and tests), `src/app/impact`, `src/app/about`, `src/ai/{brief,summary}.ts`, README, `docs/PITCH.md`, `docs/DECISIONS.md`, `docs/BUILD_LOG.md`, and the video.
**Build against:** the `Nap`, `DaySummary` and `AppState` types, and the seeded `history` in `data/seed.json`. You can finish most of this before the engine produces real naps.

## Step 0 — Setup (Mon, 30 min)

- [ ] Clone, create branch `hongkun/impact`, run `npm install` and `npm run dev` once the scaffold lands.
- [ ] Read `CLAUDE.md` §1, §3 (rules 3, 7), §10, §12, §15, §16.
- [ ] Create the Anthropic Console account and claim the $100 credit (link in the hackathon toolkit). Don't commit keys.
- [ ] `docs/DECISIONS.md` and `docs/BUILD_LOG.md` already exist (Ege, Phase 0). Append to them; never recreate them.

## Step 1 — Metrics `src/engine/metrics.ts` (Mon, P0-8)

Pure TypeScript. State in, numbers out. Every figure on screen must come from here.

1. Energy saved (realized): sum of `realizedKwh` over `completed` and `woken_early` naps. Keep **projected** separate.
2. Cost = kWh × `ELECTRICITY_USD_PER_KWH` (0.13).
3. CO2 = kWh × `GRID_KG_CO2_PER_KWH` (0.394). Label the factor in use. Offer 0.672 as the alternative.
4. Capture rate per scanner = realized ÷ (realized + missed), excluding exempt declines (`patient_care`, `add_on_expected`, `qa_or_service`). CT-ED shown as "always ready — exempt".
5. Slots rescued (backfilled slots) and scanner-minutes recovered. No dollar value unless `SLOT_VALUE_USD` is set from a source.
6. Resolved before arrival and median time to owner (submit → `Concern.assignedAt`).
   *(Shambavi, Dec 1: the board sets `assignedAt` on Take it / Start, records `resolution.at`, and the patient page dispatches `concern.feedback` after the visit, so today's feedback is in state too.)*
7. **Patient delays caused by PowerNap**: must be 0, and shown.
8. `savedSoFarKwh(nap, scanner, now, assumptions)` for the live counter on Juhi's tech console while a nap is running.
9. Unit tests: use the T1 and T2 numbers ($1.36 and $1.17, 4.12 and 3.56 kg) as checks. Fixtures: `src/lib/fixtures.ts`. Read assumptions with `resolveAssumptions(state.assumptions)` from `src/lib/config.ts`.

Done when: tests pass and nothing in `/impact` is hardcoded.

## Step 2 — `/impact` (Mon to Tue, P0-8)

1. Counters: realized kWh, dollars, kg CO2, slots rescued, concerns resolved before arrival.
2. Scanner leaderboard ranked by capture rate, with kWh beside it. Ranks scanners, never people.
3. Care · Cost · Carbon headings (L7), today and the week.
4. Use seeded `history` first. It works from day one, before any live nap exists.
5. Readable at 1280×720 with no scrolling. Units on every number.

## Step 3 — `/about` (Tue morning)

- [ ] How it works in plain language and the priority order (patient care, then staff workload, then energy).
- [ ] Editable assumptions (dispatch `config.set`): `PREP_LEAD_MIN`, `SAFETY_BUFFER_MIN`, `EXTRA_SETUP_CAP_MIN`, `MIN_NAP_MIN`, `MIN_SAVED_KWH`, price per kWh, CO2 factor. Use `ASSUMPTION_BOUNDS` (`src/lib/config.ts`) for each input's min, max and step; `config.set` rejects values outside them.
- [ ] Sources from §12 only, paraphrased, no statistics from memory.
- [ ] Limits: simulated data, ScanReady never controls a scanner, the magnet is always on, scanner profiles are illustrative.
- [ ] Honest framing: energy dollars are modest (roughly $900–$3,000 per MRI per year per the sources); the case is carbon, rescued slots and fewer surprises.

## Step 4 — AI text (Tue afternoon, P1-13)

*(Shambavi, Dec 1: `src/ai/provider.ts` exists. `structuredCall({ job, model: aiConfig().modelSmart, system, user, schema })` returns your zod-typed object or null (10 s timeout, one retry, no network when AI_PROVIDER=mock). `src/ai/cache.ts` has `cacheKey` / `cacheGet` / `cacheSet`. See `src/ai/triage.ts` for the pattern.)*

- [ ] `src/ai/brief.ts` (day brief, five plain lines, may veto or make a nap shallower, never add or deepen) and `src/ai/summary.ts` (Care / Cost / Carbon paragraphs plus 3 actions).
- [ ] **Number grounding:** extract every number from the text and check it exists in the input JSON after the same rounding. If any number is missing, discard and use the template.
- [ ] Template fallbacks first, so it works with `AI_PROVIDER=mock`. Cache results.
- [ ] Store results with the server-only actions `ai.brief` and `ai.summary`; they land in `state.brief` and `state.weeklySummary` (shapes in `src/lib/types.ts`). A brief's veto uses `nap.veto`; vetoed naps get status `vetoed` and count as neither realized nor missed.
- [ ] Feedback trend: `DaySummary.feedbackHelpfulPct` in seeded history.
- [ ] Trends: counts by category for the last 7 days, top 3 categories each with one editable prep suggestion and an **Adopt** button (`prep.adopt`).

## Step 5 — What-if (Tue afternoon, P1-17, optional)

- [ ] scanners × naps per day × average saving → annual kWh, dollars, CO2, clearly labeled as a projection.

## Step 6 — Story and submission (Tue to Wed)

- [ ] **Docs:** keep `docs/DECISIONS.md` and `docs/BUILD_LOG.md` up to date. Collect good prompts from teammates.
- [ ] **README** (checklist in §15): what it is in three lines, a 60-second GIF (from Juhi), run in three commands, architecture sketch, where AI is used and how it's fenced, all-synthetic data statement, assumptions and sources, limits, how we built it, team, license.
- [ ] **Video** (2:30–3:00, confirm the limit at kickoff): script following the §15 beats, with the Marcus demo as the lead. Record Tuesday evening from autoplay at 1280×720. Re-record Wednesday only if needed.
- [ ] Update `docs/PITCH.md` so it matches what actually got built.
- [ ] Submission checklist: video, repo link, optional live demo, category Workflow & Productivity. Submit by 11:30 AM CT Wednesday.

## Marcus rehearsal (demo check, from Shambavi)

Run after `shambavi/headsup` is merged, and again before recording the video.

1. `npm run demo`. On the hub pick scenario **None**, then press **Reset day**. Jump to 11:05 AM.
2. Two windows side by side, not two tabs (a page in a hidden tab stops updating): the patient at phone width on `/p/r3x8p2wd`, and staff on `/board?role=nurse`.
3. Patient: write "I panicked in my last MRI." and send. Expected: **Received**, "A nurse will look at it."
4. Board: **Take it** on Marcus's card. Patient: **Nurse reviewing**.
5. Board: open the card, click **Approve and send**, pick **Plan in place** and **+10 min**, then click **Resolve**. The card shows `+10 min setup`. Patient: **Plan ready** with Dana K.'s reply.
6. `/day` (or `/api/state` → `nap-MR-2-slot-marcus`): wake 1:35 → **1:25 PM**, ready 1:55 → **1:45 PM**, about **9.0 kWh**.
7. Then **Reset day** with **A day at Lakeside**, **Autoplay**, 300×: the same three steps play on Marcus's phone with no clicks.

## Done means

`npm run check` green · no console errors · every number computed from state · realized and projected never mixed · no real data.