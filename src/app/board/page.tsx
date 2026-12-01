import type { Metadata } from 'next';
import { ROLES, type Role } from '@/lib/types';
import { BoardView } from './board-view';

export const metadata: Metadata = { title: 'Concerns board' };

/**
 * Staff concerns board (CLAUDE.md §4). `?role=nurse|technologist|radiologist|scheduler`
 * picks who you act as (no login); `?present=1` bumps the font size.
 */
export default async function BoardPage(props: PageProps<'/board'>) {
  const { role, present } = await props.searchParams;
  const initialRole: Role = (ROLES as readonly string[]).includes(String(role)) ? (role as Role) : 'nurse';
  return <BoardView initialRole={initialRole} present={present === '1'} />;
}
