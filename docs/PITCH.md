# ScanReady — Pitch

**Category:** Workflow & Productivity (second fit: Clinical Care & Patient Outcomes) · **Line:** *Every scanner minute should be ready for a prepared patient, or resting.*

## In one minute

Imaging departments lose time two ways. Patient worries reach one person or nobody, so they surface at the scanner door as late starts and cancellations. And scanners sit idle at full power because nobody knows whether a gap is long enough to rest them safely.

ScanReady fixes both from one schedule. **HeadsUp** lets patients send concerns from their phone; AI sorts and routes each one, and staff close it on a shared board. **PowerNap** finds gaps long enough to put a scanner in a low-power state and wake it in time, and gives the technologist a one-tap card. The two meet in one number: extra setup time from a resolved concern moves the scanner's wake-up earlier, so it is ready for a prepared patient.

House rule: **fill the slot if you can, nap the scanner if you can't, and never make a patient wait for a nap.**

## The problem, in two numbers

- **Concerns:** 16.7% of 34,587 MRI exams had an unanticipated event, most of them about the patient (Sadigh et al., *J Am Coll Radiol* 2017).
- **Idle power:** one CT used about four times more energy sitting idle than scanning (Heye et al., *Radiology* 2020).

## The demo day at Lakeside Imaging

A full simulated day plays hands-free, or by hand with the presenter clicking each staff step. Every beat below is checked by an automated test that plays the day minute by minute.

**Elena — caught early, slot rescued (HeadsUp → fill).** At 7:40 AM Elena writes in Spanish that she has had a pacemaker since 2019 and needs an interpreter. Triage splits it in two: the implant question goes to the technologist as a blocker due by 8:30 AM, and the interpreter request to the scheduler. At 8:20 AM staff record that the device is MR-conditional at 1.5T only and rebook her on MRI 1 on Thursday, 2 h 10 min before her scan instead of at the scanner door. Her freed 3T time is offered to Priya from the standby list, who starts at 10:50 AM. The 35 minutes left over become an eco nap on MRI 2: 1.4 kWh.

**Marcus — the link (HeadsUp → PowerNap).** At 11:05 AM Marcus writes that he panicked in his last MRI. His phone shows **Received → Nurse reviewing → Plan ready**. At 11:20 AM the nurse records a comfort plan with 10 extra minutes of setup. MRI 2's lunch nap moves its wake-up from **1:35 to 1:25 PM** (ready 1:45 PM instead of 1:55 PM), and the card says why. The technologist accepts it at 12:20 PM: standby from 12:22 PM, about 9.0 kWh saved. His 2:10 PM scan starts on time, and the technologist's heads-up shows the comfort plan.

**Safety, shown not promised.**
- The ED CT is always ready and never naps.
- At 12:10 PM CT 2 could rest, but the fleet rule keeps one CT ready, and the card explains "Why not?".
- A STAT CT at 12:40 PM goes to CT 2, which is ready, while CT 1 keeps napping.
- MRI 3 is on call, so it only gets the quick-wake eco state overnight.
- `/impact` shows **0 patient delays caused by PowerNap**, and the test fails if that ever changes.

**Results at 7:05 PM (`/impact`).**
- **Saved today:** 12.2 kWh from the three daytime naps, about $1.59 and 4.8 kg CO2.
- **Rescued:** 1 slot.
- **Projected overnight:** the five tuck-in naps (288 kWh). They are kept apart from "saved" until they finish.
- **Trends tab:** a weekly summary under Care · Cost · Carbon, and concern trends. Adopting a prep tip for the most common concern ("Nervous in small spaces? Tell us before your visit…") puts it on every patient's page.

## Why it matters

- **Care first.** Concerns are sorted, owned and closed before the patient arrives, and the board is ordered by scan time. A rested scanner never makes a patient wait.
- **Fill, then nap.** A freed slot goes to a standby patient before any power-save is considered.
- **Cost and carbon, honestly.** Every number is computed from state, saved and projected never mix, and the price and CO2 factor are editable on `/about`. Published energy-cost savings are modest, roughly $900–$3,000 per MRI scanner per year, so the case is carbon at no capital cost, plus rescued slots and fewer surprises at the scanner door.
- **It speaks the field's language.** RSNA's own Imaging Sustainability Challenge was themed "Aligning Care, Cost and Sustainability"; ScanReady reports under exactly those three headings.

## How it maps to judging

| Criterion | What earns it |
|---|---|
| Innovation | coupling patient readiness to scanner power state; "fill it or nap it"; choosing nap depth from the schedule and the patient's prep plan |
| Impact | care, cost and carbon from one tool; evidence-backed, editable assumptions; vendor-neutral and advisory, so a department could adopt it |
| Usability | one tap for technologists; a phone form in plain language and Spanish; every card says why; no training |
| Execution | a full working day in simulation; a tested engine and metrics; AI that works offline and is number-checked; a read-only FHIR R4 export |

## What is real, what is simulated, what comes next

- **Real:** the scheduling engine, the routing and readiness rules, the metrics, the AI fences, and the FHIR R4 export, all running and tested.
- **Simulated:** the patients, schedule, power draw and seven days of history; power states change only in the simulation.
- **Next:** a pilot with metered scanners, a scheduling feed from the RIS, and vendor low-power interfaces.

## Trust and limits

- All data is synthetic, and every page shows a `Simulated data` badge.
- ScanReady is advisory. It never controls a scanner: "Power-save now" records a decision, and the technologist uses the vendor console. The MRI magnet is always on.
- AI sorts and routes concerns but never clears a safety question. Staff approve every resolution and every message to a patient.
- Scanner power profiles are illustrative values inside published ranges and need metering before real savings are quoted.
