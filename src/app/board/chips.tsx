import { AlertOctagon, AlertTriangle, Bot, Info } from 'lucide-react';
import type { Concern, ConcernSeverity } from '@/lib/types';
import { SEVERITY_LABEL, sourceTag } from './board-model';

/** Severity: icon + label + color, never color alone (§13). */
const SEVERITY_STYLE: Record<ConcernSeverity, { icon: typeof Info; cls: string }> = {
  blocker: { icon: AlertOctagon, cls: 'bg-red-100 text-red-800 border-red-300' },
  needs_action: { icon: AlertTriangle, cls: 'bg-amber-100 text-amber-900 border-amber-300' },
  info: { icon: Info, cls: 'bg-sky-100 text-sky-900 border-sky-300' },
};

export function SeverityChip({ severity }: { severity: ConcernSeverity }) {
  const { icon: Icon, cls } = SEVERITY_STYLE[severity];
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-semibold ${cls}`}>
      <Icon className="size-3.5" aria-hidden />{SEVERITY_LABEL[severity]}
    </span>
  );
}

export function SourceChip({ source }: { source: Concern['ai']['source'] }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground" title="Who sorted this concern">
      <Bot className="size-3.5" aria-hidden />{sourceTag(source)}
    </span>
  );
}

