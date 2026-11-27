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
crates/elodyne-memory/   — SurrealDB store, knowledge graph types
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

# Check TypeScript — must be clean
npx tsc --noEmit
```

Both checks must pass. PRs with errors or warnings will not be merged.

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
fix(mcp): handle empty knowledge search results
docs(readme): add architecture diagram
chore(deps): upgrade surrealdb to 2.1
```

Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`

## Adding a new widget

1. Create the component in `src/widgets/<type>/`
2. Register it in `src/widgets/index.ts`
3. Update the `canvas_set_layout` MCP tool description in `elodyne-core/src/routes/mcp.rs`

## Adding a new MCP tool

1. Add a schema struct in `mcp.rs` (with `#[allow(dead_code)]`)
2. Add a `ToolDef` entry in `TOOL_DEFS`
3. Add a dispatch arm in `dispatch()`
4. Write a clear description so agents know when to use it

## Connecting an agent via MCP

```bash
claude mcp add --scope user --transport http elodyne http://localhost:3335/mcp
```

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
