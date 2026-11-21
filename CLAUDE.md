# Elodyne — Project Rules

## What is this project

**Elodyne is a personal workspace controlled by AI.**

A desktop app where your tools — chat, tasks, memory, kanban, knowledge graph — live as
floating widgets on a canvas. What makes it different: the canvas is not just for the user.
Any AI agent connected via MCP can see it, organize it, and control it completely.

For the **user**: an augmented desktop — everything in one place, with an agent that knows
your context because it has direct access to your personal memory and to what you have open
on screen.

For the **agent**: a two-layer work environment:
- A **persistent memory** (knowledge graph in SurrealDB) to store and retrieve information
- A **controllable canvas** to open widgets, arrange the interface, and react visually

The core idea: the agent does not live in a separate chat box — it lives inside the same
space as the user, sees the same things, and can act on them.

**Built with:**
- Frontend: React + Vite + Tauri (floating widget canvas)
- Backend sidecar (`elodyne-core`): Rust + Axum on port 3335
- Database: SurrealDB embedded via `elodyne-memory`
- Agent protocol: MCP SSE at `/api/v1/mcp/sse`
- Canvas protocol: WebSocket at `/api/v1/canvas/ws`

---

## Workspace layout

```
D:\proyectos\dinnovos\elodyne\          ← THIS repo
├── crates/
│   └── elodyne-memory/                 ← SurrealDB store, knowledge graph types
├── elodyne-core/                       ← Axum HTTP binary (port 3335)
│   └── src/routes/
│       ├── canvas.rs                   ← WebSocket + declarative layout API
│       ├── knowledge.rs                ← Knowledge graph REST API
│       ├── mcp.rs                      ← MCP tool registry + dispatch
│       └── mcp_sse.rs                  ← MCP SSE transport
├── src/                                ← React + Vite frontend
│   ├── canvas/                         ← Canvas engine, store, renderer
│   ├── widgets/                        ← All widget components
│   └── hooks/                          ← Theme, background, shared hooks
└── src-tauri/                          ← Tauri shell (standalone workspace)
    └── src/
        ├── lib.rs                      ← Sidecar launch, tray icon, Tauri commands
        └── tasks.rs                    ← Local SQLite tasks DB
```

**Rule:** `src-tauri` is excluded from the Rust workspace (`exclude = ["src-tauri"]`).
It has its own `Cargo.toml` and is built separately by the Tauri CLI.

---

## Iteration speed — work fast

Full recompiles are expensive. Follow these rules:

| Goal | Command |
|------|---------|
| Check Rust compiles | `cargo check -p elodyne-core` or `cargo check -p elodyne-memory` |
| Run backend | `cargo run -p elodyne-core` |
| Check frontend types | `cd D:/proyectos/dinnovos/elodyne && npx tsc --noEmit` |
| Run frontend | `npm run dev` (port 5180) |
| Check Tauri | `cd src-tauri && cargo check` |
| Full workspace check | `cargo check --workspace` — only before commit |

**Never run `cargo test --workspace` mid-feature.** Use `cargo check -p <crate>` during development.

**Batch edits before compiling.** Make all edits first, then check once.

---

## Development process

### Pipeline — every feature goes through this

```
1. UNDERSTAND
   Read this file + affected route/component before touching anything.
   If anything is unclear → STOP and ask.

2. IMPLEMENT
   Code exactly what is needed. No more, no less.
   If something needs to be configurable → it IS configurable (env var or YAML).
   Every feature is 100% production-ready or not committed.
   If a blocker is found mid-implementation → STOP, warn the user with specifics,
   and wait for a decision before continuing.

3. CHECK
   cargo check -p <crate>      ← Rust
   npx tsc --noEmit            ← TypeScript
   No warnings, no errors.

4. REVIEW (4 agents in parallel for non-trivial features)
   Security · Stability · Scalability · Code Quality
   All 4 must pass.

5. COMMIT
   Ask the user for confirmation before committing.
   Show the commit message and list of files to be staged.
   Wait for explicit approval before running `git commit`.
   Atomic commit, conventional message, no co-author attribution.
```

---

## Strict rules

### 1. Production-ready or nothing

Every function implemented must be **ready for production** — not "works on my machine",
not "good enough for now". This means:

- Proper error handling at every failure point
- Input validated at all system boundaries
- Edge cases considered and handled (empty input, null, max values, concurrency)
- No hardcoded values, no magic numbers
- Logging at appropriate levels (`tracing::info!`, `tracing::warn!`, `tracing::error!`)
- No resource leaks (connections, file handles, locks)

**If production-quality cannot be reached**, STOP and explicitly warn the user:

```
⚠️ ADVERTENCIA: Esta implementación tiene los siguientes problemas pendientes
para ser considerada production-ready:
- [problema concreto 1]
- [problema concreto 2]
¿Deseas continuar con estas limitaciones conocidas?
```

Never silently ship incomplete or fragile code. The user must always know the real state.

### 2. No stubs, no half-implementations

Every function does what it claims. No `println!("processing...")` instead of real logic.
No `// TODO: implement this`. If a feature cannot be completed → STOP and ask.

### 3. Completeness is mandatory

100% complete or 0%. Never commit partial features.

### 4. Scope is strict

Only implement what is needed for the current task.
No "while I'm here" improvements. No refactoring without explicit approval.
No new dependencies without justification.

### 5. When in doubt, ask

Ambiguous requirement → ask. Multiple valid approaches → ask.
Never assume. Never guess.

### 6. No commits without confirmation

Before running `git commit`:
1. Show the proposed commit message
2. List all files that will be staged
3. Wait for explicit user approval

No co-author attribution in commits — never add `Co-Authored-By` or any Claude/AI signature.
Commits belong to the developer, not to the tool.

### 7. No hardcoding

- Ports → `ELODYNE_PORT` env var (default 3335)
- DB path → `ELODYNE_DB_PATH` env var
- User ID → `ELODYNE_USER_ID` env var
- Frontend server → `VITE_SERVER_URL` env var (default `http://localhost:3335`)

---

## Code style

### Rust

- `thiserror` for library errors (`elodyne-memory`), `anyhow` only in binaries (`elodyne-core`)
- No `.unwrap()` or `.expect()` in library code — use `?` and proper error types
- No `unsafe` code. Zero exceptions.
- All public types derive `Debug`
- Error handling: tool error → descriptive string to caller, never panic
- Route handlers: always return `impl IntoResponse`, never unwrap JSON serialization
- Axum 0.8 route syntax: `{id}` not `:id`
- One `AppState` struct, `Clone`-able, shared via Axum `State` extractor

### TypeScript / React

- No `any` types — use proper interfaces or `unknown`
- Zustand store is the single source of truth for canvas state
- Tauri APIs always behind `IS_TAURI` guard with dynamic import:
  ```ts
  const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (IS_TAURI) { const { invoke } = await import("@tauri-apps/api/core"); ... }
  ```
- Server URL always from `import { SERVER_URL } from "../../config"` — never hardcoded
- HTTP helpers always from `src/lib/api/client.ts` — never raw `fetch` in widget code
- No `console.log` in production code — use `console.warn`/`console.error` only for real errors

### General

- All code, comments, variable names, function names in **English**
- User-facing messages and console output in **Spanish**
- Commit messages in **English**, conventional commits (`feat:`, `fix:`, `refactor:`, etc.)
- No magic numbers — named constants only
- No commented-out code

---

## Architecture — key decisions

### Canvas control (declarative)

The agent controls the canvas by describing **desired state**, not by issuing imperative commands.

```
Agent calls canvas_set_layout({ theme, background, widgets })
  ↓
elodyne-core stores as pending_layout, broadcasts via WebSocket
  ↓
Frontend receives set_layout message, applies diff to Zustand store
  ↓
Frontend sends state update back to server
```

**Rule:** Never add imperative widget commands (open/close/move/resize as separate MCP tools).
All layout control goes through `canvas_set_layout`. Only real-time events (`chat.inject`,
`data.changed`) use `canvas_send_event`.

### MCP tools — current list

```
knowledge_search / read / save / update / link / delete / list / edges / unlink / get_tree
project_list / create / update / delete / resolve / get_claude_md / setup_agents
project_folder_add / project_folder_update / project_folder_remove
module_list / module_create / module_update / module_delete
person_list / person_upsert / person_merge
project_activity / project_git_refresh
goal_list / goal_create / goal_update / goal_delete / goal_link
review_list / review_add
kanban_list_tasks / get_task / create_task / update_task / move_task / delete_task / next_task
learning_save / list / search / update / delete
session_save / list / read / delete
canvas_get_state / canvas_set_layout / canvas_send_event / canvas_open_project
terminal_exec
```

### Project folders and modules

Design: `docs/design/phase-1-project-foundations.md`.

- **Folders (roots)** live in the project node's `properties.roots`; `properties.path` is kept
  in sync with the primary root. Code lives only in the primary root; other roots hold
  documents. Elodyne never writes into a root. Validation rules: `project_roots.rs`.
- **Modules** are `node_type = 'module'` nodes. Membership is the `module_ids` array on any
  node/task (many-to-many) — always resolve refs with `ModuleStore::resolve_module_refs`
  (same-project check). Module ↔ module relations are `part_of` (DAG, cycle-checked in
  `create_link`) and `uses` links. Moving a node/task to another project clears its modules.
- **People**: `node_type = 'person'`, no project. `author_id` (who decided/did it) is
  separate from `created_by`/`created_by_name` (who recorded it). Resolve write refs with
  `PersonStore::resolve_author` (auto-creates unknown names) and filter refs with
  `PersonStore::find` (never creates). UI-created nodes/tasks default to the self person;
  agent-created ones stay unknown unless `author` is given. `maintains` links start at a person.

Adding a new MCP tool requires:
1. A schema struct in `mcp.rs` (with `#[allow(dead_code)]`)
2. A `ToolDef` entry in `TOOL_DEFS`
3. A dispatch arm in `dispatch()`
4. Clear description so the LLM knows when to use it

### WebSocket protocol (canvas)

**Server → Frontend:**
```json
{ "type": "set_layout", "layout": { "theme"?, "background"?, "widgets"? } }
{ "type": "event", "event_type": "chat.inject", "payload": { "message", "session_id"? } }
```

**Frontend → Server:**
```json
{ "type": "state", "canvas": { ...CanvasSnapshot } }
```

### Widget types

`chat`, `knowledge`, `tasks`, `memory`, `sessions`, `kanban`, `settings`, `voice`, `dynamic`

All are singletons except `dynamic`. Adding a new widget type requires:
1. A widget component in `src/widgets/<type>/`
2. Registration in `src/widgets/index.ts`
3. Update the MCP tool description in `mcp.rs` to include the new type

### Backgrounds

`none`, `aurora`, `jarvis`, `nebula`, `orb`, `fire-orb`

### Themes

`dark`, `light`, `jarvis`

---

## Security

- Validate all input at HTTP boundaries (route handlers)
- No credentials or secrets in code — env vars only
- The sidecar is loopback-only: it binds 127.0.0.1, rejects any request whose `Host` is not
  loopback (DNS-rebinding guard, `elodyne-core/src/local_only.rs`), and CORS allows only the
  exact origins in `ALLOWED_ORIGINS` — never go back to prefix matching or `Any`
- Endpoints have no auth — acceptable only because of the guards above
- If this ever becomes network-accessible, add auth to all endpoints

### Embeddings (semantic search)

- Only a **local Ollama** provider is implemented; its URL must be loopback
  (`validate_ollama_base_url`) and the HTTP client never follows redirects — note contents are
  sent to that URL
- A provider is activated only after a successful probe embedding (which also measures the real
  dimension); stored vectors are cleared only after that probe succeeds
- A vector that doesn't fit the active HNSW index is dropped with a warning — it must never
  fail saving a note, and a failing vector leg must never fail a search (full-text fallback)

#### Adding an embedding provider (e.g. an OpenAI-compatible API)

1. Add a variant to `EmbeddingProviderKind` (`crates/elodyne-memory/src/embedding.rs`) and
   implement `EmbeddingProvider` for it; the compiler then points at every `match` to extend
   (`connect_provider`, `restore_provider`, `EmbeddingConfig::fingerprint`, ...)
2. **API keys never go in the database or in `/api/v1/settings` responses** — read them from
   an env var (e.g. `ELODYNE_OPENAI_API_KEY`) or the OS keychain at activation time
3. Keep the redirect-free HTTP client and validate the base URL (HTTPS required for remote hosts)
4. A cloud provider makes `PUT /api/v1/settings` security-sensitive (it can redirect all notes
   to a third party): add authentication to that endpoint in the same change
5. Add the option to `PROVIDERS` in `src/widgets/settings/SettingsWidget.tsx` with a privacy
   notice that note contents leave the machine

---

## Testing

- Unit tests for core logic in `elodyne-memory` — `#[cfg(test)] mod tests {}`
- No mocking of SurrealDB — use real embedded instance in tests
- `cargo test -p elodyne-memory` before every commit touching the memory crate
- TypeScript: `npx tsc --noEmit` must be clean before every commit

---

## What NOT to do

- Do NOT add frontend-specific code to `elodyne-core`
- Do NOT add imperative canvas commands — use declarative `canvas_set_layout`
- Do NOT use `.unwrap()` in library code
- Do NOT hardcode ports, paths, or URLs
- Do NOT create new crates without explicit approval
- Do NOT add dependencies without justification
- Do NOT commit with TypeScript errors or Rust warnings
- Do NOT implement features not discussed first
- Do NOT add `println!` — use `tracing::info!` / `tracing::debug!`
- Do NOT add `console.log` — use `console.warn` only for real errors

---

## Quick reference

| Question | Answer |
|----------|--------|
| Backend port | 3335 (or `ELODYNE_PORT`) |
| Frontend port | 5180 |
| DB location | `~/.elodyne/core-db` (or `ELODYNE_DB_PATH`) |
| HTTP framework | Axum 0.8 |
| Database | SurrealDB 2 (embedded, `kv-surrealkv`) |
| Frontend | React 18 + Vite 5 + Tauri 2 |
| State management | Zustand |
| MCP transport | SSE at `/api/v1/mcp/sse` |
| Canvas transport | WebSocket at `/api/v1/canvas/ws` |
| Add MCP tool | Schema struct + ToolDef + dispatch arm in `mcp.rs` |
| Add widget | Component + register in `widgets/index.ts` + update MCP description |
| Add route | Handler in `routes/<module>.rs` + register in `main.rs` |
