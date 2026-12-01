/**
 * Acting role for staff views (no login, CLAUDE.md §4). Same convention as /board:
 * `?role=nurse|technologist|radiologist|scheduler` picks the role on load, and the page
 * keeps it in local state. The acting person is STAFF_BY_ROLE[role].name.
 */
import { ROLES, type Role } from '@/lib/types';

export const ROLE_LABEL: Record<Role, string> = {
  nurse: 'Nurse', technologist: 'Technologist', radiologist: 'Radiologist', scheduler: 'Scheduler',
};

/** `?role=` value → Role, or the page's default. */
export function parseRole(value: unknown, fallback: Role): Role {
  return (ROLES as readonly string[]).includes(String(value)) ? (value as Role) : fallback;
}
