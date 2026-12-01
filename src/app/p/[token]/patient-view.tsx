'use client';
/**
 * Patient page (CLAUDE.md §4, §8.1): mobile first at 390 px, one column, no login.
 * Exam and time, EN/ES toggle, concern chips plus free text (≤ 600 chars), the
 * required notices, a Received → <Role> reviewing → Plan ready tracker per concern,
 * the staff-approved reply, adopted prep tips, and one-tap feedback after the visit.
 *
 * Only staff-approved text (`concern.reply`) is shown as a reply. The triage draft is
 * never shown to the patient (rule 5). Patient text renders as plain text only.
 */
import { AlertTriangle, CalendarClock, Check, CheckCircle2, Circle, Info, Phone, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useAppState } from '@/hooks/use-app-state';
import { APP_NAME, DEMO_TZ, FREE_TEXT_MAX, STAFF } from '@/lib/config';
import { fmtTime } from '@/lib/format';
import type { AppState, Concern, ConcernCategory, Patient } from '@/lib/types';
import {
  CHIP_LABELS, INTAKE_CHIPS, T, TRACKER_STEPS, fmtVisitDay, statusLine, submissionsFor, trackerStep, uiLang,
  visitSlot, type Submission, type UiLang,
} from './patient-model';

export function PatientView({ token }: { token: string }) {
  const { state, dispatch } = useAppState();
  const [chosenLang, setChosenLang] = useState<UiLang | null>(null);
  const patient = state?.patients.find((p) => p.token === token);
  const lang: UiLang = chosenLang ?? uiLang(patient?.language);
  const t = T[lang];

  // Record that the link was opened (readiness: no_response → ready), once per token.
  const opened = useRef<string | null>(null);
  const patientId = patient?.id;
  useEffect(() => {
    if (!patientId || opened.current === token) return;
    opened.current = token;
    void dispatch({ type: 'patient.open', token }, 'patient');
  }, [patientId, token, dispatch]);

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 px-4 py-4 text-base" lang={lang}>
      <header className="flex items-center justify-between gap-2">
        <div>
          <p className="text-lg font-semibold leading-tight">{APP_NAME}</p>
          <p className="text-sm text-muted-foreground">{t.site}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="h-7 px-2 text-sm">{t.simulated}</Badge>
          <LangToggle lang={lang} onChange={setChosenLang} label={t.language} />
        </div>
      </header>

      <Notices lang={lang} />

      {!state ? (
        <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>
      ) : !patient ? (
        <p className="rounded-lg border p-4">{t.notFound}</p>
      ) : (
        <PatientBody state={state} patient={patient} token={token} lang={lang} dispatch={dispatch} />
      )}
    </main>
  );
}

type Dispatch = ReturnType<typeof useAppState>['dispatch'];

function PatientBody({ state, patient, token, lang, dispatch }: {
  state: AppState; patient: Patient; token: string; lang: UiLang; dispatch: Dispatch;
}) {
  const t = T[lang];
  const slot = visitSlot(state, patient.id);
  const submissions = submissionsFor(state, patient.id);
  const emergency = state.concerns.some((c) => c.patientId === patient.id && c.emergency && c.status !== 'resolved');
  const visitDone = slot?.status === 'completed';

  return (
    <>
      {emergency && (
        <p role="alert" className="flex items-center gap-2 rounded-lg border-2 border-red-600 bg-red-50 p-3 font-semibold text-red-800">
          <Phone className="size-5 shrink-0" aria-hidden /> {t.emergencyNow}
        </p>
      )}

      <section className="rounded-xl border bg-card p-4" aria-label={t.yourScan}>
        <p className="text-sm text-muted-foreground">{patient.displayName} · {t.yourScan}</p>
        {slot ? (
          <>
            <p className="text-xl font-semibold">{slot.exam?.name ?? 'Imaging exam'}</p>
            <p className="mt-1 flex items-center gap-2 text-lg">
              <CalendarClock className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <span>{fmtVisitDay(slot.start, lang, DEMO_TZ)} {t.at} <span className="font-semibold">{fmtTime(slot.start)}</span></span>
            </p>
          </>
        ) : <p>{t.noVisit}</p>}
      </section>

      {state.prepTips.length > 0 && (
        <section className="rounded-xl border border-sky-200 bg-sky-50 p-4">
          <h2 className="flex items-center gap-2 font-semibold"><Info className="size-5" aria-hidden />{t.goodToKnow}</h2>
          <ul className="mt-2 list-disc space-y-1 pl-6">
            {state.prepTips.map((tip) => <li key={tip}>{tip}</li>)}
          </ul>
        </section>
      )}

      {submissions.length > 0 && (
        <section aria-label={t.yourMessages} className="space-y-3">
          <h2 className="text-lg font-semibold">{t.yourMessages}</h2>
          {submissions.map((s) => (
            <SubmissionCard key={s.id} submission={s} lang={lang} visitDone={visitDone} dispatch={dispatch} />
          ))}
        </section>
      )}

      {slot && !visitDone && <IntakeForm token={token} lang={lang} dispatch={dispatch} />}
    </>
  );
}

function Notices({ lang }: { lang: UiLang }) {
  const t = T[lang];
  return (
    <div className="space-y-2 text-sm">
      <p className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 font-medium text-red-900">
        <Phone className="mt-0.5 size-4 shrink-0" aria-hidden />{t.emergencyNotice}
      </p>
      <p className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{t.demoNotice}
      </p>
    </div>
  );
}

function LangToggle({ lang, onChange, label }: { lang: UiLang; onChange: (l: UiLang) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex overflow-hidden rounded-lg border">
      {(['en', 'es'] as const).map((l) => (
        <button
          key={l} type="button" onClick={() => onChange(l)} aria-pressed={lang === l}
          className={`h-11 min-w-11 px-3 text-sm font-semibold ${lang === l ? 'bg-primary text-primary-foreground' : 'bg-background'}`}
        >
          {l === 'en' ? 'EN' : 'ES'}
        </button>
      ))}
    </div>
  );
}

function IntakeForm({ token, lang, dispatch }: { token: string; lang: UiLang; dispatch: Dispatch }) {
  const t = T[lang];
  const [chips, setChips] = useState<ConcernCategory[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const toggle = (c: ConcernCategory) => setChips((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const empty = chips.length === 0 && !text.trim();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (empty) { setNotice({ ok: false, msg: t.pickOne }); return; }
    setBusy(true);
    const r = await dispatch({ type: 'concern.submit', token, chips, text: text.slice(0, FREE_TEXT_MAX), language: lang }, 'patient');
    setBusy(false);
    if (r.ok) { setChips([]); setText(''); setNotice({ ok: true, msg: t.sent }); }
    else setNotice({ ok: false, msg: t.sendError });
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border bg-card p-4">
      <h2 className="text-lg font-semibold">{t.askTitle}</h2>
      <p className="text-sm text-muted-foreground">{t.askHelp}</p>
      <div className="flex flex-wrap gap-2">
        {INTAKE_CHIPS.map((c) => {
          const on = chips.includes(c);
          return (
            <button
              key={c} type="button" onClick={() => toggle(c)} aria-pressed={on}
              className={`flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-2 text-left text-sm font-medium ${on ? 'border-primary bg-primary text-primary-foreground' : 'bg-background'}`}
            >
              {on && <Check className="size-4 shrink-0" aria-hidden />}{CHIP_LABELS[lang][c]}
            </button>
          );
        })}
      </div>
      <label className="block text-sm font-medium" htmlFor="concern-text">{t.messageLabel}</label>
      <Textarea
        id="concern-text" value={text} maxLength={FREE_TEXT_MAX} rows={4} className="text-base"
        placeholder={t.messagePlaceholder}
        onChange={(e) => setText(e.target.value.slice(0, FREE_TEXT_MAX))}
      />
      <p className="text-right text-sm tabular-nums text-muted-foreground" aria-live="polite">
        {text.length} / {FREE_TEXT_MAX} {t.chars}
      </p>
      <Button type="submit" disabled={busy} className="h-12 w-full text-base">{busy ? t.sending : t.send}</Button>
      {notice && (
        <p role="status" className={`text-sm font-medium ${notice.ok ? 'text-green-800' : 'text-red-800'}`}>{notice.msg}</p>
      )}
    </form>
  );
}

function SubmissionCard({ submission, lang, visitDone, dispatch }: {
  submission: Submission; lang: UiLang; visitDone: boolean; dispatch: Dispatch;
}) {
  const t = T[lang];
  return (
    <article className="space-y-3 rounded-xl border bg-card p-4">
      <div>
        <p className="text-sm text-muted-foreground">{t.youWrote} · {fmtTime(submission.createdAt)}</p>
        <p className="whitespace-pre-wrap break-words">{submission.rawText}</p>
      </div>
      {submission.concerns.map((c) => (
        <ConcernTracker key={c.id} concern={c} lang={lang} visitDone={visitDone} dispatch={dispatch} />
      ))}
    </article>
  );
}

function ConcernTracker({ concern: c, lang, visitDone, dispatch }: {
  concern: Concern; lang: UiLang; visitDone: boolean; dispatch: Dispatch;
}) {
  const t = T[lang];
  const step = trackerStep(c);
  const current = TRACKER_STEPS.indexOf(step);
  const labels = [t.stepReceived, t.stepReviewing(c.ownerRole), t.stepPlan];
  return (
    <div className="space-y-2 border-t pt-3">
      <p className="text-sm font-semibold">{CHIP_LABELS[lang][c.category]}</p>
      <ol className="grid grid-cols-3 gap-1" aria-label={labels.join(' → ')}>
        {labels.map((label, i) => {
          const done = i < current || step === 'plan_ready';
          const active = i === current && step !== 'plan_ready';
          const Icon = done ? CheckCircle2 : Circle;
          const tone = done ? 'border-green-600 bg-green-50 text-green-900'
            : active ? 'border-sky-600 bg-sky-50 text-sky-900 font-semibold' : 'border-muted text-muted-foreground';
          return (
            <li key={label} aria-current={active ? 'step' : undefined}
              className={`flex min-h-11 items-center gap-1.5 rounded-lg border px-2 py-1 text-sm leading-tight ${tone}`}>
              <Icon className={`size-4 shrink-0 ${active ? 'fill-sky-600' : ''}`} aria-hidden />
              <span>{label}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-sm">{statusLine(c, lang)}</p>
      {c.reply && (
        <blockquote className="rounded-lg border-l-4 border-green-600 bg-green-50 p-3">
          <p className="text-sm font-medium text-green-900">{t.replyFrom(c.reply.approvedBy, STAFF.find((x) => x.name === c.reply?.approvedBy)?.role ?? c.ownerRole)}</p>
          <p className="whitespace-pre-wrap break-words">{c.reply.text}</p>
        </blockquote>
      )}
      {visitDone && step === 'plan_ready' && <Feedback concern={c} lang={lang} dispatch={dispatch} />}
    </div>
  );
}

function Feedback({ concern: c, lang, dispatch }: { concern: Concern; lang: UiLang; dispatch: Dispatch }) {
  const t = T[lang];
  if (c.feedback) return <p className="text-sm text-muted-foreground">{t.thanks}</p>;
  const send = (helpful: boolean) => void dispatch({ type: 'concern.feedback', concernId: c.id, helpful }, 'patient');
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm">{t.feedbackAsk}</span>
      <Button variant="outline" className="h-11 px-4" onClick={() => send(true)}><ThumbsUp aria-hidden />{t.yes}</Button>
      <Button variant="outline" className="h-11 px-4" onClick={() => send(false)}><ThumbsDown aria-hidden />{t.no}</Button>
    </div>
  );
}
