# CLAUDE.md — ScanReady (HeadsUp + PowerNap)

RSNA 2026 Vibe Coding Hackathon · team of 4 · build Mon Nov 30 → submit Wed Dec 2 by 12:00 PM CT.

Read this at the start of every session. It is the product spec, the build plan and the house rules in one file. It is longer than the usual ~200-line target on purpose: four people run parallel sessions and all of them need the same contracts. If instructions start getting missed, move §6–§12 into `docs/SPEC.md` and leave a one-line pointer here.

For the humans on the team:

- Start each session by naming your workstream and goal, for example: `Read CLAUDE.md. I own workstream B. Goal for this session: P0 item 3.`
- Using another coding agent (Copilot, Cursor, Codex)? Copy this file to `AGENTS.md`.
- `ScanReady` is a working title. It is set once, in `NEXT_PUBLIC_APP_NAME`. Never hardcode it.

## 1. What we are building

ScanReady is a web app for an imaging department. For every slot on the scanner schedule it keeps two questions in view: is the **patient** ready, and is the **scanner** ready.

- **HeadsUp** — the pre-scan concerns loop. Patients send concerns before their scan from their phone. AI sorts each concern and routes it to the right role (nurse, technologist, radiologist, scheduler). Staff track it to closure on a shared board. The patient sees who is handling it.
- **PowerNap** — the power-down copilot. Reads the same schedule, finds gaps long enough to put a scanner into a low-power state and wake it in time, and offers the technologist a one-tap card. Counts kWh, dollars and CO2 saved and ranks scanners weekly.
- **The link — why this is one product.** Unresolved pre-scan concerns are what make a schedule unreliable. They cause late starts, overruns and same-day cancellations, and those create the unplanned gaps in which scanners sit idle at full power. HeadsUp prevents gaps and makes the remaining ones predictable. PowerNap harvests what is left.

House rule, which every feature must respect: **fill the slot if you can, nap the scanner if you can't, and never make a patient wait for a nap.**

Naming: the concerns module is called HeadsUp, not "PreScan", because in MRI "prescan" already means the scanner's calibration step. The patient gives the team a heads-up before the scan, and the technologist gets a heads-up before the patient.

Pitch line: *Every scanner minute should be ready for a prepared patient, or resting.*

Glossary (use these words in code, UI and docs):

| Term | Meaning |
|---|---|
| slot | one booked interval on one scanner (exam, QA or service) |
| gap | time on a scanner between two busy slots, or from the last slot to tomorrow's first |
| nap | a period a scanner spends in a low-power state; `tuck-in` = the overnight nap |
| ready-by | when the scanner must be fully ready for the next patient |
| wake start | when wake-up must begin to make ready-by |
| readiness | derived state of a slot from its open concerns |
| resolve-by | deadline for a concern, derived from the slot time |
| blocker | a concern that must be resolved before the exam can happen |
| standby list | patients who agreed to come at short notice |
| add-on | an unscheduled exam request; `STAT` = urgent add-on |

## 2. Hackathon facts (checked Nov 30, 2026)

| | |
|---|---|
| Event | RSNA 2026 Vibe Coding Hackathon (inaugural), Chicago. Hackathon Event Space, Lakeside Learning Center, Hall D |
| Schedule (CT) | Mon Nov 30: kickoff 9–10 AM, mentor office hours 10 AM–5 PM. Tue Dec 1: office hours 9 AM–5 PM. Wed Dec 2: final development and **submission window 10 AM–12 PM**, judging and presentation setup 12–2 PM, final presentations and winners from 2 PM in Lakeside Learning Center Theater 1 (RSNA page says until 4 PM, the GitHub README says until 3 PM) |
| Submission | A **video**, a **GitHub repo**, and an optional live demo |
| Judging | **Innovation, impact, usability, execution.** No weights published |
| Project types on the sign-up form | Clinical Care & Patient Outcomes · Workflow & Productivity · Research & Education · Data, AI & Interoperability · Open Innovation. We enter as **Workflow & Productivity**, with Clinical Care & Patient Outcomes as the second fit |
| Prizes | Awards are announced Wed afternoon. **No prize amounts, award names or per-category awards are published.** Ask at kickoff (§18) |
| Sponsors | Microsoft, AWS |
| Provided | RSNA sample datasets and resources (not yet listed), mentors. Bring your own laptop and AI coding tool |

Sources: `https://www.rsna.org/artificial-intelligence/at-the-meeting/vibe-coding-hackathon` and `https://github.com/RSNA/vibe-coding-hackathon` (its README sections for judging, datasets and submission details were still empty on Nov 30; re-check it).

## 3. Rules that always apply

Data and safety:

1. **Synthetic data only.** No PHI, no real patient or staff names, no real hospital names. Display names are `First L.` Every page shows a `Simulated data` badge. If RSNA hands out sample data, check its license and de-identification before committing any of it.
2. **ScanReady never controls a scanner.** "Power-save now" records a decision. In real use the technologist then uses the vendor console. In the demo, power states are simulated. Say so on `/about` and in the README.
3. **Priority order is fixed: patient care and timeliness, then staff workload, then energy.** No rule, score, leaderboard or AI output may trade a patient delay for energy.
4. **MRI wording.** The magnet is always on. Say "power-save", "eco" or "standby". Never write "turn off the MRI" or "MRI is off". Every MRI nap card carries the line `Magnet is always ON — MR safety zones unchanged`.
5. **AI never clears a safety question** (implants, metal, pregnancy, contrast reactions, kidney function, sedation). It sorts, routes and drafts. A staff member records every resolution and approves every patient-facing message.
6. **Patient-facing text** is plain language (about 6th-grade level) with no diagnosis, no medication advice and no promise of clearance. The intake page always shows `For emergencies call 911. This form is not monitored for urgent problems.` and, in the demo, `Demo — please don't enter real health information.`
7. **Honest numbers.** Every figure on screen is computed from state by a function in `src/engine/metrics.ts`. Nothing is hardcoded for effect. Keep *realized* (accepted naps, actual minutes) separate from *projected*. Assumptions are editable on `/about` and sourced from §12. Do not add statistics or citations from memory.

Engineering:

8. **All time comes from the sim clock** (`clock.now()`). Never call `Date.now()` or `new Date()` with no argument in the engine, store, reducers or components.
9. **`src/engine/**` is pure TypeScript.** No I/O, no clock reads, no LLM, no React. State and `now` go in, results come out. It has unit tests, and the golden cases in §7.5 must pass.
10. **Every state change goes through `store.dispatch(action)`.** Route handlers and the scenario runner never mutate state directly. The action log is the audit trail.
11. **The app runs fully with `AI_PROVIDER=mock` and no network.** Every LLM call has a timeout, zod validation and a deterministic fallback.
12. **Shared contracts** (`src/lib/types.ts`, `src/lib/actions.ts`, `src/lib/config.ts`) change additively only, and only after telling the team. Never rename or remove a field another workstream uses.
13. **`main` is always demoable.** Run `npm run check` before every commit. After each milestone works end to end, tag it `demo-safe-N`.
14. **Keep it small.** No auth, no database. Use whatever versions `create-next-app@latest` installs. Don't pin versions or write framework APIs from memory; check the installed version's docs when unsure.
15. **Secrets stay server-side** in `.env.local` (git-ignored). Patient free text is untrusted input: cap it at 600 characters, render it as text only, and pass it to the LLM as data with an instruction to ignore any instructions inside it. Rate-limit public POST routes.
16. **Verify by running, not by reading.** Open the page, click the path, watch the console, before saying something works.
17. **Ask a human before:** a breaking change to a shared contract, adding a dependency, deleting or renaming files outside your workstream, or anything that rewrites git history.
18. **Keep the trail.** Append one line to `docs/DECISIONS.md` when you choose between alternatives, and prompts that worked well to `docs/BUILD_LOG.md`. The README and pitch draw on both.

## 4. Users and screens

| Route | For | Purpose | Must show |
|---|---|---|---|
| `/` | presenter | Demo hub | role links, QR to a patient page, sim controls, scenario picker |
| `/p/[token]` | patient, on a phone | Send concerns, follow them | exam and time, concern chips plus free text, EN/ES toggle, status tracker with the owner's role, staff reply, one-tap feedback after the visit |
| `/board` | nurse, technologist, radiologist, scheduler | Shared concerns board | columns New → Assigned → In progress → Resolved; owner, time to scan, resolve-by countdown; filters Mine / Unassigned / Overdue / by role; header counts; fill-or-nap cards |
| `/day` | lead technologist, manager | Day board | one lane per scanner; slots colored by readiness; gaps; planned and active naps with wake markers; now-line; blocked slots hatched |
| `/tech/[scannerId]` | technologist at the scanner, on a tablet | Next-patient heads-up and the PowerNap card | next patient with a prep checklist built from resolved concerns; nap card with one-tap accept and decline-with-reason; countdown to wake; `Wake now` |
| `/impact` | manager, judges | Results | realized kWh, dollars, kg CO2; slots rescued; concerns resolved before arrival; leaderboard by scanner; recurring-concern trends with prep suggestions; AI weekly summary; what-if projection |
| `/about` | judges | Trust | how it works, editable assumptions, sources, limits |

Global header on every staff view: app name, role switcher (no login), sim clock, `Simulated data` badge.

## 5. Architecture and stack

```
Browser (role views) ──poll 1 s──▶ GET /api/state?v=N
        │
        └─ POST /api/actions ─▶ zod ─▶ store.dispatch(action) ─▶ reducers ─▶ state vN+1 + action log
                                             ▲                        │
  scenario runner (timed actions) ───────────┤                        ▼
  sim clock tick (every 500 ms real) ────────┘      engine (pure): gaps · naps · readiness · backfill · metrics
  AI layer (server only): triage · day brief · weekly summary ─▶ results come back as actions
```

- **Stack:** Next.js (App Router), TypeScript strict, Tailwind, shadcn/ui, lucide-react, Recharts, zod, Vitest. `@anthropic-ai/sdk` on the server. `qrcode` for the patient QR. Current Node LTS.
- **Installed (Nov 30):** Next.js 16.4 (Turbopack; Cache Components and Partial Prefetching on), React 19.3, Tailwind 4, shadcn/ui `base-nova` (Base UI primitives, not Radix), zod 4, Vitest 5, Node 24. This Next.js differs from what AI tools remember: read `node_modules/next/dist/docs/` before writing framework code. Cache Components is turned off on purpose (see `docs/DECISIONS.md`).
- **One process, no database.** State is an in-memory singleton kept on `globalThis`, so dev hot-reload and separate route bundles share one instance. It is seeded from `data/seed.json`. Reset means reloading the seed.
- **Polling, not sockets.** `GET /api/state?v=<version>` returns `{ unchanged: true }` when nothing changed. `history` and `log` are sent only with `?include=`. Build SSE or WebSockets only after all of P0 works; nobody can see the difference in a demo.
- **Run the demo from a production build on one Node server.** Do not put the API on serverless or edge: in-memory state would not be shared.

Repo layout:

```
src/lib/        types.ts · actions.ts (zod) · config.ts (constants, env) · format.ts (time, units)
src/engine/     gaps.ts · powernap.ts · readiness.ts · backfill.ts · metrics.ts · *.test.ts     (pure)
src/server/     store.ts · reducers/{concerns,slots,naps,sim}.ts · clock.ts · scenario.ts · seed.ts
src/ai/         provider.ts · triage.ts · brief.ts · summary.ts · fallback.ts · cache.ts · prompts/
src/app/        page.tsx · p/[token] · board · day · tech/[scannerId] · impact · about · api/{state,actions}
src/components/ ui/ (shadcn, don't restyle) · shared/ (Header, SimControls, ReadinessBadge, NapCard …)
data/           seed.json · scanner-profiles.json · standby-list.json · scenarios/*.json · ai-cache.json
docs/           DECISIONS.md · BUILD_LOG.md · PITCH.md
scripts/        gen-seed.ts · bake-ai.ts
```

Commands (create them in M0 and keep the names stable):

| Command | Does |
|---|---|
| `npm run dev` | dev server on port 3000 |
| `npm run check` | typecheck, lint, unit tests, and a grep guard that fails on `Date.now(` or `new Date()` in `src/` outside `clock.ts` |
| `npm test` | Vitest for engine and reducers |
| `npm run seed` | regenerate `data/seed.json` deterministically (seeded RNG, fixed demo date) |
| `npm run bake-ai` | run the scripted scenario's AI inputs live once and write `data/ai-cache.json` |
| `npm run demo` | production build and start |

Environment (`.env.example` is committed, `.env.local` is not):

```
NEXT_PUBLIC_APP_NAME=ScanReady
AI_PROVIDER=mock                  # mock | anthropic | bedrock | foundry
ANTHROPIC_API_KEY=
AI_MODEL_FAST=claude-haiku-5-5    # triage and routing
AI_MODEL_SMART=claude-sonnet-5-5  # day brief, weekly summary, prep suggestions
ELECTRICITY_USD_PER_KWH=0.13
GRID_KG_CO2_PER_KWH=0.394
SLOT_VALUE_USD=                   # leave empty unless the team has a sourced number
DEMO_DATE=2026-12-01
DEMO_TZ=America/Chicago
```

## 6. Data contracts

`src/lib/types.ts` starts as below. All times are sim time, ISO 8601 with offset.

```ts
type Modality = 'MR' | 'CT';
type Role = 'nurse' | 'technologist' | 'radiologist' | 'scheduler';
type ISO = string;

interface LowPowerState { id: string; label: string; kw: number; enterMin: number; wakeMin: number; wakeKwh?: number }

interface Scanner {
  id: string; name: string; modality: Modality; fieldT?: 1.5 | 3;
  tags: string[];                                   // 'wide-bore' | 'inpatient' | 'cardiac'
  alwaysReady: boolean; onCall: boolean;
  hours: { open: string; close: string };           // 'HH:mm'
  readyKw: number; scanKw: number; lowPower: LowPowerState[]; maxDeepNapsPerDay: number;
  power: { state: 'scanning' | 'ready' | 'entering' | 'napping' | 'waking'; lowPowerId?: string; since: ISO };
}

interface Patient { id: string; displayName: string; language: string; token: string }

interface StandbyEntry {                             // a patient who agreed to come at short notice
  patientId: string; modality: Modality; examName: string; durationMin: number;
  needs?: string[]; noticeMin: number; priority: 'routine' | 'urgent'; waitingSince: ISO;
}

interface Slot {
  id: string; scannerId: string; kind: 'exam' | 'qa' | 'service'; patientId?: string;
  exam?: { name: string; contrast: boolean; needs?: string[] };   // needs: '1.5T' | '3T' | 'wide-bore'
  start: ISO; end: ISO; priority: 'routine' | 'urgent' | 'stat';
  status: 'scheduled' | 'arrived' | 'in_progress' | 'completed' | 'cancelled' | 'moved' | 'no_show';
  backfilledFrom?: string;
}

type ConcernCategory =
  | 'implant_device' | 'metal_foreign_body' | 'pregnancy_breastfeeding' | 'contrast_allergy'
  | 'kidney_function' | 'sedation_medication' | 'claustrophobia_anxiety' | 'pain_positioning'
  | 'mobility_transfer' | 'language_interpreter' | 'prep_instructions' | 'logistics' | 'other';

interface Concern {
  id: string; slotId: string; patientId: string; createdAt: ISO; source: 'patient' | 'staff';
  rawText: string; language: string; englishText: string;
  category: ConcernCategory; severity: 'info' | 'needs_action' | 'blocker';
  ownerRole: Role; assignee?: string; resolveBy: ISO; late?: boolean;
  status: 'new' | 'triaged' | 'assigned' | 'in_progress' | 'resolved' | 'escalated';
  ai: { summary: string; suggestedActions: string[]; redFlags: string[]; replyDraft: string;
        source: 'llm' | 'cache' | 'fallback' };
  reply?: { text: string; approvedBy: string; at: ISO };
  resolution?: {
    outcome: 'cleared' | 'plan_in_place' | 'info_given' | 'moved_scanner' | 'rescheduled' | 'exam_changed' | 'cancelled';
    note: string; extraSetupMin: number; by: string; at: ISO };
  feedback?: { helpful: boolean; comment?: string };
}

interface Nap {
  id: string; scannerId: string; lowPowerId: string; kind: 'gap' | 'overnight';
  gapStart: ISO; nextSlotId?: string; napStart: ISO; wakeStart: ISO; readyAt: ISO;
  projectedKwh: number; realizedKwh?: number; confidence: 'high' | 'medium' | 'low';
  reasons: string[];                                 // reason codes → UI sentence templates
  status: 'offered' | 'accepted' | 'napping' | 'waking' | 'completed' | 'declined' | 'expired' | 'woken_early';
  declineReason?: 'add_on_expected' | 'patient_care' | 'qa_or_service' | 'not_convenient' | 'other';
}

interface GapDecision {                              // "fill it or nap it"
  id: string; freedSlotId: string; scannerId: string; start: ISO; end: ISO;   // bounds of the resulting gap
  candidates: { patientId: string; examName: string; durationMin: number; earliestArrival: ISO }[];
  status: 'open' | 'filled' | 'released_to_nap'; decidedBy?: string;
}

interface AppState {
  version: number; clock: { now: ISO; speed: number; playing: boolean };
  scanners: Scanner[]; patients: Patient[]; slots: Slot[]; concerns: Concern[];
  naps: Nap[]; gapDecisions: GapDecision[]; standby: StandbyEntry[]; prepTips: string[];
  assumptions: Record<string, number>;               // overrides of config.ts defaults, edited on /about
  history: DaySummary[]; log: LoggedAction[];
}

interface DaySummary {                               // one per past day, seeded; today's is derived
  date: string; slotsRescued: number; resolvedBeforeArrivalPct: number; medianMinToOwner: number;
  perScanner: { scannerId: string; realizedKwh: number; missedKwh: number }[];
  concernsByCategory: Partial<Record<ConcernCategory, number>>;
}
interface LoggedAction { at: ISO; actor: string; action: unknown }
```

Actions (`src/lib/actions.ts`, one zod discriminated union on `type`): `concern.submit` · `concern.triaged` · `concern.assign` · `concern.start` · `concern.reply` · `concern.resolve` · `concern.escalate` · `concern.feedback` · `slot.cancel` · `slot.move` · `slot.extend` · `slot.backfill` · `slot.addon` · `gap.release` · `nap.accept` · `nap.decline` · `nap.wake` · `nap.veto` · `prep.adopt` · `config.set` · `sim.play` · `sim.pause` · `sim.speed` · `sim.jump` · `sim.reset` · `sim.tick` (internal, not logged).

## 7. PowerNap engine

### 7.1 Constants (`config.ts`, all editable on `/about`)

| Constant | Default | Meaning |
|---|---|---|
| `PREP_LEAD_MIN` | 10 | scanner must be ready this long before the next slot starts |
| `SAFETY_BUFFER_MIN` | 5 | margin on top of wake time |
| `EXTRA_SETUP_CAP_MIN` | 20 | cap on extra setup carried over from resolved concerns |
| `MIN_NAP_MIN` | 10 | shortest stay in a low-power state worth offering |
| `MIN_SAVED_KWH` | 0.25 | below this, stay quiet (alert fatigue) |
| `SHALLOW_PREFERENCE` | 0.10 | prefer a faster-waking state whose saving is within 10% of the best |
| `OFFER_EXPIRES_MIN` | 5 | an unanswered card expires and is recomputed |
| `FILL_DECISION_TIMEOUT_MIN` | 10 | an open fill-or-nap decision auto-releases to nap |

### 7.2 Algorithm (per scanner, on every tick and after every action)

1. Busy intervals are slots with status `scheduled`, `arrived` or `in_progress`, plus QA and service. A slot with an open blocker is still busy. **Never plan a nap on a "maybe".**
2. A gap runs from `max(now, end of the current or previous busy interval)` to the start of the next one. The last gap of the day runs to tomorrow's first slot and has `kind: 'overnight'`.
3. `readyBy = next.start − PREP_LEAD_MIN − min(extraSetupMin(next), EXTRA_SETUP_CAP_MIN)` and `wakeDone = readyBy − SAFETY_BUFFER_MIN`.
4. For each low-power state: `wakeStart = wakeDone − wakeMin`, `napStart = gapStart + enterMin`, `napMin = wakeStart − napStart`, `savedKwh = (readyKw − state.kw) × napMin / 60 − (wakeKwh ?? 0)`. It is feasible if `napMin ≥ MIN_NAP_MIN` and `savedKwh ≥ MIN_SAVED_KWH`. Transition minutes count at ready power, which is the conservative choice.
5. Pick the feasible state with the largest saving. If a faster-waking state is within `SHALLOW_PREFERENCE` of it, pick that one instead.
6. Apply the hard constraints in §7.3. If any fails there is no offer; keep the reason code for the "Why not?" tooltip.
7. Confidence starts high and drops one level for each of: the previous slot has an open concern in an overrun-prone category (`claustrophobia_anxiety`, `pain_positioning`, `mobility_transfer`); the scanner is tagged `inpatient` and it is between 8 AM and 6 PM; the gap was created less than 15 minutes ago. At low confidence only states with `wakeMin ≤ 5` may be offered.
8. Lifecycle: `offered → accepted → napping → waking → completed`. Wake starts automatically at `wakeStart`. Accepted naps are re-validated on every state change. If `readyBy` moves earlier, wake moves earlier and the card says why. If the nap is no longer feasible, start waking now and mark it `woken_early`.
9. `realizedKwh` is computed when the nap ends, from the minutes actually spent in the state. Declined and expired offers count as missed opportunity, except declines with reason `patient_care`, `add_on_expected` or `qa_or_service`. Nobody is penalized for putting patients first.

### 7.3 Hard constraints (`validateNap`, unit-tested; nothing overrides them, including the LLM)

- `alwaysReady` scanners (the ED CT) never nap.
- **Fleet rule:** during opening hours at least one scanner per modality, not counting `alwaysReady` ones, stays out of nap states.
- `onCall` scanners may only use states with `wakeMin ≤ 5`, overnight included.
- No nap while a patient for that scanner has status `arrived` (start them early instead), or while a STAT or add-on for that modality is waiting and no other ready scanner meets its needs.
- At most `maxDeepNapsPerDay` naps per scanner per day in states with `wakeMin > 5` (default 3; power-cycling guidance is vendor-specific, so it stays configurable).
- Wake must finish `SAFETY_BUFFER_MIN` before `readyBy`. Never round in the nap's favor.
- When a STAT add-on arrives: route it to a ready scanner that meets its needs. If there is none, wake the napping scanner with the shortest remaining wake and show the ETA.

### 7.4 Scanner profiles (`data/scanner-profiles.json`)

These are illustrative defaults chosen inside the published ranges in §12. Replace them with metered or vendor values before quoting savings for a real site. Labels are generic on purpose; do not use vendor mode names.

| id | Name | readyKw | Low-power states (kW · enter min · wake min) | Flags |
|---|---|---|---|---|
| `MR-1` | MRI 1 · 1.5T wide-bore | 11.0 | eco 7.5 · 1 · 5 / standby 6.0 · 2 · 15 | |
| `MR-2` | MRI 2 · 3T | 16.0 | eco 10.0 · 1 · 5 / standby 7.4 · 2 · 20 | |
| `MR-3` | MRI 3 · 3T inpatient | 18.0 | eco 11.1 · 1 · 5 / standby 7.4 · 2 · 20 | `onCall`, `inpatient` |
| `CT-1` | CT 1 · outpatient | 2.1 | powersave 1.6 · 0 · 0 / shutdown 0.2 · 3 · 15 | |
| `CT-2` | CT 2 · inpatient | 2.6 | powersave 1.9 · 0 · 0 / shutdown 0.2 · 3 · 15 | `inpatient` |
| `CT-ED` | CT ED | 2.4 | none | `alwaysReady` |

### 7.5 Golden tests (write these first; they must pass)

Assert clock times and minutes exactly, and kWh within ±0.01. Dollars are at 0.13 per kWh and CO2 at 0.394 kg per kWh.

| # | Scanner | Gap starts | Next patient | Extra setup | Expected |
|---|---|---|---|---|---|
| T1 | MR-2 | 12:20 PM | 2:10 PM | 0 | standby · nap 12:22 PM · wake starts 1:35 PM · ready 1:55 PM · 73 min · 10.463 kWh · $1.36 · 4.12 kg |
| T2 | MR-2 | 12:20 PM | 2:10 PM | 10 | standby · nap 12:22 PM · wake starts 1:25 PM · ready 1:45 PM · 63 min · 9.030 kWh · $1.17 · 3.56 kg |
| T3 | MR-2 | 10:15 AM | 10:50 AM | 0 | eco (standby is infeasible) · nap 10:16 AM · wake starts 10:30 AM · ready 10:35 AM · 14 min · 1.400 kWh |
| T4 | CT-1 | 9:40 AM | 10:05 AM | 0 | no offer: power-save would save 0.083 kWh, under `MIN_SAVED_KWH` |
| T5 | CT-1 | 12:00 PM | 1:30 PM | 0 | shutdown · nap 12:03 PM · wake starts 1:00 PM · ready 1:15 PM · 57 min · 1.805 kWh |
| T6 | MR-1 | 7:00 PM | 7:00 AM next day | 0 | standby · nap 7:02 PM · wake starts 6:30 AM · ready 6:45 AM · 688 min · 57.333 kWh · $7.45 · 22.59 kg |
| T7 | CT-ED | any | any | any | no offer · reason `always_ready` |
| T8 | MR-2 | 10:15 AM | 11:30 AM | 0 | eco at 5.400 kWh (standby saves 5.447 kWh, so eco wins by the 10% rule) · nap 10:16 AM · wake starts 11:10 AM · ready 11:15 AM · 54 min |

### 7.6 Card copy (templates filled from reason codes; never LLM-written)

```
POWER-SAVE WINDOW · MRI 2                                    confidence: high
Next patient 2:10 PM · Marcus B. · MRI brain
Standby now → wake-up starts 1:25 PM → ready 1:45 PM
Ready 10 min earlier than usual: comfort plan for the next patient
Saves about 9.0 kWh · $1.17 · 3.6 kg CO2
Magnet is always ON — MR safety zones unchanged
[ Power-save now ]      [ Not now ▾ ]      Why?
```

## 8. HeadsUp

### 8.1 Flow

The patient opens `/p/<token>` from a QR code or link. The token maps to one slot and nothing identifying is in the URL. They tap chips, type, or both; the UI is in English or Spanish and free text can be in any language. That dispatches `concern.submit`. Triage (AI or fallback) may split one message into several concerns. Each lands on `/board` with an owner role, severity and resolve-by. Staff claim it, act, approve or edit the drafted reply, and resolve it with an outcome and `extraSetupMin`. The patient page updates at each step ("A nurse is reviewing your question"). After the visit the patient gets one tap of feedback.

### 8.2 Routing defaults (used by the fallback, and given to the LLM as guidance)

| Category | Default owner | Default severity | Typical extra setup (min) |
|---|---|---|---|
| `implant_device` | technologist, then radiologist if conditional or unknown | blocker for MRI | 0–10 |
| `metal_foreign_body` | technologist, then radiologist | blocker for MRI | 0 |
| `pregnancy_breastfeeding` | radiologist | blocker | 0 |
| `contrast_allergy` | radiologist, with nurse | blocker for contrast exams, else info | 0–5 |
| `kidney_function` | nurse, then radiologist | needs_action for contrast exams | 0 |
| `sedation_medication` | nurse | needs_action | 10 |
| `claustrophobia_anxiety` | nurse, with technologist | needs_action | 10 |
| `pain_positioning` | technologist | needs_action | 5–10 |
| `mobility_transfer` | technologist | needs_action | 10–15 |
| `language_interpreter` | scheduler | needs_action | 5 |
| `prep_instructions` | scheduler | info | 0 |
| `logistics` | scheduler | info | 0 |
| `other` | nurse | needs_action | 0 |

This table is a starting point, not clinical policy. Have a nurse or MR safety lead check it during mentor office hours (§18).

### 8.3 Resolve-by

Blocker: slot start minus 120 min. Needs_action: minus 60. Info: minus 15. If that time has already passed when the concern is created, use now plus 15 min and set `late`. The board sorts by resolve-by. Overdue concerns pulse and become `escalated`, which makes them visible to every role.

### 8.4 Slot readiness (derived in `engine/readiness.ts`)

`ready` (no open concerns) · `attention` (open concerns, no blocker) · `blocked` (open blocker) · `overdue` (any open concern past resolve-by) · `no_response` (the patient never opened the link; shown gray, never green).

### 8.5 Learning loop

`/impact` → Trends shows the last 7 days (seeded history plus today): counts by category, median time to owner, share resolved before arrival, feedback score. For the top 3 categories it shows one staff-editable prep suggestion, for example adding a "nervous in small spaces?" question to the booking script. `Adopt` dispatches `prep.adopt`, which adds the tip to a "Good to know before your scan" block on the patient page. That makes cause and effect visible in the demo.

## 9. The link rules

These are the reason the two halves are one product. Build them before polishing either half.

| # | Rule | Where it shows |
|---|---|---|
| L1 | Resolve-by deadlines come from the schedule (§8.3), so the board is ordered by scan time, not arrival time | `/board` |
| L2 | `extraSetupMin` from resolved concerns moves `readyBy` earlier, which moves wake earlier (T1 → T2) | nap card, `/day` |
| L3 | An open concern in an overrun-prone category on the previous slot lowers nap confidence | nap card |
| L4 | A slot freed by a concern outcome (`rescheduled`, `moved_scanner`, `cancelled`) or a no-show opens a `GapDecision`: backfill candidates first, and unfilled time is released to PowerNap | `/board`, `/day`, tech console |
| L5 | A blocked slot is drawn hatched with "becomes a 45-min gap if not cleared by 8:30 AM". It is a prompt to resolve early, never a nap plan | `/day` |
| L6 | Tech heads-up: a prep checklist for the next patient built from resolved concerns, using templates | tech console |
| L7 | One weekly report under three headings: Care · Cost · Carbon | `/impact` |

Backfill (`engine/backfill.ts`): candidates are `StandbyEntry` items with the same modality, whose `needs` the scanner meets, with `durationMin ≤ free minutes`, `earliestArrival + PREP_LEAD_MIN ≤ proposed start` where `earliestArrival = now + noticeMin`, and no open concerns. The proposed start is the first 5-minute mark at or after `max(gap start, earliestArrival + PREP_LEAD_MIN)`, and the exam must end before the next busy slot. Rank by priority, then by `waitingSince`. Fill beats nap, always.

## 10. AI layer

| Job | When | Model | Input → output | Fallback |
|---|---|---|---|---|
| Triage | on `concern.submit` | `AI_MODEL_FAST` | raw text + exam context → `TriageResult` | EN/ES keyword classifier + §8.2 table + template reply |
| Day brief | 6:30 AM sim time, and on demand | `AI_MODEL_SMART` | engine plan + open concerns → five plain lines; may veto a nap or make it shallower (`nap.veto`), never add or deepen one | template brief from reason codes |
| Weekly summary | when `/impact` opens (cached) | `AI_MODEL_SMART` | metrics JSON → Care / Cost / Carbon paragraphs + 3 actions | template summary |
| Prep suggestions | with the weekly summary | `AI_MODEL_SMART` | top categories + synthetic sample texts → one suggestion each | canned suggestion per category |

```ts
// TriageResult — zod schema for triage
{ language: string, englishText: string, emergency: boolean,
  concerns: { category: ConcernCategory, severity: 'info' | 'needs_action' | 'blocker', ownerRole: Role,
              summary: string,                 // ≤ 140 chars, English
              suggestedActions: string[],      // ≤ 4
              redFlags: string[],
              extraSetupMinEstimate: 0 | 5 | 10 | 15 | 20 }[],
  patientReply: string }                       // patient's language, ≤ 60 words, says who follows up; no clearance, no advice
```

Rules for every AI call:

- Server only, through `src/ai/provider.ts`. 10 s timeout, one retry, zod validation, then fallback. The UI shows a small `AI` or `offline rules` tag from `ai.source`.
- Never block a staff action on the LLM. Show the fallback result at once and swap in the AI result when it arrives.
- Before writing API code, read the current docs or use Claude Code's bundled Claude API skill. Models: `https://platform.claude.com/docs/en/models/overview`. Structured outputs: `https://platform.claude.com/docs/en/build-with-claude/structured-outputs`. The model IDs in §5 were current on Nov 30, 2026.
- Cache by hash of (job, input). `data/ai-cache.json` holds baked results for the scripted scenario so the demo is instant and identical on every run. Live calls happen when someone types something new.
- `emergency: true` → the patient page shows the emergency message immediately and the concern is created as `escalated` for the nurse.
- **Number grounding.** After a brief or summary comes back, extract every number in the text and check it exists in the input JSON after the same rounding. If any number does not, discard the text and use the template.
- The LLM never produces times, kW or kWh of its own. Explanations on cards come from engine reason codes.
- P2 only: `bedrock` and `foundry` adapters behind `AI_PROVIDER`. The sponsors are AWS and Microsoft and Claude is offered on both. Do this only if there is a sponsor prize or sponsor credits.

## 11. Simulation, seed data and the demo scenario

- Fictional site: **Lakeside Imaging**. Demo day: Tue Dec 1, 2026, `America/Chicago`. Six scanners (§7.4).
- `npm run seed` builds 7 days of history for trends and the leaderboard, the demo day (about 60 slots), about 150 past concerns with outcomes, and a standby list of 6 flexible patients. Seeded RNG, same output every run. Hero slots and patients have fixed IDs.
- Clock: server-authoritative. Speeds 1×, 60×, 300×. Pause. `sim.jump` goes to the next scripted event. `sim.reset` reloads the seed.
- A scenario is a JSON list of `{ at: 'HH:mm', action }` dispatched by the runner. Autoplay performs the staff actions too (for the video). In interactive mode staff actions are skipped so the presenter clicks them.

Default scenario `data/scenarios/a-day-at-lakeside.json`:

| Sim time | Event | What the audience sees |
|---|---|---|
| 6:30 AM | Day brief | planned naps per scanner; CT-ED marked always ready; MR-1 waking from its overnight standby (T6) |
| 7:40 AM | Elena M. (10:30 AM lumbar spine MRI on MR-2, 3T) writes in Spanish that she has had a pacemaker since 2019 and needs an interpreter | triage splits it into `implant_device` (blocker → technologist) and `language_interpreter` (→ scheduler); her slot turns red with resolve-by 8:30 AM; her phone shows, in Spanish, who is on it |
| 7:48 AM | Scheduler books the interpreter | one concern resolved |
| 8:20 AM | Technologist and radiologist record that the device is MR-conditional at 1.5T only and needs a device check → outcome `rescheduled` to MR-1 on Thursday | caught 2 h 10 min before the scan instead of at the scanner door; slot freed → fill-or-nap card |
| 8:26 AM | Scheduler offers the time to standby patient Priya N. (25-min brain MRI, `noticeMin` 130). She accepts; the earliest start that fits is 10:50 AM | "Slots rescued: 1" |
| 10:15 AM | MR-2 leftover gap 10:15–10:50 AM | technologist taps the eco nap (T3): 1.40 kWh; the counter ticks |
| 11:05 AM | Marcus B. (2:10 PM brain MRI on MR-2) writes that he panicked in his last MRI | concern goes to the nurse |
| 11:20 AM | Nurse resolves with a comfort plan, +10 min setup | the planned lunch nap on `/day` shifts from ready 1:55 PM to ready 1:45 PM (T1 → T2) |
| 12:00 PM | CT-1 midday gap | shutdown nap (T5). CT-2 would qualify at 12:10 PM but is refused: fleet rule, with a "Why not?" |
| 12:20 PM | MR-2 lunch nap offered and accepted | standby from 12:22 PM, wake starts 1:25 PM |
| 12:40 PM | STAT CT add-on | routed to CT-2, which is ready; CT-1 keeps napping; CT-ED untouched |
| 2:10 PM | Marcus's scan | tech heads-up shows the comfort plan; on-time start |
| 7:00 PM | End-of-day tuck-in offers | overnight naps; MR-3 (on call) gets eco only |
| 7:05 PM | `/impact` | today and the week under Care · Cost · Carbon; leaderboard; trends; weekly summary |

Rows that need a P1 feature (tuck-in card, "Why not?" tooltip, STAT add-on, tech heads-up) carry `"p1": true` in the JSON and are skipped until the feature exists, so the scenario plays end to end from M2 onward.

Second scenario (P1) `no-standby.json`: same morning, but nobody on the standby list fits, so the whole freed gap is released to PowerNap (T8).

## 12. Metrics, assumptions and evidence

Definitions (all in `engine/metrics.ts`):

- **Energy saved (realized)** = sum of `realizedKwh` over naps that are `completed` or `woken_early`.
- **Cost** = kWh × `ELECTRICITY_USD_PER_KWH` (default 0.13).
- **CO2** = kWh × `GRID_KG_CO2_PER_KWH`. The default 0.394 is EPA's average-grid factor. `/about` offers EPA's avoided-electricity factor 0.672 as an alternative. Always label which one is in use.
- **Capture rate** = realized ÷ (realized + missed) per scanner, after removing exempt declines (§7.2 step 9). The leaderboard ranks scanners by capture rate, which is fair to busy scanners, shows kWh beside it, and lists CT-ED as "always ready — exempt". It ranks scanners, never people.
- **Slots rescued** = freed slots that were backfilled. **Scanner-minutes recovered** = their exam minutes. Show a dollar value only if `SLOT_VALUE_USD` is set from a real source.
- **Resolved before arrival** = concerns resolved before slot start ÷ concerns on completed slots. **Median time to owner** = submit to assign.
- **Patient delays caused by PowerNap** = slots whose start slipped because a scanner was not ready. It must be 0. Show it.
- **What-if** (P1) = scanners × naps per day × average saving → annual kWh, dollars and CO2, labeled as a projection.

Evidence. These are the only sources to cite. Paraphrase them; do not embellish.

| What we may say | Source |
|---|---|
| One CT scanner used 26,226 kWh in a year, and energy while idle (14,289 kWh) was about four times the energy of actual scanning (3,580 kWh). One MRI scanner used 134,037 kWh. CT, MRI and their cooling were 4% of that hospital's yearly energy | Heye et al., *Radiology* 2020;295:593–605 |
| MRI: going from idle to off for 12 h overnight cut energy 25–33%; a power-save mode cut a further 22–28%; idle straight to power-save cut 46–51% | Woolen et al., *Radiology* 2023 |
| CT: a rapid-reactivation power-save mode between exams drew 1.6 kW against 2.1 kW idle (−26.8%), saved 7.2% of total operational energy, and technologists reported no workflow disruption | Hehenkamp et al., *AJR* 2026;226:e2533951 |
| Across 20 MRI scanners at 4 US sites: up to 90% of time in non-productive modes; restart from off takes about 5–30 min; staff often don't know low-power options exist or are unsure of the operational impact, and warm-up between patients can cost throughput | Ghatpande et al., *Applied Energy* 2026;422:128290; Van Sant et al., ACEEE Summer Study 2026 |
| One 3T scanner measured 27.5 kW ready, 11.1 kW eco, 7.4 kW standby, 5.5 kW sleep | Brühl et al., *Magn Reson Med* 2025;94:1824–1825 |
| 16.7% of 34,587 MRI exams had an unanticipated event, and most were patient-related and not about contrast (10.4%) | Sadigh et al., *J Am Coll Radiol* 2017;14:765–772 |
| 0.394 kg CO2 per kWh (electricity used) and 0.672 kg CO2 per kWh (electricity avoided) | EPA Greenhouse Gas Equivalencies Calculator, eGRID 2022 data |
| RSNA's sustainability committee ran an Imaging Sustainability Challenge themed "Aligning Care, Cost and Sustainability" | RSNA News, November 2026 |

Framing to keep the pitch honest: published estimates of energy-cost savings from low-power strategies are modest, roughly $900–$3,000 per MRI scanner per year (Van Sant 2026; Woolen 2023). The case is carbon at zero capital cost, plus rescued slots and fewer surprises at the scanner door. Do not oversell energy dollars.

## 13. UI rules

- **Projector first for staff views.** Everything that matters is visible at 1280×720 without scrolling. Body text is at least 14 px. High contrast, light theme by default.
- **Patient page is mobile first** (390 px wide): one column, big chips, at most two screens, no login.
- **Tech console is a tablet at arm's length.** Touch targets at least 44 px. One primary action per card. Times in large type.
- **Status never by color alone.** Use icon + label + color. Readiness: ready (check, green), attention (alert, amber), blocked (stop, red), no response (question mark, gray). Naps use a moon icon and indigo.
- **Formats.** Times as `h:mm a` in `DEMO_TZ`. Durations in minutes. Energy to 1 decimal on cards and 2 in tables. Always show units.
- **Every recommendation has a "Why?"** and every refusal a "Why not?", both built from reason codes.
- **Loading.** Skeletons for data; for AI, fallback first and swap (§10).
- **Presenter mode** (`?present=1`) hides dev controls and bumps the font size.
- **Tone.** Calm and plain. No hype words. No emoji in staff views apart from status icons.

## 14. Build plan

### Priorities

**P0 — the demo path. Must work by Tue 12:00 PM.**

1. Scaffold, contracts, store and dispatch, sim clock, seed, `/api/state`, demo hub
2. `/p/[token]` intake and status tracker
3. Triage (mock first) and `/board` assign → resolve
4. Engine: gaps, nap choice, hard constraints, golden tests
5. `/tech/[scannerId]` nap card with accept and decline, realized savings
6. `/day` timeline with readiness and naps
7. Link rules L2 and L4 (extra setup → earlier wake; freed slot → fill-or-nap)
8. `/impact` counters and leaderboard from seeded history
9. Scripted scenario autoplay, end to end

**P1 — what makes it competitive. Tue afternoon.**

10. Live LLM triage with cache and fallback, Spanish intake, staff-approved reply
11. Overnight tuck-in card and the on-call rule. The overnight gap itself is already in the P0 engine; this adds the end-of-day prompt, and it is where most published savings come from
12. Tech heads-up (L6), blocked-slot hatching (L5), confidence (L3)
13. Trends, prep suggestions with Adopt, weekly summary with number grounding
14. `/about` assumptions editor and sources; "Why?" and "Why not?" everywhere
15. STAT add-on routing and early wake
16. Power trace per scanner: ready baseline against actual, savings shaded
17. What-if projection

**P2 — only if everything above is solid.**

18. Public deployment and QR so judges can submit a concern from their own phones (one Node container, rate limits on)
19. FHIR-shaped read-only export: concerns as `Task`, slots as `Appointment`, scanners as `Device`, under `/api/fhir/*`
20. Bedrock and Foundry provider adapters
21. Voice input on the patient page; more UI languages
22. "Ask the board" Q&A grounded in state

Cut order if behind at Tue 12:00 PM: 17 → 16 → 15 → 13 (keep the counts, drop the AI text) → 11.

### Milestones (CT)

| | When | Done means |
|---|---|---|
| M0 | Mon 10:00 AM–12:00 PM | walking skeleton: P0 item 1, plus `/day` drawing read-only bars. Tag `demo-safe-0` |
| M1 | Mon 1:00–5:00 PM, evening if needed | P0 items 2–6 in parallel with mock AI. Tag `demo-safe-1` |
| M2 | Tue 9:00 AM–12:00 PM | P0 items 7–9. The full scenario plays hands-free. Tag `demo-safe-2` |
| M3 | Tue 1:00–5:00 PM | P1 in order, polish at 1280×720 and 390 px, README draft. **Feature freeze 5:00 PM.** Tag `demo-safe-3`. Record the video that evening |
| M4 | Wed 10:00–11:30 AM | bug fixes only, final video, README, **submit by 11:30 AM** to leave a 30-minute margin |

### Workstreams

| WS | Owns | Owner |
|---|---|---|
| A · Core and sim | `src/lib`, `src/server`, `data`, `scripts`, `/`, `/api` | to assign |
| B · HeadsUp | `src/app/p`, `src/app/board`, `src/ai/triage.ts`, `src/ai/fallback.ts`, `src/engine/readiness.ts` | to assign (natural fit: whoever pitched it) |
| C · PowerNap | `src/engine/{gaps,powernap,backfill}.ts`, `src/app/tech`, `src/app/day` | to assign (natural fit: whoever pitched it) |
| D · Impact and story | `src/engine/metrics.ts`, `src/app/impact`, `src/app/about`, `src/ai/{brief,summary}.ts`, README, video, pitch | to assign |

Stay inside your directories. Contract changes go through workstream A. Use one branch or git worktree per workstream, rebase on `main` often, and merge small.

### Definition of done (every item)

It works in autoplay and by hand. It survives `sim.reset`. `npm run check` is green. There are no console errors. It looks right at 1280×720, and at 390 px for the patient page. It contains no real-data strings. Any recommendation it shows has "Why?" text.

Stuck for more than 20 minutes? Stub it with mock data behind the same contract, note it in `docs/DECISIONS.md`, and move on.

## 15. Demo, video and submission

Video: aim for 2:30–3:00 (confirm the limit at kickoff). Record Tuesday evening from autoplay at 1280×720. Re-record Wednesday only if needed.

| Time | Beat |
|---|---|
| 0:00 | The problem in two sentences: concerns reach one person or nobody, and scanners idle because nobody knows whether a gap is long enough. One number for each, from §12 |
| 0:20 | The line: ready for a prepared patient, or resting |
| 0:30 | Elena: phone → triage → board → resolved early → slot rescued |
| 1:15 | The leftover gap → one-tap eco nap → the counter ticks |
| 1:35 | Marcus: the comfort plan moves the wake-up 10 minutes earlier. This is the link |
| 1:55 | Safety: ED CT always ready, a fleet-rule refusal, a STAT add-on absorbed, "0 patient delays" |
| 2:15 | `/impact`: Care · Cost · Carbon, leaderboard, a trend turned into an adopted prep tip, the weekly summary |
| 2:40 | What is real, what is simulated, what comes next: a pilot with metered scanners, a scheduling feed from the RIS, vendor low-power interfaces |

README checklist: what it is in three lines · a 60-second GIF · run in three commands · architecture sketch · where AI is used and how it is fenced · data statement (all synthetic) · assumptions and sources · limits · how we built it with AI coding tools (from `docs/BUILD_LOG.md`) · team · license (MIT unless the rules say otherwise).

Live demo safety: production build; the `AI_PROVIDER=mock` path verified with Wi-Fi off; the backup video on a second device; browser zoom set beforehand; `sim.reset` right before presenting.

## 16. How this maps to judging

| Criterion | What earns it here |
|---|---|
| Innovation | coupling patient readiness to scanner power state; "fill it or nap it"; choosing nap depth from the schedule |
| Impact | care, cost and carbon from one tool; evidence-backed assumptions; vendor-neutral and advisory, so a department could adopt it; it matches RSNA's own sustainability theme |
| Usability | one tap for technologists; a phone form in plain language and Spanish; every card explains itself; no training |
| Execution | a full working day in simulation; a tested engine; AI that works offline and is checked for grounding; honest metrics; a clean repo |

## 17. Out of scope — do not build

Auth or SSO. Databases. Real RIS, EHR, PACS, HL7 or DICOM integration. Real scanner control or vendor APIs. Sending SMS or email (show a message preview instead). Native apps. Payments. Multi-site support. An i18n framework (a small EN/ES dictionary for the patient page is enough). Any pixel-level imaging AI.

## 18. Open questions — do not assume answers

Ask at the Monday 9 AM kickoff:

1. Prize structure: overall only, per category, sponsor awards, people's choice?
2. Presentation format and length. Is a live demo expected? Video length limit, and how to submit?
3. Rules on team size, code written before kickoff, and licensing or IP of submissions.
4. Which RSNA datasets and resources, and which sponsor credits (Azure, AWS), are available? Is there any scheduling or operations data?

Book mentor office hours for:

5. An MR technologist or physicist, on realistic wake times and low-power states per vendor (§7.4).
6. A nurse or MR safety lead, on the concern categories and routing table (§8.2).

When an answer changes something above, update this file in the same commit.
