import type { Metadata } from "next";
import { TooltipProvider } from "@/components/ui/tooltip";
import { APP_NAME } from "@/lib/config";
import "./globals.css";

// Fonts are system stacks defined in globals.css (--font-sans, --font-system-mono), so the
// production build never fetches fonts and works offline (CLAUDE.md §15).

export const metadata: Metadata = {
  title: APP_NAME,
  description: "Patient readiness and scanner power-save for an imaging department. Simulated data.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}
