/**
 * Slot readiness as icon + label + color (CLAUDE.md §13: status never by color alone).
 * Labels come from READINESS_LABEL in src/engine/readiness.ts (workstream B).
 */
import { CircleAlert, CircleCheck, CircleHelp, Clock, OctagonX, type LucideIcon } from 'lucide-react';
import { READINESS_LABEL } from '@/engine/readiness';
import { cn } from '@/lib/utils';
import type { Readiness } from '@/lib/types';

export interface ReadinessStyle {
  label: string;
  icon: LucideIcon;
  /** Badge colors: text, background, border. */
  badge: string;
  /** Bar colors on /day. */
  bar: string;
}

export const READINESS_STYLE: Record<Readiness, ReadinessStyle> = {
  ready: {
    label: READINESS_LABEL.ready, icon: CircleCheck,
    badge: 'text-emerald-800 bg-emerald-50 border-emerald-300',
    bar: 'bg-emerald-100 border-emerald-500 text-emerald-900',
  },
  attention: {
    label: READINESS_LABEL.attention, icon: CircleAlert,
    badge: 'text-amber-900 bg-amber-50 border-amber-400',
    bar: 'bg-amber-100 border-amber-500 text-amber-950',
  },
  blocked: {
    label: READINESS_LABEL.blocked, icon: OctagonX,
    badge: 'text-red-800 bg-red-50 border-red-300',
    bar: 'bg-red-100 border-red-600 text-red-900',
  },
  overdue: {
    label: READINESS_LABEL.overdue, icon: Clock,
    badge: 'text-red-800 bg-red-50 border-red-400',
    bar: 'bg-red-200 border-red-700 text-red-950',
  },
  no_response: {
    label: READINESS_LABEL.no_response, icon: CircleHelp,
    badge: 'text-slate-700 bg-slate-100 border-slate-300',
    bar: 'bg-slate-100 border-slate-400 text-slate-800',
  },
};

export function ReadinessBadge({ readiness, className, size = 'md' }: {
  readiness: Readiness; className?: string; size?: 'md' | 'lg';
}) {
  const s = READINESS_STYLE[readiness];
  const Icon = s.icon;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border font-medium whitespace-nowrap',
        size === 'lg' ? 'px-3 py-1 text-base' : 'px-2 py-0.5 text-sm',
        s.badge, className,
      )}
    >
      <Icon className={size === 'lg' ? 'size-5' : 'size-4'} aria-hidden />
      {s.label}
    </span>
  );
}
