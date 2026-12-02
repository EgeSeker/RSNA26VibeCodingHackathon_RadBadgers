import { AboutScreen } from './about-screen';

/** For judges: how it works, editable assumptions, sources and limits (CLAUDE.md §4). `?present=1` hides the links. */
export default async function AboutPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { present } = await searchParams;
  return <AboutScreen present={present === '1'} />;
}
