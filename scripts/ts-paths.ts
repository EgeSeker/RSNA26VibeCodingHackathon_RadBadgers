/**
 * Let plain Node (built-in TypeScript type stripping) load modules from src/ the way
 * Next.js and Vitest do, with no extra dependency (rule 14). Used by scripts that need
 * more than the type-only, explicit-extension files gen-seed.ts gets away with.
 *
 * Three things Node does not do on its own:
 * - `@/x` → `<repo>/src/x` (the tsconfig `paths` alias);
 * - extensionless relative and aliased specifiers → try `.ts`, `.tsx`, `/index.ts`;
 * - JSON imports without `with { type: 'json' }` (src/server imports data/*.json that way).
 *
 * Call `registerSrcPaths()` first, then load src modules with a dynamic `import()`:
 * static imports are resolved before any code in the importing file runs.
 */
import { existsSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const TRY = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

const isFile = (p: string) => existsSync(p) && statSync(p).isFile();

/** The file a specifier points at, trying TypeScript extensions; undefined if none exists. */
function withExtension(path: string): string | undefined {
  for (const ext of TRY) if (isFile(path + ext)) return path + ext;
  return undefined;
}

let registered = false;

export function registerSrcPaths(): void {
  if (registered) return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      let target: string | undefined;
      if (specifier.startsWith('@/')) {
        target = withExtension(SRC + specifier.slice(2));
      } else if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
        const base = fileURLToPath(new URL(specifier, context.parentURL));
        if (!isFile(base)) target = withExtension(base);
      }
      const url = target ? pathToFileURL(target).href : undefined;
      const resolved = nextResolve(url ?? specifier, context);
      if (resolved.url.endsWith('.json') && !context.importAttributes?.type) {
        return { ...resolved, importAttributes: { ...context.importAttributes, type: 'json' } };
      }
      return resolved;
    },
  });
}
