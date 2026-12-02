import type { Metadata } from 'next';
import { parseRole } from '@/components/shared/role';
import { TechConsole } from './tech-console';

export const metadata: Metadata = { title: 'Tech console' };

/**
 * Tech console (CLAUDE.md §4 `/tech/[scannerId]`): the PowerNap card and the next-patient
 * heads-up for one scanner, on a tablet. `?role=` picks who you act as (default
 * technologist); `?present=1` bumps the font size.
 */
export default async function TechPage({ params, searchParams }: PageProps<'/tech/[scannerId]'>) {
  const { scannerId } = await params;
  const { role, present } = await searchParams;
  return (
    <TechConsole
      scannerId={decodeURIComponent(scannerId)}
      initialRole={parseRole(role, 'technologist')}
      present={present === '1'}
    />
  );
}
