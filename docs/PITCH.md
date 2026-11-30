# ScanReady — Pitch

**Category:** Workflow & Productivity · **Line:** *Every scanner minute should be ready for a prepared patient, or resting.*

ScanReady joins two ideas: **HeadsUp** (patients flag concerns before an MRI and see who is following up) and **PowerNap** (a copilot that recommends when a scanner can enter power-save and when it must wake). Staff record the prep plan on the appointment, and PowerNap uses that plan to time the wake-up.

## The Marcus demo

Marcus B. has a 2:10 p.m. brain MRI on MRI 2. His last MRI was hard, and he says so in the patient form.

1. **Patient form.** Marcus describes the problem. His status moves from **Received** to **Nurse reviewing** to **Plan ready**, so he always knows who is on it.
2. **Staff board.** The nurse records a comfort plan: he needs **10 extra minutes** to get settled (`extraSetupMin = 10`).
3. **Shared timeline.** PowerNap moves the scanner's wake-up from **1:35 to 1:25 p.m.** (ready at 1:45 p.m. instead of 1:55 p.m.).
4. **Technologist.** The PowerNap card shows why the recommendation changed and the estimated savings, about **9.0 kWh** for the lunch nap. Magnet is always ON — MR safety zones unchanged.

The staff-approved `extraSetupMin` on the same appointment is the only handoff between the two features. A concern becomes a wake-up time, so the scanner is ready for a prepared patient.

## Why it matters

- **Care first.** Unresolved concerns cause late starts and overruns. Catching them early protects the patient's experience and the schedule.
- **Fill, then nap.** If a slot opens up, offer it to another patient before considering power-save. Never make a patient wait for a nap.
- **Honest savings.** Figures are computed from the schedule and editable assumptions, and are estimates. Energy dollars are modest. The stronger case is carbon at no capital cost, plus fewer surprises at the scanner door.

## First-demo scope

One simulated MRI visit with three surfaces:

| Surface | Shows |
|---|---|
| Patient form | Concern entry and a status tracker (Received → Nurse reviewing → Plan ready) |
| Staff board | Concern, owner, and the recorded prep plan with `extraSetupMin` |
| PowerNap card on the shared timeline | Wake-up 1:25 p.m., the reason for the change, estimated kWh |

## Trust and limits

- All data is synthetic and the app shows a `Simulated data` badge.
- ScanReady is advisory. It never controls a scanner, and power states are simulated.
- AI sorts and routes concerns but never clears a safety question. Staff approve every resolution and patient-facing message.
- Next steps: a pilot with metered scanners, a scheduling feed from the RIS, and vendor low-power interfaces.