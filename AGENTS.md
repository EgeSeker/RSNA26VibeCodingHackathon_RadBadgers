# AGENTS.md

The project spec, build plan and house rules for every coding agent (Copilot, Cursor, Codex, Claude Code) live in [CLAUDE.md](CLAUDE.md).

Read CLAUDE.md in full at the start of every session and follow it exactly. It is kept as the single source of truth so the two files never drift apart.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
