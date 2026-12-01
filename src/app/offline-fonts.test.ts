/**
 * #15: the production build must not need the network (CLAUDE.md §15: the demo is
 * verified with Wi-Fi off). next/font/google fetches font files at build time and
 * throws when offline, so the app uses system font stacks defined in globals.css.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(tsx?|css)$/.test(name) && !name.endsWith('.test.ts') ? [p] : [];
  });
}

describe('offline-safe fonts (#15)', () => {
  it('imports no network font loader anywhere in src/', () => {
    const offenders = sourceFiles(SRC).filter((f) => /next\/font\/google/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('defines the sans and mono theme fonts as system stacks on :root', () => {
    const css = readFileSync(join(SRC, 'app', 'globals.css'), 'utf8');
    const root = css.match(/:root\s*\{([^}]*)\}/)![1];
    expect(root).toMatch(/--font-sans:\s*ui-sans-serif, system-ui,[^;]*sans-serif;/);
    expect(root).toMatch(/--font-system-mono:\s*ui-monospace,[^;]*monospace;/);
    // shadcn's utilities keep their names: font-sans, font-mono and font-heading.
    expect(css).toMatch(/--font-mono:\s*var\(--font-system-mono\);/);
    expect(css).toMatch(/--font-heading:\s*var\(--font-sans\);/);
  });
});
