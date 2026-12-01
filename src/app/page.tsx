import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { APP_NAME } from "@/lib/config";
import seed from "../../data/seed.json";

// Phase 0 placeholder. The real demo hub (sim controls, scenario picker,
// patient QR) arrives in Phase 1 (docs/tasks/EGE.md).

const ROUTES = [
  { href: "/p/r3x8p2wd", label: "Patient page (Marcus)", owner: "Shambavi" },
  { href: "/board", label: "Concerns board", owner: "Shambavi" },
  { href: "/day", label: "Day board", owner: "Juhi" },
  { href: "/tech/MR-2", label: "Tech console · MRI 2", owner: "Juhi" },
  { href: "/impact", label: "Impact", owner: "Hongkun" },
  { href: "/about", label: "About", owner: "Hongkun" },
] as const;

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-12">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">{APP_NAME}</h1>
        <Badge variant="outline">Simulated data</Badge>
      </header>

      <p className="text-base text-muted-foreground">
        Every scanner minute should be ready for a prepared patient, or resting.
      </p>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-medium">Screens</h2>
        <ul className="grid gap-2 sm:grid-cols-2">
          {ROUTES.map((r) => (
            <li key={r.href}>
              <Link
                href={r.href}
                className="flex items-center justify-between rounded-lg border px-4 py-3 text-sm hover:bg-muted"
              >
                <span>{r.label}</span>
                <span className="text-muted-foreground">{r.owner}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-1 text-sm text-muted-foreground">
        <h2 className="text-lg font-medium text-foreground">Seed</h2>
        <p>
          {seed.scanners.length} scanners · {seed.slots.length} slots · {seed.patients.length} patients ·{" "}
          {seed.concerns.length} concerns · {seed.standby.length} on standby · {seed.history.length} days of history
        </p>
        <p>Lakeside Imaging is fictional. All names and data are synthetic.</p>
      </section>
    </main>
  );
}
