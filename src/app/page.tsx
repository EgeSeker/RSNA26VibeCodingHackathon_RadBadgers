import { Hub } from './_hub/hub';

/** Demo hub. `?present=1` hides the dev controls and bumps the font size (CLAUDE.md §13). */
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { present } = await searchParams;
  return <Hub present={present === '1'} />;
}
