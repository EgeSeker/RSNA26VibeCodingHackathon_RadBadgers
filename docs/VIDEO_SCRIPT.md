# ScanReady — Video script (draft)

Target 2:30–3:00 (confirm the limit). About 390 spoken words at a calm pace. Beats follow `CLAUDE.md` §15; every time and number below is checked by the autoplay test or was read off `/impact` after a full run.

## Before recording

- Production build (`npm run demo`), browser at **1280×720**, zoom 100%, `?present=1` on every staff view.
- Turn Wi-Fi off once to confirm the `AI_PROVIDER=mock` path, then record with the same settings.
- Hub: **A day at Lakeside** · **Autoplay** · **Reset day**. Use **Next event** to step from beat to beat (it stops at every scripted event), and **Play** at 60× where the clock should visibly move.
- Patient page in a second window at phone width (390 px), not a second tab: a hidden tab stops updating.
- Reset day again right before the final take.

## Script

| Time | Screen and action | Narration |
|---|---|---|
| 0:00 | Hub, clock at 6:00 AM | Imaging departments lose time two ways. Patient worries reach one person, or nobody, and surface at the scanner door: one study found an unanticipated event in one in six MRI exams. And scanners sit idle at full power; one CT used about four times more energy idle than scanning. |
| 0:20 | Hub title and line | ScanReady keeps every scanner minute ready for a prepared patient, or resting. |
| 0:30 | Elena's phone (Spanish) → `/board` → Next event to 8:20 → fill-or-nap card → Priya booked | At 7:40, Elena writes in Spanish: she has a pacemaker and needs an interpreter. HeadsUp splits it: the device question goes to the technologist as a blocker, the interpreter to the scheduler. Her phone shows who is on it. By 8:20 the team confirms the device is MR-conditional at 1.5 tesla only, so she is rebooked on MRI 1, caught two hours before her scan, not at the door. Her freed slot goes first to Priya on the standby list. Fill the slot if you can. |
| 1:15 | `/tech/MR-2` at 10:15, tap **Power-save now**, counter ticks | The 35 minutes left over are too short for another patient, but long enough to rest MRI 2. One tap: eco mode, awake in five minutes, the counter running. The magnet stays on. |
| 1:35 | Marcus's phone → `/board` comfort plan → `/day` lunch nap shifts | At 11:05 Marcus writes that he panicked in his last MRI. A nurse takes it and records a comfort plan: ten extra minutes. Watch the day board: MRI 2's lunch nap is now ready at 1:45 instead of 1:55, ten minutes earlier for a prepared patient. That is the link. |
| 1:55 | `/day` at 12:10 (CT 2 "Why not?"), 12:40 STAT, `/impact` delays card | Safety is built in. The ED CT never naps. At 12:10 CT 2 could rest, but one CT must stay ready, and it says why. A STAT head CT at 12:40 goes straight to CT 2 while CT 1 keeps resting. Patient delays caused by PowerNap: zero. |
| 2:15 | `/impact` at 7:05 PM, `/day` (**Resting now 5**, tuck-ins), back to `/impact`, then **Trends and summary**, click **Adopt** | By evening: 12.2 kilowatt-hours saved from daytime naps, one slot rescued, and five scanners tucked in for the night, counted only when they finish. Care, cost, carbon, in one report, with a leaderboard of scanners, never people. The top concern this week was claustrophobia; one click adds a prep tip to every patient's page. |
| 2:40 | `/about` | Everything here is simulated: the patients, the power draw, the week. ScanReady never controls a scanner; it records the decision. Energy dollars are modest. The case is carbon at no capital cost, rescued slots, and fewer surprises. Next: a pilot with metered scanners, a feed from the RIS, and vendor low-power modes. |

## Checks before export

- Every on-screen number matches the narration (12.2 kWh, 1 slot, 5 resting overnight, 0 delays, ready 1:55 → 1:45 PM on `/day`; the tech card shows the wake-up at 1:25 PM).
- The `Simulated data` badge is visible on each screen shown.
- No real names, no real hospital, no vendor mode names.
- Length under the limit; captions on if the platform allows.
