import type { Metadata } from 'next';
import { PatientView } from './patient-view';

export const metadata: Metadata = { title: 'Before your scan', robots: { index: false } };

/** Patient page (CLAUDE.md §4, §8.1). The token maps to one patient; nothing identifying is in the URL. */
export default async function PatientPage(props: PageProps<'/p/[token]'>) {
  const { token } = await props.params;
  return <PatientView token={token} />;
}
