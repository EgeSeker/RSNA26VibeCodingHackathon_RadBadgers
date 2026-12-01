// Part of `npm run check` (CLAUDE.md rule 8): all time comes from the sim clock.
// Fails on wall-clock reads anywhere in src/ except src/server/clock.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
const ALLOWED = [join('src', 'server', 'clock.ts')];
const PATTERN = /Date\.now\s*\(|new\s+Date\s*\(\s*\)/;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx|js|jsx|mjs|mts)$/.test(name)) yield p;
  }
}

const hits = [];
for (const file of walk(SRC)) {
  const rel = relative(ROOT, file);
  if (ALLOWED.includes(rel)) continue;
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (PATTERN.test(line)) hits.push(`${rel.split(sep).join('/')}:${i + 1}: ${line.trim()}`);
  });
}

if (hits.length) {
  console.error('Wall-clock reads found. Use clock.now() from src/server/clock.ts instead (CLAUDE.md rule 8):');
  for (const h of hits) console.error('  ' + h);
  process.exit(1);
}
console.log('clock guard: ok');
