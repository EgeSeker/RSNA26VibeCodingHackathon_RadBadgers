'use client';
/**
 * Global header for staff views (CLAUDE.md §4): back to the hub, app name and page title,
 * role switcher (no login), sim clock and the `Simulated data` badge. Presenter mode
 * (`?present=1`) scales the page through the root font size, like the hub.
 *
 * The role is controlled by the page (`?role=` → local state, same as /board):
 *
 *   const [role, setRole] = useState(initialRole);
 *   <Header title="Day board" state={state} error={error} role={role} onRoleChange={setRole} present={present} />
 */
import { ArrowLeft, Clock } from 'lucide-react';
import Link from 'next/link';
import { PRESENT_ROOT_FONT_SIZE } from '@/app/_hub/hub-model';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { APP_NAME, STAFF_BY_ROLE } from '@/lib/config';
import { fmtDay, fmtTime } from '@/lib/format';
import { ROLES, type AppState, type Role } from '@/lib/types';
import { ROLE_LABEL } from './role';

export function Header({
  title, subtitle, state, error, role, onRoleChange, present = false, children,
}: {
  title: string;
  subtitle?: string;
  state: AppState | null;
  error?: string;
  role: Role;
  onRoleChange: (role: Role) => void;
  present?: boolean;
  /** Extra controls between the role switcher and the clock (e.g. scanner tabs). */
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-background px-4 py-2">
      {present && <style>{`html { font-size: ${PRESENT_ROOT_FONT_SIZE}; }`}</style>}
      <Link
        href={present ? '/?present=1' : '/'}
        className="flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label="Back to the demo hub"
      >
        <ArrowLeft className="size-5" aria-hidden />
      </Link>
      <div className="leading-tight">
        <p className="text-base font-semibold">{APP_NAME} · {title}</p>
        {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>

      <div role="group" aria-label="Acting as" className="flex items-center gap-1">
        <span className="mr-1 text-sm text-muted-foreground">Acting as</span>
        {ROLES.map((r) => (
          <Button
            key={r} size="sm" variant={r === role ? 'default' : 'outline'} aria-pressed={r === role}
            className="h-9 px-2.5 text-sm" onClick={() => onRoleChange(r)}
          >
            {ROLE_LABEL[r]}
          </Button>
        ))}
        <span className="ml-1 text-sm font-medium">{STAFF_BY_ROLE[role].name}</span>
      </div>

      {children}

      <div className="ml-auto flex items-center gap-3">
        {error && <span role="alert" className="text-sm text-red-700">Reconnecting…</span>}
        {state ? (
          <span className="flex items-center gap-1.5 text-base font-semibold tabular-nums" aria-label="Sim clock">
            <Clock className="size-4 text-muted-foreground" aria-hidden />
            {fmtDay(state.clock.now)} · {fmtTime(state.clock.now)}
            <span className="text-sm font-normal text-muted-foreground">
              {state.clock.playing ? `${state.clock.speed}×` : 'paused'}
            </span>
          </span>
        ) : <Skeleton className="h-6 w-40" />}
        <Badge variant="outline" className="h-7 px-3 text-sm">Simulated data</Badge>
      </div>
    </header>
  );
}
