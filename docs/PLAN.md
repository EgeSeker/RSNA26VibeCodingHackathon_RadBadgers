# ScanReady — Build Plan

Companion to `CLAUDE.md` (the spec). This file is the schedule and working agreement. Pitch: `docs/PITCH.md`. Task split: `docs/TASKS.md`.

## Goal

A working simulated day at Lakeside Imaging that plays end to end, centered on the Marcus demo: a patient concern becomes a nurse-approved `extraSetupMin`, which moves the PowerNap wake-up from 1:35 to 1:25 p.m. Submit a video, repo and optional live demo by **Wed Dec 2, 11:30 AM CT** (hard deadline 12:00 PM).

## Working agreement

- Each person owns their folders (`TASKS.md`). Cross-folder needs go through the shared contracts.
- Contracts (`src/lib/types.ts`, `actions.ts`, `config.ts`) change additively only. Tell the team first.
- Build against `data/seed.json` and `AI_PROVIDER=mock`. Never wait on someone else's finished feature.
- One branch per person, small merges, rebase on `main` often. `main` stays demoable. Run `npm run check` before each commit.
- Stuck for 20 minutes? Stub it behind the same contract, add a line to `docs/DECISIONS.md`, move on.
- Cut order if behind at Tue 12:00 PM: what-if → power trace → STAT routing → trend text → tuck-in.

## Timeline (CT)

| Milestone | When | Outcome | Tag |
|---|---|---|---|
| Kickoff | Mon 9:00 AM | Ask open questions (`CLAUDE.md` §18). Together, write the contracts and a tiny seed (30 min) | |
| M0 | Mon by 12:00 PM | Walking skeleton: store, dispatch, clock, `/api/state`, `/day` read-only | `demo-safe-0` |
| M1 | Mon 1:00–5:00 PM | Intake, triage (mock), board, engine with golden tests, tech card, `/day` | `demo-safe-1` |
| M2 | Tue by 12:00 PM | Link rules, `/impact` counters, scenario autoplays hands-free | `demo-safe-2` |
| M3 | Tue 1:00–5:00 PM | P1 features, polish at 1280×720 and 390 px, README draft. Feature freeze 5:00 PM. Record video that evening | `demo-safe-3` |
| M4 | Wed 10:00–11:30 AM | Bug fixes only, final video and README, submit | |

## Mentor office hours to book (Mon/Tue)

1. An MR technologist or physicist: wake times and low-power states.
2. A nurse or MR safety lead: concern categories and routing table.

## Definition of done

Works in autoplay and by hand · survives `sim.reset` · `npm run check` green · no console errors · looks right at 1280×720 (patient page at 390 px) · no real data · every recommendation has "Why?".

## Demo-day checklist

- Production build (`npm run demo`) on one Node server.
- `AI_PROVIDER=mock` path verified with Wi-Fi off.
- Backup video on a second device. Browser zoom set. `sim.reset` right before presenting.