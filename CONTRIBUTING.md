# Contributing to Elodyne Workspace

Thank you for your interest in contributing! This document explains how to get started.

## Prerequisites

- [Rust](https://rustup.rs/) 1.87+
- [Node.js](https://nodejs.org/) 20+
- [Tauri CLI prerequisites](https://tauri.app/start/prerequisites/) (WebView2 on Windows)

## Development setup

```bash
# 1. Clone the repository
git clone https://github.com/dinnovos/elodyne-workspace.git
cd elodyne-workspace

# 2. Install frontend dependencies
npm install

# 3. Verify the backend compiles
cargo check -p elodyne-core
```

## Running in development

Open two terminals:

```bash
# Terminal 1 — backend sidecar (port 3335)
cargo run -p elodyne-core

# Terminal 2 — frontend dev server (port 5180)
npm run dev
```

Or run the full Tauri desktop app:

```bash
npm run tauri dev
```

## Project layout

```
crates/elodyne-memory/   — SurrealDB stores: entities, catalog, people, commits
elodyne-core/            — Axum HTTP server (MCP, Canvas WS, REST API)
src/                     — React + Vite frontend (widgets, canvas engine)
src-tauri/               — Tauri shell (sidecar launch, tray, SQLite tasks)
```

`src-tauri` is excluded from the Rust workspace and built separately by the Tauri CLI.

## Before submitting a PR

```bash
# Check Rust — must have zero errors and zero warnings
cargo check -p elodyne-core
cargo check -p elodyne-memory

# Check TypeScript — must be clean. Use -b: the root tsconfig only has project references,
# so a bare `npx tsc --noEmit` checks nothing and always "passes".
npx tsc -b

# Interface tests (Vitest + Testing Library) — must pass
npm test
```

All checks must pass. PRs with errors or warnings will not be merged.

## Code conventions

### Rust
- `thiserror` for library errors, `anyhow` only in binaries
- No `.unwrap()` or `.expect()` in library code — use `?`
- No `unsafe` code
- All route handlers return `impl IntoResponse`
- Axum 0.8 route syntax: `{id}` not `:id`

### TypeScript / React
- No `any` types
- Zustand store is the single source of truth for canvas state
- Server URL always from `import { SERVER_URL } from "../../config"` — never hardcoded
- HTTP helpers always from `src/lib/api/client.ts` — never raw `fetch` in widget code
- No `console.log` — use `console.warn`/`console.error` only for real errors

### General
- All code, comments, and identifiers in **English**
- No magic numbers — named constants only
- No commented-out code

## Commit messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(canvas): add snap-to-grid for widget positioning
fix(mcp): handle an empty entity_find result
docs(readme): add architecture diagram
chore(deps): upgrade surrealdb to 2.1
```

Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`

## Adding a new widget

1. Create the component in `src/widgets/<type>/`
2. Register it in `src/widgets/index.ts`

## Adding a new MCP tool

Prefer extending one of the twelve tools; the design is in `docs/requirements-draft.md` §4.5.

1. One args struct deriving `Deserialize` + `JsonSchema` with `#[serde(deny_unknown_fields)]`:
   it is both the schema and the parser, and its doc comments describe the parameters
2. A `ToolDef` entry in `TOOL_DEFS` (title, read/write/destructive, `always_load` only for the
   most used) and a dispatch arm in `dispatch()`
3. A short description that says when to use it; workflows go in a skill
   (`elodyne-core/skills/<name>/SKILL.md`), not in the description

## Connecting an agent via MCP

```bash
claude mcp add --scope user --transport http elodyne http://localhost:3335/mcp
```

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
