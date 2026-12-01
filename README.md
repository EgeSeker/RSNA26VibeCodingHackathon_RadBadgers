# ScanReady — HeadsUp + PowerNap

> Every scanner minute should be ready for a prepared patient, or resting.

**Team RadBadgers · RSNA 2026 Vibe Coding Hackathon · Workflow & Productivity**

ScanReady is a web app for an imaging department. For every slot on the scanner schedule it answers two questions: is the **patient** ready, and is the **scanner** ready?

- **HeadsUp.** Patients send pre-scan concerns from their phone. AI sorts each concern and routes it to the right role. Staff track it to closure on a shared board.
- **PowerNap.** Finds schedule gaps long enough to put a scanner into a low-power state and wake it in time. Offers the technologist a one-tap card and counts the kWh, dollars and CO2 saved.
- **The link.** Unresolved concerns cause late starts and same-day cancellations, and those create idle gaps. HeadsUp prevents gaps; PowerNap uses the ones that are left.

House rule: **fill the slot if you can, nap the scanner if you can't, and never make a patient wait for a nap.**

> **Status: in development** (build Mon Nov 30 → submit Wed Dec 2, 2026). Sections marked *TBD* are filled in as milestones land.

---

## Demo

*TBD: 60-second GIF and link to the submission video.*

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
| `npm run check` | typecheck, lint, unit tests, and a guard against wall-clock reads in `src/` |
| `npm test` | Vitest for the engine and reducers |
| `npm run seed` | regenerate `data/seed.json` deterministically |
| `npm run bake-ai` | run the scripted scenario's AI inputs once and cache the results |
| `npm run demo` | production build and start |

## Screens

| Route | For | Purpose |
|---|---|---|
| `/` | presenter | demo hub, sim controls, scenario picker, QR to a patient page |
| `/p/[token]` | patient (phone) | send concerns in English or Spanish, follow who is handling them |
| `/board` | nurse, technologist, radiologist, scheduler | shared concerns board, New → Assigned → In progress → Resolved |
| `/day` | lead technologist, manager | one lane per scanner: readiness, gaps, naps, wake markers |
| `/tech/[scannerId]` | technologist (tablet) | next-patient heads-up and the PowerNap card |
| `/impact` | manager, judges | Care · Cost · Carbon, scanner leaderboard, trends |
| `/about` | judges | how it works, editable assumptions, sources, limits |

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

| Job | What it does | Fallback |
|---|---|---|
| Triage | sorts a patient's message into concern categories, picks an owner role and drafts a reply | keyword classifier (EN/ES) + routing table + template reply |
| Day brief | five plain lines on the day's plan; may only veto or soften a nap, never add one | template from engine reason codes |
| Weekly summary | Care · Cost · Carbon paragraphs | template summary |

- The app runs fully with `AI_PROVIDER=mock` and no network.
- Every call has a timeout, schema validation and a deterministic fallback.
- AI never clears a safety question (implants, metal, pregnancy, contrast, kidney function, sedation). Staff record every resolution and approve every patient-facing message.
- Every number in AI-written text is checked against the input data; if one doesn't match, the text is discarded and the template is used.
- Times, kW and kWh always come from the engine, never from the model.

## Safety and honesty

- **ScanReady never controls a scanner.** "Power-save now" records a decision; in real use the technologist uses the vendor console. In this demo, power states are simulated.
- **The MRI magnet is always on.** Low-power states are "eco" or "standby"; MR safety zones are unchanged.
- **Priority is fixed:** patient care and timeliness, then staff workload, then energy. A nap never delays a patient, and the app shows the count of PowerNap-caused delays (it must be 0).
- **Honest numbers:** every figure is computed from state. Realized savings are kept separate from projections, and assumptions are editable on `/about`.

## Data statement

All data is **synthetic**. Lakeside Imaging is a fictional site, and patient and staff names are invented. No PHI, no real hospital or vendor data. Every page shows a `Simulated data` badge.

## Assumptions and sources

Scanner power profiles are illustrative defaults chosen within published ranges. They are not vendor or metered values. Electricity defaults to $0.13/kWh and grid carbon to 0.394 kg CO2/kWh (EPA). Both can be edited on `/about`.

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
- No authentication; not for use with real patient data.

## How we built it

Built with AI coding tools from a shared spec ([CLAUDE.md](CLAUDE.md)) that four parallel workstreams worked from. Decisions are in [docs/DECISIONS.md](docs/DECISIONS.md) and prompts that worked well are in [docs/BUILD_LOG.md](docs/BUILD_LOG.md).

## Team

*TBD: names and roles.*

| Workstream | Owns |
|---|---|
| A · Core and sim | contracts, store, sim clock, seed, API, demo hub |
| B · HeadsUp | patient page, board, triage, readiness |
| C · PowerNap | gap and nap engine, backfill, tech console, day board |
| D · Impact and story | metrics, impact and about pages, AI summaries, README, video |

## License

[MIT](LICENSE)
