'use client';
/**
 * One concern, opened from a board card: what the patient wrote, the triage result,
 * and the staff actions in order: take or route, start, approve the reply, resolve.
 *
 * Rule 5: triage sorts, routes and drafts. A staff member approves every reply and
 * records every resolution. The resolve form saves `extraSetupMin` (0–20), the
 * hand-off to PowerNap (L2): it moves the next scanner's wake-up earlier.
 */
import { AlertOctagon, ArrowRightLeft, Moon, Send, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { useAppState } from '@/hooks/use-app-state';
import { EXTRA_SETUP_OPTIONS, FREE_TEXT_MAX, STAFF_BY_ROLE } from '@/lib/config';
import { fmtTime } from '@/lib/format';
import { RESOLUTION_OUTCOMES, ROLES, type AppState, type Concern, type ResolutionOutcome, type Role } from '@/lib/types';
import {
  CATEGORY_LABEL, OUTCOME_LABEL, ROLE_LABEL, SAFETY_CATEGORIES, countdownText, freesSlot, slotTimeText, stampText,
} from './board-model';
import { SeverityChip, SourceChip } from './chips';

type Dispatch = ReturnType<typeof useAppState>['dispatch'];

/** Default outcome for the resolve form: comfort and prep plans → plan in place. */
function defaultOutcome(c: Concern): ResolutionOutcome {
  if (c.category === 'prep_instructions' || c.category === 'logistics' || c.category === 'language_interpreter') return 'info_given';
  return 'plan_in_place';
}

function nearestExtraSetup(min: number | undefined): number {
  const v = min ?? 0;
  return EXTRA_SETUP_OPTIONS.reduce((best, o) => (Math.abs(o - v) < Math.abs(best - v) ? o : best), 0);
}

export function ConcernDialog({ concern: c, state, role, dispatch, onClose }: {
  concern: Concern; state: AppState; role: Role; dispatch: Dispatch; onClose: () => void;
}) {
  const me = STAFF_BY_ROLE[role];
  const now = state.clock.now;
  const slot = state.slots.find((s) => s.id === c.slotId);
  const scanner = slot && state.scanners.find((s) => s.id === slot.scannerId);
  const patient = state.patients.find((p) => p.id === c.patientId);
  const open = c.status !== 'resolved';

  const [reply, setReply] = useState(c.reply?.text ?? c.ai.replyDraft);
  const [outcome, setOutcome] = useState<ResolutionOutcome>(defaultOutcome(c));
  const [note, setNote] = useState('');
  const [extra, setExtra] = useState<number>(nearestExtraSetup(c.ai.extraSetupMinEstimate));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function act(fn: () => ReturnType<Dispatch>, closeAfter = false) {
    setBusy(true); setErr(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setErr(r.error ?? 'That did not work.');
    else if (closeAfter) onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[96vh] overflow-y-auto text-sm sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 text-lg">
            <SeverityChip severity={c.severity} />{CATEGORY_LABEL[c.category]}
            <span className="font-normal text-muted-foreground">· {patient?.displayName}</span>
            <SourceChip source={c.ai.source} />
          </DialogTitle>
          <DialogDescription className="text-sm">
            {slot ? <>{slot.exam?.name} on {scanner?.name ?? slot.scannerId} at {slotTimeText(slot.start, now)}{slot.status !== 'scheduled' ? ` (${slot.status})` : ''}</> : 'No slot'}
            {' · '}Owner: {ROLE_LABEL[c.ownerRole]}{c.assignee ? ` (${c.assignee})` : ', unassigned'}
            {open && <> · Resolve by {fmtTime(c.resolveBy)} ({countdownText(c.resolveBy, now)})</>}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 md:grid-cols-2">
          {/* Left: what came in, owner, reply */}
          <div className="space-y-3">
            <section>
              <h3 className="font-semibold">Patient wrote</h3>
              <p className="mt-1 whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2">{c.rawText}</p>
              {c.englishText && c.englishText !== c.rawText && (
                <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">English: {c.englishText}</p>
              )}
            </section>
            <section>
              <h3 className="font-semibold">Triage</h3>
              <p className="mt-1">{c.ai.summary}</p>
              {c.ai.suggestedActions.length > 0 && (
                <ul className="mt-1 list-disc pl-5">{c.ai.suggestedActions.map((a) => <li key={a}>{a}</li>)}</ul>
              )}
              {c.ai.redFlags.length > 0 && (
                <p className="mt-1 flex items-start gap-1 font-medium text-red-800">
                  <AlertOctagon className="mt-0.5 size-4 shrink-0" aria-hidden />Red flags: {c.ai.redFlags.join('; ')}
                </p>
              )}
              {SAFETY_CATEGORIES.includes(c.category) && (
                <p className="mt-2 flex items-start gap-1 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-950">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  Safety question. Rules and AI only sort and draft. A staff member decides and records the outcome.
                </p>
              )}
            </section>
            {open && (
              <section className="space-y-2">
                <h3 className="font-semibold">Owner</h3>
                <div className="flex flex-wrap items-center gap-2">
                  {c.assignee !== me.name && (
                    <Button disabled={busy} className="h-9 px-3 text-sm"
                      onClick={() => act(() => dispatch({ type: 'concern.assign', concernId: c.id, assignee: me.name }, me.name))}>
                      Take it as {me.name}
                    </Button>
                  )}
                  {c.status !== 'in_progress' && (
                    <Button variant="outline" disabled={busy} className="h-9 px-3 text-sm"
                      onClick={() => act(() => dispatch({ type: 'concern.start', concernId: c.id }, me.name))}>
                      Start
                    </Button>
                  )}
                  {c.status !== 'escalated' && (
                    <Button variant="ghost" disabled={busy} className="h-9 px-3 text-sm text-red-800"
                      onClick={() => act(() => dispatch({ type: 'concern.escalate', concernId: c.id, reason: `Escalated by ${me.name}` }, me.name))}>
                      Escalate
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Route to role">
                  <ArrowRightLeft className="size-4 text-muted-foreground" aria-hidden />
                  <span className="text-muted-foreground">Route to</span>
                  {ROLES.filter((r) => r !== c.ownerRole).map((r) => (
                    <Button key={r} size="sm" variant="outline" disabled={busy} className="h-8 px-2.5 text-sm"
                      onClick={() => act(() => dispatch({ type: 'concern.assign', concernId: c.id, ownerRole: r }, me.name))}>
                      {ROLE_LABEL[r]}
                    </Button>
                  ))}
                </div>
              </section>
            )}
            <section className="space-y-1.5">
              <h3 className="font-semibold">Reply to the patient {c.language === 'es' ? '(Spanish)' : ''}</h3>
              {c.reply && (
                <p className="text-green-800">Sent {stampText(c.reply.at, now)} (approved by {c.reply.approvedBy}). You can edit and send again.</p>
              )}
              <Textarea value={reply} maxLength={FREE_TEXT_MAX} rows={2} className="text-sm"
                onChange={(e) => setReply(e.target.value)} aria-label="Reply text" />
              <p className="text-muted-foreground">Draft from {c.ai.source === 'fallback' ? 'offline rules' : 'AI'}. Plain words, no advice, no promise of clearance.</p>
              <Button variant="outline" disabled={busy || !reply.trim()} className="h-9 px-3 text-sm"
                onClick={() => act(() => dispatch({ type: 'concern.reply', concernId: c.id, text: reply.trim(), approvedBy: me.name }, me.name))}>
                <Send aria-hidden />Approve and send as {me.name}
              </Button>
            </section>

          </div>

          {/* Right: resolve */}
          <div className="space-y-3">
            {open ? (
              <section className="space-y-2 rounded-lg border p-3">
                <h3 className="font-semibold">Resolve</h3>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Outcome">
                  {RESOLUTION_OUTCOMES.map((o) => (
                    <Button key={o} size="sm" role="radio" aria-checked={o === outcome}
                      variant={o === outcome ? 'default' : 'outline'} className="h-8 px-2.5 text-sm" onClick={() => setOutcome(o)}>
                      {OUTCOME_LABEL[o]}
                    </Button>
                  ))}
                </div>
                {freesSlot(outcome) && (
                  <p className="text-amber-900">Frees this slot. A fill-or-nap card opens: offer it to a standby patient first.</p>
                )}
                <label className="block">
                  <span className="font-medium">Note</span>
                  <Textarea value={note} maxLength={FREE_TEXT_MAX} rows={2} className="mt-1 text-sm"
                    placeholder="What was decided, for the technologist" onChange={(e) => setNote(e.target.value)} />
                </label>
                <div>
                  <span className="font-medium">Extra setup time</span>
                  <div className="mt-1 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Extra setup minutes">
                    {EXTRA_SETUP_OPTIONS.map((m) => (
                      <Button key={m} size="sm" role="radio" aria-checked={m === extra}
                        variant={m === extra ? 'default' : 'outline'} className="h-8 min-w-12 px-2.5 text-sm tabular-nums" onClick={() => setExtra(m)}>
                        {m === 0 ? 'None' : `+${m} min`}
                      </Button>
                    ))}
                  </div>
                  <p className="mt-1 flex items-start gap-1 text-indigo-900">
                    <Moon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    Makes the scanner ready earlier for this patient, so a planned power-save wakes earlier.
                    {c.ai.extraSetupMinEstimate ? ` Triage estimate: +${c.ai.extraSetupMinEstimate} min.` : ''}
                  </p>
                </div>
                <Button disabled={busy} className="h-10 w-full text-sm"
                  onClick={() => act(() => dispatch({
                    type: 'concern.resolve', concernId: c.id, outcome, note: note.trim(), extraSetupMin: extra, by: me.name,
                  }, me.name), true)}>
                  Resolve as {me.name}: {OUTCOME_LABEL[outcome]}{extra ? `, +${extra} min setup` : ''}
                </Button>
              </section>
            ) : c.resolution && (
              <section className="space-y-1 rounded-lg border border-green-300 bg-green-50 p-3">
                <h3 className="font-semibold text-green-900">Resolved: {OUTCOME_LABEL[c.resolution.outcome]}</h3>
                <p>By {c.resolution.by} · {stampText(c.resolution.at, now)}</p>
                {c.resolution.note && <p className="whitespace-pre-wrap break-words">{c.resolution.note}</p>}
                <p className="font-medium text-indigo-900">Extra setup: {c.resolution.extraSetupMin ? `+${c.resolution.extraSetupMin} min` : 'none'}</p>
              </section>
            )}
            {err && <p role="alert" className="font-medium text-red-800">{err}</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
