# Demo media

Screenshots, a 60-second GIF and a narrated video draft of the scripted demo day ("A day at Lakeside", [docs/VIDEO_SCRIPT.md](../VIDEO_SCRIPT.md)). Everything shown is **simulated**: a fictional site, invented patients and staff, simulated power states. Every number on screen was computed by the app from that day; nothing was edited into a screenshot.

| File | What |
|---|---|
| `marcus-flow.gif` | 61 s, 640×400. Marcus's heads-up at 11:05 AM → concerns board → day board before the plan (ready 1:55 PM) → comfort plan → day board after (ready 1:45 PM) → his phone → the standby card at 12:23 PM. A `Simulated data` tag sits in the caption strip of every frame |
| `demo-video-draft.webm` | 2:52 narrated **draft** (VP9 + Opus, with a seek index). Synthetic voice; the opening card says so. Follows the script beat by beat |
| `demo-video-draft.vtt` | WebVTT captions: the narration, timed to the draft |
| `NN-*.png` | one screenshot per beat, listed below |

## Screenshots

Staff views are 1280×720 with `?present=1`; patient pages are 390×844 (phone emulation). Times are sim time on Tue Dec 1, 2026.

| File | Sim time | Screen |
|---|---|---|
| `01-hub-0600` | 6:00 AM | hub before the day starts |
| `02-hub-0630-day-brief` | 6:30 AM | hub with the day brief (template) |
| `03-phone-elena-0741-es` | 7:41 AM | Elena's phone, Spanish: one message split into implant and interpreter |
| `04-board-0741-elena-triaged` | 7:41 AM | concerns board: implant blocker for the technologist, due 8:30 AM; yesterday's resolutions are marked "yesterday" |
| `04b-day-0741-elena-blocked` | 7:41 AM | day board: Elena's slot hatched, "becomes a 45-min gap if not cleared by 8:30 AM" |
| `05-phone-elena-0802-es` | 8:02 AM | Elena's phone: "Tecnólogo revisando" |
| `06-board-0820-fill-or-nap` | 8:20 AM | Elena rescheduled; fill-or-nap card offering Priya N., start 10:40 AM |
| `06b-board-0826-fill-or-nap-before-offer` | 8:26 AM | the same card just before the scheduler offers it: start 10:50 AM. Priya needs 130 min notice, so each minute that passes moves her earliest arrival; the video uses this one |
| `07-board-0826-slot-rescued` | 8:26 AM | slot rescued: Priya N. at 10:50 AM |
| `08a-tech-mr2-1015-eco-offered` | 10:15 AM | MRI 2 eco card offered (interactive pass, before the tap) |
| `08-tech-mr2-1016-eco` | 10:16 AM | MRI 2 in eco, wake-up 10:30, ready 10:35 AM |
| `09-tech-mr2-1025-eco-counter` | 10:25 AM | "Saved so far" counting |
| `10-phone-marcus-1106` | 11:06 AM | Marcus's phone: "I panicked in my last MRI." |
| `11-board-1106-marcus-to-nurse` | 11:06 AM | concerns board: routed to the nurse |
| `12-day-1119-lunch-nap-ready-155` | 11:19 AM | day board before the comfort plan: lunch nap ready 1:55 PM |
| `13-board-1120-comfort-plan` | 11:20 AM | comfort plan resolved, +10 min setup |
| `14-day-1120-lunch-nap-ready-145` | 11:20 AM | day board after: ready 1:45 PM, "10 min earlier" |
| `15-phone-marcus-1120` | 11:20 AM | Marcus's phone: plan ready, staff-approved reply |
| `16-day-1210-ct2-why-not` | 12:10 PM | day board: CT 1 resting, CT 2's refused gap (shield marker) |
| `17-tech-ct2-1210-why-not` | 12:10 PM | CT 2 console: "Fleet rule: at least one CT scanner stays ready during opening hours." |
| `18a-tech-mr2-1220-standby-offered` | 12:20 PM | MRI 2 lunch card offered (interactive pass, before the tap) |
| `18-tech-mr2-1223-standby` | 12:23 PM | MRI 2 in standby, wake-up 1:25, ready 1:45 PM; comfort plan on the checklist |
| `19-day-1241-stat-ct2` | 12:41 PM | STAT head CT running on CT 2; CT 1 still resting |
| `20-impact-1241-zero-delays` | 12:41 PM | /impact mid-day: 0 patient delays caused by PowerNap |
| `21-tech-mr2-1410-heads-up` | 2:10 PM | Marcus scanning on time; last power-save saved 9.03 kWh |
| `22-impact-1905-today-week` | 7:05 PM | /impact: 12.2 kWh saved today, 1 slot rescued, 288.3 kWh still projected |
| `23-impact-1905-trends` | 7:05 PM | Trends and summary tab |
| `24-impact-1905-trends-adopted` | 7:05 PM | the claustrophobia prep tip adopted |
| `25-phone-marcus-1905-prep-tip` | 7:05 PM | the adopted tip on a patient's page (Marcus, English) |
| `26-about` | 7:05 PM | /about |

## How they were made

No dependency was added to the repo. The generator scripts are one-off build tools kept outside it; these are the steps they follow.

1. `npm run build`, then `next start -p 3400` with `AI_PROVIDER=mock` and no network.
2. Headless Chrome (`--headless=new`, device scale 1) driven over the DevTools protocol with Node 24's built-in `WebSocket` and `fetch`.
3. The day is played through `POST /api/actions`: `sim.reset` with `scenario: 'a-day-at-lakeside', mode: 'autoplay'`, then `sim.jump` with `to` until the clock reaches each beat (a jump stops at every scripted event and fires it). The two "offered" cards (`08a`, `18a`), the fill-or-nap card just before the offer (`06b`) and the 10:15 AM day board in the video come from a second pass in `interactive` mode, where the staff beats before them were sent through `/api/actions` with the scenario file's own actions, and **Power-save now** was then clicked in the real tech console.
4. Each staff view was checked in the page: no page scroll at 1280×720, the `Simulated data` badge present, no console errors. Board columns scroll on their own, so for `04` and `11` the column was scrolled until the beat's card shows whole.
5. GIF: frames composed on a canvas in headless Chrome from the screenshots (crops, highlight boxes, a caption strip under the picture with a `Simulated data` tag on every frame), sampled at 10 fps, and encoded by a small GIF89a encoder (median-cut palette per frame, LZW, only the changed rectangle per frame). It was decoded back with Chrome's `ImageDecoder` to check the frame count, length and loop.
6. Video: each sentence of the script's narration was synthesized to WAV with Windows `System.Speech` (Microsoft Zira Desktop, rate 0), silences trimmed. A canvas page draws each sentence's screenshots with slow pans, crossfades, highlight boxes and a lower third with the beat's key number, plays the WAVs through Web Audio, and records `canvas.captureStream()` plus a `MediaStreamDestination` with `MediaRecorder` (WebM, VP9 + Opus). MediaRecorder leaves the duration and the seek index out of the WebM, so both are added afterwards without re-encoding: a `Duration` element, then a rewrite with known cluster sizes, a `SeekHead` and `Cues` (one cue per video keyframe). The `.vtt` holds the narration with the times used.
7. For the voice only, some words are respelled ("M R" for MR, "C T", "E D", "R I S", "Scan Ready", "Heads Up", "Power Nap"); captions keep the script's spelling.
8. The time chip on a GIF caption or a video lower third is the sim time of the screen under it.

On `/day` the "Why not?" sentence is a hover tooltip, which a screenshot cannot show. In the video it is drawn as a callout, word for word the refusal the tech console shows for the same gap (`17`).

## Limits of the draft

- Synthetic voice and still screenshots with pans, not a screen recording of the live app. The final video should be recorded from the running app as described in [docs/VIDEO_SCRIPT.md](../VIDEO_SCRIPT.md).
- The screenshots show the build on branch `ege/demo-media`. Regenerate them after UI changes.
- Prep tips are written by staff in English, and Elena's Spanish page shows an adopted tip untranslated, so `25` shows it on Marcus's English page. A Spanish version of each tip is an open app gap.
