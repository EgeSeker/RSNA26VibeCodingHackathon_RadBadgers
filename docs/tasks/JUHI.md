# Juhi — PowerNap screens and visual polish

Workstream C (screens). Spec: `CLAUDE.md` §4, §7.6, §13. Start each session with: `Read CLAUDE.md. I own workstream C screens. Goal for this session: <task>.`

**You own:** `src/app/tech`, `src/app/day`, `src/components/shared/*` (Header, NapCard, ReadinessBadge, SimControls), and the final polish pass.
**Build against:** the `Nap`, `Scanner`, `Slot` and `Concern` types, `data/seed.json`, and a hand-written fixture of Marcus's nap (T1 and T2 values below). You do not need Ege's engine to build the screens. His engine will fill the same `Nap` shape.

## Step 0 — Setup (Mon, 30 min)

- [ ] Clone, create branch `juhi/screens`, run `npm install` and `npm run dev` once the scaffold lands.
- [ ] Read `CLAUDE.md` §1, §3 (rules 2–4), §4, §7.2, §7.6, §13.
- [ ] Create `src/components/shared/__fixtures__/naps.ts` with two fixtures:
  - T1: MR-2, nap 12:22 PM, wake 1:35 PM, ready 1:55 PM, 10.463 kWh.
  - T2: MR-2, nap 12:22 PM, wake 1:25 PM, ready 1:45 PM, 9.030 kWh, reason `extra_setup_10`.
  - *(Ege, Phase 0: these already exist as `FIXTURE_NAP_T1`, `FIXTURE_NAP_T2` and `FIXTURE_NAP_T2_OFFERED` in `src/lib/fixtures.ts`; import them instead. Nap status `planned` is what `/day` draws before the gap starts; `offered` is the card on `/tech`. Reason and refusal codes are `NAP_REASON_CODES` and `NAP_REFUSAL_CODES` in `src/lib/types.ts`. Time and unit formatting: `src/lib/format.ts`.)*

## Step 1 — Shared components (Mon)

- [ ] Global Header: app name from `NEXT_PUBLIC_APP_NAME`, role switcher (no login), sim clock, `Simulated data` badge.
  *(Shambavi, Dec 1: `/board` has its own header for now, in `src/app/board/board-view.tsx`. Tell Shambavi when the shared Header exists and she will switch to it. The board keeps its acting role in local state.)*
- [ ] `ReadinessBadge`: ready (check, green), attention (alert, amber), blocked (stop, red), no response (question mark, gray). Icon plus label plus color.
- [ ] `NapCard` (below).

## Step 2 — Tech console `/tech/[scannerId]` (Mon to Tue, P0-5)

Tablet at arm's length: touch targets 44 px or bigger, one primary action per card, big times.

1. **Nap card** follows §7.6 exactly:
   - Header: `POWER-SAVE WINDOW · MRI 2`, confidence.
   - Next patient, time, exam. Display name format `Marcus B.`
   - Line: `Standby now → wake-up starts 1:25 PM → ready 1:45 PM`.
   - Reason line from reason codes, e.g. `Ready 10 min earlier than usual: comfort plan for the next patient`.
   - Savings: `Saves about 9.0 kWh · $1.17 · 3.6 kg CO2`.
   - Fixed line on every MRI nap card: `Magnet is always ON — MR safety zones unchanged`.
   - Buttons: **Power-save now**, **Not now ▾** (reasons: add-on expected, patient care, QA or service, not convenient, other), **Why?**.
2. Reason sentences are templates filled from reason codes. Never free text from an LLM.
3. Accept dispatches `nap.accept`; decline dispatches `nap.decline` with a reason; `Wake now` dispatches `nap.wake`.
4. While napping: countdown to wake start, realized kWh counter (from `savedSoFarKwh` in Hongkun's `metrics.ts`, so the number comes from one place, rule 7).
5. A **Why not?** panel when there's no offer (reason code → sentence, e.g. fleet rule, always ready).
6. Use "power-save", "eco" or "standby". Never "turn off the MRI".

Done when: the card shows T1, then updates to T2 when the fixture changes, and the card says why.

## Step 3 — Day board `/day` (Mon to Tue, P0-6)

1. One lane per scanner; slots as bars colored by readiness (use Shambavi's `readiness.ts` once it lands, a stub until then).
   *(Shambavi, Dec 1: landed on `shambavi/headsup`. `import { readinessBySlot, blockedSlotHint, READINESS_LABEL } from '@/engine/readiness'`. `readinessBySlot(state, state.clock.now)` gives `{ [slotId]: 'ready' | 'attention' | 'blocked' | 'overdue' | 'no_response' }`. For item 3, `blockedSlotHint(slot, state.concerns)` gives `{ gapMin, clearBy }` → "becomes a {gapMin}-min gap if not cleared by {fmtTime(clearBy)}".)*
2. Gaps visible, naps in indigo with a moon icon, wake markers, a now-line.
3. Blocked slots hatched (L5): "becomes a 45-min gap if not cleared by 8:30 AM". This is a prompt to resolve early, never a nap plan.
4. The lunch nap on MR-2 must visibly shift from ready 1:55 PM to 1:45 PM when the plan is added (L2).
   *(Shambavi, Dec 1: the data side is verified: `nap-MR-2-slot-marcus` goes from wake 1:35 / ready 1:55 / 10.46 kWh to wake 1:25 / ready 1:45 / 9.03 kWh with reason `extra_setup_10`. Still to check: that `/day` draws the shift. Steps are in Hongkun's "Marcus rehearsal".)*
5. Read-only first (M0), then live from `/api/state`.
6. Readable at 1280×720 with no scrolling.

## Step 4 — Tech heads-up (Tue afternoon, P1-12)

- [ ] Prep checklist for the next patient built from resolved concerns using templates (e.g. Marcus: "Comfort plan: allow 10 extra minutes").

## Step 5 — Power trace (Tue afternoon, P1-16, optional)

- [ ] Per scanner: ready baseline versus actual, savings shaded (Recharts).

## Step 6 — Visual polish pass (Tue 1:00–5:00 PM)

Use shadcn defaults. Don't restyle `ui/`. Work through every route.

- [ ] Consistent spacing and type scale. Body text at least 14 px. Light theme, high contrast.
- [ ] 1280×720 check on `/`, `/board`, `/day`, `/tech/*`, `/impact`, `/about`. 390 px check on `/p/*`.
- [ ] Status is never color alone.
- [ ] Skeletons for loading, helpful empty states.
- [ ] `?present=1` presenter mode: hide dev controls, larger font.
- [ ] Capture screenshots and a 60-second GIF of the Marcus flow and give them to Hongkun for the README.
- [ ] Tone: calm, plain, no hype, no emoji in staff views.

## Done means

Works in autoplay and by hand · survives `sim.reset` · `npm run check` green · no console errors · no hardcoded numbers (everything comes from state) · every recommendation has "Why?" text.