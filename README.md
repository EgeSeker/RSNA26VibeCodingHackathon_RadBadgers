# ScanReady — HeadsUp + PowerNap

> Every scanner minute should be ready for a prepared patient, or resting.

**Team RadBadgers · RSNA 2026 Vibe Coding Hackathon · Workflow & Productivity**

ScanReady is a web app for an imaging department. For every slot on the scanner schedule it answers two questions: is the **patient** ready, and is the **scanner** ready?

- **HeadsUp.** Patients send pre-scan concerns from their phone. AI sorts each concern and routes it to the right role. Staff track it to closure on a shared board.
- **PowerNap.** Finds schedule gaps long enough to put a scanner into a low-power state and wake it in time. Offers the technologist a one-tap card and counts the kWh, dollars and CO2 saved.
- **The link.** Unresolved concerns cause late starts and same-day cancellations, and those create idle gaps. HeadsUp prevents gaps; PowerNap uses the ones that are left.

House rule: **fill the slot if you can, nap the scanner if you can't, and never make a patient wait for a nap.**

> **Status: in development** (build Mon Nov 30 → submit Wed Dec 2, 2026). Sections marked *TBD* are filled in before submission.

---

## Demo

![Marcus's heads-up moves MRI 2's wake-up 10 minutes earlier: phone, concerns board, day board, tech console (60 s, simulated data)](docs/media/marcus-flow.gif)

- **Video draft** (2:52, synthetic voice, simulated data): [docs/media/demo-video-draft.webm](docs/media/demo-video-draft.webm) with captions in [demo-video-draft.vtt](docs/media/demo-video-draft.vtt). It follows [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md) beat by beat.
- **Screenshots** of every beat at its sim time: [docs/media/](docs/media/), with how they were made in [docs/media/README.md](docs/media/README.md).

Play the scripted day yourself (under three minutes at 300×, no network needed):

1. `npm run demo`, then open http://localhost:3000.
2. On the hub, pick **A day at Lakeside**, choose **Autoplay**, press **Reset day**, choose **300×**, then **Play**.
3. Watch Elena's pacemaker question get caught at 8:20 AM and her slot filled from the standby list, the 10:15 AM eco nap, and Marcus's comfort plan moving MRI 2's lunch nap from ready 1:55 to ready 1:45 PM (wake-up now starts 1:25 PM).
4. At 7:05 PM open **/impact**: 12.2 kWh saved today from the three daytime naps, 1 slot rescued, and **0 patient delays caused by PowerNap**.

Choose **Interactive** instead to click the staff steps yourself; the hub names each one.

## Run it

Needs Node 22.18 or later (Node 24 LTS recommended).

```bash
npm install
cp .env.example .env.local      # works as-is: AI_PROVIDER=mock, no network needed
npm run dev                     # http://localhost:3000
```

| Command | Does |
|---|---|
| `npm run dev` | dev server on port 3000 |
| `npm run check` | typecheck, lint, unit tests, a seed check, and a guard against wall-clock reads in `src/` |
| `npm test` | Vitest for the engine, reducers, metrics and view models |
| `npm run seed` | regenerate `data/seed.json` deterministically |
| `npm run bake-ai` | run the scripted scenario's AI inputs once and cache the results |
| `npm run demo` | production build and start |

To run it as one container, or to put it online so judges can open the patient page on their phones, see [docs/DEPLOY.md](docs/DEPLOY.md): one instance only, and a restart resets the demo. If you build for the demo and then go back to `npm run dev`, delete `.next` first.

## Screens

| Route | For | Purpose |
|---|---|---|
| `/` | presenter | demo hub, sim controls, scenario picker, QR to a patient page |
| `/p/[token]` | patient (phone) | send concerns in English or Spanish, follow who is handling them |
| `/board` | nurse, technologist, radiologist, scheduler | shared concerns board, New → Assigned → In progress → Resolved, fill-or-nap cards |
| `/day` | lead technologist, manager | one lane per scanner: readiness, gaps, naps, wake markers |
| `/tech/[scannerId]` | technologist (tablet) | next-patient heads-up and the PowerNap card |
| `/impact` | manager, judges | Care · Cost · Carbon today and for 7 days, "0 patient delays", scanner leaderboard, energy per day; tabs for the weekly summary, concern trends and prep tips to adopt, and a what-if yearly projection |
| `/about` | judges | how it works, limits, editable assumptions, scanner power profiles, sources |

Staff views fit a 1280×720 projector without scrolling; `?present=1` hides dev controls.

## Architecture

```
Browser (role views) ──poll 1 s──▶ GET /api/state?v=N
        │
        └─ POST /api/actions ─▶ zod ─▶ store.dispatch(action) ─▶ reducers ─▶ state vN+1 + action log
                                             ▲                        │
  scenario runner (timed actions) ───────────┤                        ▼
  sim clock tick ────────────────────────────┘      engine (pure): gaps · naps · readiness · backfill · metrics
  AI layer (server only): triage · day brief · weekly summary ─▶ results come back as actions
```

Next.js (App Router), TypeScript, Tailwind, shadcn/ui, Recharts, zod, Vitest. A single Node process holds state in memory; there is no database and no login. The scheduling engine in `src/engine/` is pure TypeScript with golden unit tests.

## FHIR R4 export (read-only)

The same state is served as FHIR R4 (4.0.1) JSON under `/api/fhir`, so an integration engineer can see how the data would reach a RIS or EHR:

| FHIR | From | Notes |
|---|---|---|
| `Task` | a patient concern | `for` the Patient, `focus` the Appointment, due date (`restriction.period.end`) = resolve-by, owner role in `performerType` |
| `Appointment` | a scanner slot (exam, QA or service) | participants are the Patient and the scanner Device; a backfilled slot points to the slot it fills |
| `Device` | a scanner | DICOM modality code, field strength, simulated power state |
| `Patient` | a patient | display name and language only |

Try `GET /api/fhir/metadata`, `/api/fhir/Task?code=implant_device`, `/api/fhir/Appointment?actor=Device/MR-2&date=2026-12-01` or `/api/fhir/Device/MR-2`. Read and search only; writes return 405. Every resource carries the HL7 test-data security label (`HTEST`).

## Where AI is used, and how it is fenced

| Job | What it does | Without AI |
|---|---|---|
| Triage | sorts a patient's message into concern categories, picks an owner role and drafts a reply | keyword classifier (EN/ES) + routing table + template reply |
| Day brief | at 6:30 AM sim time, five plain lines on the day's plan; may only veto a planned nap or make it shallower, never add or deepen one | template from the engine's plan and the open concerns (`src/ai/brief-template.ts`), stored first; the AI lines replace it only if every time and number is in the engine's plan |
| Weekly summary | at 7:05 PM sim time, Care · Cost · Carbon paragraphs, three next actions and a tip per top concern category | template from the metrics (`src/ai/summary-template.ts`); `/impact` shows the AI text (tagged "AI") only while its numbers still match the screen |
| Prep tips | one tip for each of the top three concern categories | a written tip per category; staff can edit it, and **Adopt** adds it to every patient's page |

- The app runs fully with `AI_PROVIDER=mock` and no network. Templates show first and an AI result replaces them only when it passes every check.
- Every call has a timeout, schema validation and a deterministic fallback.
- AI never clears a safety question (implants, metal, pregnancy, contrast, kidney function, sedation). Staff record every resolution and approve every patient-facing message.
- **Number grounding:** every number in AI-written text must match a number in the data it was given, at the rounding shown, and every clock time must be one written in that data, or the text is discarded and the template is used (`src/ai/grounding.ts`). The weekly summary's key numbers must also sit in their own field: a sentence about delays may give only the real count of patient delays caused by PowerNap, dollars, kWh, kg, percent and minutes must come from fields of that unit, and saved kWh is never a missed figure (`src/ai/summary-facts.ts`). The template summary is tested against the same checks.
- Times, kW and kWh always come from the engine, never from the model. A brief's clock times must be ones the engine's plan contains.
- `npm run bake-ai` runs the scripted day's triage, day brief and weekly summary through the model once and stores them in `data/ai-cache.json`, so the demo shows the same AI text offline. It writes nothing unless the scripted day still plays from that file alone.

## Safety and honesty

- **ScanReady never controls a scanner.** "Power-save now" records a decision; in real use the technologist uses the vendor console. In this demo, power states are simulated.
- **The MRI magnet is always on.** Low-power states are "eco" or "standby"; MR safety zones are unchanged.
- **Priority is fixed:** patient care and timeliness, then staff workload, then energy. A nap never delays a patient, and `/impact` shows the count of PowerNap-caused delays (it must be 0).
- **Honest numbers:** every figure is computed from state. Realized savings are kept separate from projections, and assumptions are editable on `/about`.

## What the numbers mean

All of these are pure functions in `src/engine/metrics.ts`, unit-tested against the golden cases (for example T2: 9.03 kWh, $1.17, 3.56 kg CO2).

| Number | Definition |
|---|---|
| Saved | naps that finished (completed or woken early), from the minutes actually spent in the low-power state |
| Projected | naps accepted but not finished, and naps planned or offered. Shown on its own, never added to "saved" |
| Missed | expired offers and declined cards, at the saving first offered. Declines for patient care, an expected add-on, or QA and service are not counted |
| Capture rate | saved ÷ (saved + missed), per scanner. Ranks scanners, never people; the ED CT is listed as "always ready — exempt" |
| Dollars, CO2 | kWh × the electricity price and the grid CO2 factor in use (edit both on `/about`) |
| Slots rescued | freed slots filled from the standby list, with their exam minutes |
| Resolved before arrival | of the concerns on completed exams, the share resolved before the slot started |
| Median time to owner | from the patient's message to the first named staff member |
| Patient delays caused by PowerNap | an accepted nap whose wake-up ends after its next exam starts, or an exam due while its scanner is resting. Must be 0 |
| What-if (a year) | scanners × naps per scanner per day × average saving per nap × days per year, labeled a projection. Defaults: the scanners that can rest, two naps a day, and the saving per nap implied by the full days of history |

A nap counts toward the day its gap started, so last night's tuck-in belongs to yesterday. "Last 7 days" adds today to the six days before it; for percentages and medians it is the average of the daily values.

## Data statement

All data is **synthetic**. Lakeside Imaging is a fictional site, and patient and staff names are invented. The seven days of history before the demo day are generated by a seeded script. No PHI, no real hospital or vendor data. Every page shows a `Simulated data` badge.

## Assumptions and sources

Scanner power profiles are illustrative defaults chosen within published ranges. They are not vendor or metered values. Electricity defaults to $0.13/kWh and grid carbon to 0.394 kg CO2/kWh (EPA, electricity used; 0.672 for electricity avoided). On `/about` you can change these and five scheduling assumptions: how early the scanner must be ready, the wake-up safety margin, the cap on extra setup from a concern, the shortest nap worth offering, and the smallest saving worth a card.

- Heye et al., *Radiology* 2020;295:593–605: CT and MRI energy use, with idle energy far exceeding scanning energy.
- Woolen et al., *Radiology* 2023: MRI energy reduction from overnight off and power-save modes.
- Hehenkamp et al., *AJR* 2026;226:e2533951: CT power-save between exams without workflow disruption.
- Ghatpande et al., *Applied Energy* 2026;422:128290; Van Sant et al., ACEEE Summer Study 2026: MRI time in non-productive modes and barriers to using low-power options.
- Brühl et al., *Magn Reson Med* 2025;94:1824–1825: measured 3T power by mode.
- Sadigh et al., *J Am Coll Radiol* 2017;14:765–772: unanticipated events in MRI exams.
- EPA Greenhouse Gas Equivalencies Calculator (eGRID 2022).

Published energy-cost savings from low-power strategies are modest: roughly $900–$3,000 per MRI scanner per year. The case is carbon at zero capital cost, plus rescued slots and fewer surprises at the scanner door.

## Limits

- Simulation only: no live RIS, EHR, PACS, HL7 messaging, DICOM or scanner integration. The FHIR export is read-only and serves the simulated data.
- The concern routing table is a starting point, not clinical policy.
- Wake times and power draw vary by vendor and site and need metering before real savings can be quoted.
- Slots do not record when an exam actually started, so "patient delays caused by PowerNap" is checked from the nap plan and scanner states rather than measured.
- No authentication; not for use with real patient data.

## How we built it

Built with AI coding tools, mostly Claude Code, from one shared spec ([CLAUDE.md](CLAUDE.md)) that four parallel workstreams worked from.

- **Spec and contracts first.** The product spec, data contracts and build plan were written before any code, so four sessions could build against the same types and a seeded demo day without waiting on each other.
- **Tests that pin the story.** The PowerNap engine started from eight golden cases (T1–T8). A contract test pins the seed to those cases, and a headless test plays the whole scripted day minute by minute and asserts every beat and zero patient delays.
- **Rules read, not remembered.** The FHIR export was written from the R4 specification pages that agents read and summarized first, which caught two traps in the spec itself.
- **Independent review.** Reviewer agents, each followed by a skeptic trying to refute the findings, checked the core; every fix needed a test that failed before it.
- **Every screen checked in a browser.** Pages were measured at 1280×720 in a real browser while the scripted day played, and every number on `/impact` was traced back to state.

Decisions are in [docs/DECISIONS.md](docs/DECISIONS.md) and prompts that worked well are in [docs/BUILD_LOG.md](docs/BUILD_LOG.md).

## Team

| Name | Workstream | Owns |
|---|---|---|
| Ege | A · Core and sim, plus the PowerNap engine | contracts, store, sim clock, seed, scenario, API, FHIR export, demo hub, gap and nap engine, backfill |
| Shambavi | B · HeadsUp | patient page, concerns board, triage, readiness |
| Juhi | C · PowerNap screens and polish | tech console, day board, shared components |
| Hongkun | D · Impact and story | metrics, impact and about pages, AI summary and brief, README, video |

## License

[MIT](LICENSE)
