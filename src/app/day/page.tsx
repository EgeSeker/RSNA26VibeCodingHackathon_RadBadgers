import type { Metadata } from 'next';
import { parseRole } from '@/components/shared/role';
import { DayBoard } from './day-board';

export const metadata: Metadata = { title: 'Day board' };

/**
 * Day board (CLAUDE.md §4 `/day`): one lane per scanner with readiness, gaps, naps,
 * wake markers and a now-line. `?role=` picks who you act as (default technologist);
 * `?present=1` bumps the font size.
 */
export default async function DayPage({ searchParams }: PageProps<'/day'>) {
  const { role, present } = await searchParams;
  return <DayBoard initialRole={parseRole(role, 'technologist')} present={present === '1'} />;
}
