import { ImpactScreen } from './impact-screen';

/** Results for the manager and the judges (CLAUDE.md §4). `?present=1` hides the links and bumps the font size. */
export default async function ImpactPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { present } = await searchParams;
  return <ImpactScreen present={present === '1'} />;
}
