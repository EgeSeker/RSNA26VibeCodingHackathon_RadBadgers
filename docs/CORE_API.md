# How to build your screen on the core

For Shambavi, Juhi and Hongkun. Workstream A's core, the PowerNap engine and the scenario runner are on `main`. Everything below works today with `AI_PROVIDER=mock`.

## Run it

```bash
npm install
npm run dev            # http://localhost:3000 is the demo hub
```

On the hub, pick **A day at Lakeside**, choose **Autoplay** or **Interactive**, press **Reset day**, then **Play** (60× or 300×) or **Next event**. In interactive mode the clock stops at every staff beat and the hub names the click to make ("your click"). Your screen sees the same state live.

## Read and change state from a client component

```tsx
'use client';
import { useAppState } from '@/hooks/use-app-state';
import { STAFF_BY_ROLE } from '@/lib/config';

export function MyScreen() {
  const { state, dispatch } = useAppState();               // polls /api/state every second
  if (!state) return <Skeleton />;
  const now = state.clock.now;                              // sim time. Never Date.now() (rule 8)
  const accept = (napId: string) =>
    dispatch({ type: 'nap.accept', napId }, STAFF_BY_ROLE.technologist.name);
  // ...
}
```

- `useAppState({ include: ['history'] })` also returns the 7-day history (Hongkun). `state.history` is `[]` otherwise.
- `dispatch(action, actor)` never throws. It resolves `{ ok, error?, result? }`. Actions and their fields are in `src/lib/actions.ts`. `actor` is a name from `STAFF` or `'patient'`.
- Times: format with `fmtTime`, `fmtDuration`, `fmtKwh`, `fmtUsd` and `fmtKgCo2` from `src/lib/format.ts`.

## What is already in state for you

| You need | Where |
|---|---|
| Naps for `/day` and `/tech` | `state.naps`. Status `planned` (draw on /day), `offered` (the card on /tech), `accepted` / `napping` / `waking`, `completed` (with `realizedKwh`), `declined` / `expired` / `woken_early` / `vetoed`. Missed kWh for an expired offer = `firstProjectedKwh ?? projectedKwh` |
| "Why not?" | `state.refusals` (`NapRefusal`: scanner, gap, `code` from `NAP_REFUSAL_CODES`, `detail` numbers). A gap whose nap the day brief vetoed has no refusal (the engine never re-plans it): `standingVetoes(state, scannerId)` in `src/components/shared/nap-copy.ts` lists those naps while the exam after the gap is still on the schedule, and `vetoSentences` gives their "Why not?" from reason codes ("Removed by the day brief" plus the nap's L3 risk sentences). /day draws them as a Why-not marker and /tech as a "stays ready" panel |
| "Why?" | `nap.reasons` (codes from `NAP_REASON_CODES`, plus `extra_setup_<min>`) |
| Scanner power | `state.scanners[i].power` (`scanning` / `ready` / `entering` / `napping` / `waking`) |
| Fill-or-nap cards | `state.gapDecisions` with ranked `candidates` (`proposedStart` refreshed every tick). Dispatch `slot.backfill { gapDecisionId, patientId }` or `gap.release { gapDecisionId }` |
| Concerns | `state.concerns`. Sort the board with `compareConcernsForBoard` (`src/lib/rules.ts`). Show the 911 banner only when `concern.emergency` is true |
| Next scripted beat | `state.scenario?.next` |
| Day brief | `state.brief` (`DayBrief`: up to five `lines`, `source`, `at`). Stored at 6:30 AM sim time, once per sim day; empty before 6:30 and after `sim.reset`. The template (`source: 'fallback'`, show it as "Template") lands first; the AI brief (`llm` / `cache`, show it as "AI") replaces it with the same `at` when it arrives, together with any `nap.veto`. The hub shows it (`dayBriefView` in `src/app/_hub/hub-model.ts`) |
| Weekly summary | `state.weeklySummary` (`WeeklySummary`). Only an AI one is ever stored: at 7:05 PM sim time, once per sim day, from the cache or the model. /impact computes the template live and shows the stored AI text only while its numbers still match the screen (`trendsViewFrom` in `src/app/impact/impact-model.ts`) |
| Assumptions for numbers | `resolveAssumptions(state.assumptions)` from `src/lib/config.ts`. Bounds for /about inputs: `ASSUMPTION_BOUNDS` |
| Fixtures before you have live data | `src/lib/fixtures.ts`: T1, T2, T2-offered naps and Elena's gap decision |

## Switch points for your own modules

- **Shambavi:** when `src/ai/fallback.ts` exports `fallbackTriage: TriageFn`, change one line in `src/server/triage.ts`:
  `export { fallbackTriage as triage } from '@/ai/fallback';`
  `safeTriage` keeps guarding it: an invalid result routes to the nurse instead of losing the submission. The live AI call goes in `startAiTriage` in the same file; it already runs after every submission, from both the API and the scenario runner.
- **Hongkun:** the day brief and the weekly summary are wired, template first and AI second.
  - Day brief: `src/server/day-brief.ts` dispatches `ai.brief` with your `templateBrief(state)` when the sim clock is at or past 6:30 AM on a day without a brief (clock loop, the scenario's 6:30 marker, `sim.jump`, after `sim.reset`, with or without a scenario). `produceBrief`, the one seam, then starts the LLM brief in the background (`startAiBrief` → `aiBrief` in `src/ai/brief.ts`: cache first, then `AI_MODEL_SMART` when `AI_PROVIDER=anthropic`; five lines, every time and number grounded in its input, no "saved" or "savings", wording fences, vetoes only for listed planned or offered naps, and each kept veto's scanner named in a line). When it returns it dispatches a second `ai.brief` (`source: 'llm'` or `'cache'`, same `at`) and a `nap.veto` for each veto whose nap is still planned or offered, as actor `ai`. A result that arrives after a `sim.reset` or after another brief was stored is dropped.
  - Weekly summary: `src/server/weekly-summary.ts` asks once per sim day at or past 7:05 PM (the scripted day's /impact beat) with `summaryInput` of the live state, and dispatches `ai.summary` only with an AI result (`aiSummary` in `src/ai/summary.ts`). Nothing is stored for the template.
  - With `AI_PROVIDER=mock` and no cache entry neither changes anything (tested in `src/server/ai-text.test.ts`). `npm run bake-ai` bakes the scripted 6:30 brief and 7:05 PM summary into `data/ai-cache.json` with the keys the app computes (it records them through `observeAiRequests` in `src/server/ai-requests.ts`).
  - `metrics.ts` reads `nap.realizedKwh`, `firstProjectedKwh` for expired offers, exempt decline reasons (`EXEMPT_DECLINE_REASONS`), and `slot.backfilledFrom` for slots rescued.
- **Juhi:** reason and refusal sentences are yours (templates from the codes). The hub (`src/app/_hub/`) is workstream A's. Your shared `Header` can replace its header whenever you like.

## Rules the core enforces, so screens don't have to

Every change goes through `dispatch`: reducers, then the engine, then a new version.
- The engine never plans a nap that would delay a patient. The autoplay test checks zero delays across the whole day.
- The fleet rule always holds.
- The ED CT never naps.
- An exam with an open blocker never starts.
- `/api/actions` rejects server-only actions (403), invalid input (400) and floods (429).

## FHIR export (nothing to do for screens)

`/api/fhir` serves the same state as read-only FHIR R4 JSON: concerns as `Task`, slots as `Appointment`, scanners as `Device`, plus `Patient` (name and language only, never the link token). It reads state and dispatches nothing, so new fields you add to state do not appear there until someone maps them in `src/server/fhir/map.ts`. Start at `GET /api/fhir/metadata`.

Questions about the core: ask Ege, or read `docs/DECISIONS.md` (every choice is logged there).
