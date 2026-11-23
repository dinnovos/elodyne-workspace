# Elodyne

**A personal workspace controlled by AI.**

Elodyne is a desktop app where your tools — chat, tasks, notes, kanban, knowledge graph,
projects, terminal — live as floating widgets on a canvas. What makes it different: the
canvas is not just for the user. Any AI agent connected via MCP can see it, organize it,
and control it completely.

![Elodyne Workspace](screen.PNG)

---

## The idea

Most AI tools live in a separate chat box. You describe your context, the agent responds,
and you manually act on the result. Elodyne eliminates that gap.

The agent lives **inside the same space as the user** — it sees what widgets are open,
knows your personal memory, and can act directly on the interface. You can ask it to open
a widget, rearrange the canvas, change the theme, or search your knowledge graph, and it
happens in front of you, in real time.

**For the user:** an augmented desktop — everything in one place, no context switching,
with an agent that is always up to date with what you are working on.

**For the agent:** a two-layer environment:

- A **persistent memory** (knowledge graph in SurrealDB) to store and retrieve information
- A **controllable canvas** to open widgets, organize the interface, and react visually

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────────┐
│  Desktop app  (Tauri 2 + React 18)                              │
│                                                                 │
│  QuickBar (input · voice · layout · widget list · settings)     │
│                                                                 │
│  ┌──────┐ ┌──────────┐ ┌───────┐ ┌──────────┐ ┌───────────┐  │
│  │ Chat │ │Knowledge │ │Kanban │ │ Projects │ │  ...      │  │
│  └──────┘ └──────────┘ └───────┘ └──────────┘ └───────────┘  │
│                  floating widget canvas                         │
└────────────────────────────┬────────────────────────────────────┘
                             │ WebSocket (canvas sync)
┌────────────────────────────▼────────────────────────────────────┐
│  elodyne-core  (Rust + Axum — port 3335)                        │
│                                                                 │
│  REST API    Knowledge · Kanban · Learnings · Projects          │
│  Canvas WS   Declarative layout relay                           │
│  MCP SSE     Tools for external agents (Claude Code, etc.)      │
│  Voice API   Audio transcription (POST /transcribe)             │
│  Terminal WS  Interactive shell (xterm.js)                      │
└────────────────────────────┬────────────────────────────────────┘
                             │ Embedded
                    ┌────────▼────────┐
                    │   SurrealDB 2   │
                    │  (KV embedded)  │
                    └─────────────────┘
```

---

## Widgets

Ten widgets disponibles, cada uno es una ventana flotante redimensionable y arrastrable:

| Widget | Label | Description |
|--------|-------|-------------|
| `chat` | Chat | Conversational chat with the agent — streaming responses, voice input |
| `sessions` | Sesiones | Browse and resume past conversation sessions |
| `knowledge` | Knowledge Graph | Visual knowledge graph — node editor, link explorer, graph view |
| `kanban` | Kanban | Task board with Todo / In Progress / Done columns, projects |
| `projects` | Proyectos | Project registry with color labels and path tracking |
| `learnings` | Aprendizajes | Structured learning log (conventions, patterns, decisions, errors) |
| `note` | Nota | Freeform markdown note with autosave indicator |
| `terminal` | Terminal | Interactive shell (xterm.js + pty via Rust) |
| `settings` | Ajustes | App settings panel |
| `dynamic` | Contenido | Dynamic content widget controlled by the agent |

All widgets support: **drag**, **resize**, **minimize**, **maximize**, **close**,
**bring to front** (z-order), and glass-effect active/idle states.

---

## Canvas

### Interaction

- **Drag** — click-drag any widget titlebar; physics momentum on release
- **Resize** — drag the SE corner handle; respects per-widget `minSize`
- **Minimize** — collapses widget to its titlebar
- **Maximize** — expands to 80 % of the stage with saved rect for restore
- **Z-order** — clicking any widget brings it to front

### Layout templates

Five layout presets are available from the QuickBar layout picker:

| Template | Slots | Description |
|----------|-------|-------------|
| 2 columnas | 2 | Two equal columns |
| 3 columnas | 3 | Three equal columns |
| Grid 2×2 | 4 | Two rows, two columns |
| Grid 3×3 | 9 | Three rows, three columns |
| 2 arriba · 3 abajo | 5 | Top row split in 2, bottom row split in 3 |

Widgets are assigned to slots in zIndex order (most recently focused first).
Widgets beyond the slot count are left untouched.
Actions: **Minimize all** / **Restore all** are also available.

### Viewport

- Zoom: 0.2×–3.0× (mouse wheel, configurable step)
- Pan: disabled by default (`PAN_ENABLED = false`), can be enabled
- Double-click empty canvas: reset zoom to 100 %

---

## QuickBar

The persistent input bar at the bottom of the canvas. From left to right:

| Control | Function |
|---------|----------|
| **Widget list** | Dropdown listing all open and minimized widgets — click to focus |
| **Settings** | Theme picker, opacity slider, SFX toggle |
| **Layout picker** | Apply a layout template or minimize/restore all |
| **Text input** | Send a message to the agent (`/api/v1/chat`); auto-expanding textarea |
| **STT button** | Press and hold to record voice — transcribes to text on release |
| **Live voice** | Toggle real-time bidirectional voice session (PCM 16 kHz ↔ 24 kHz) |

---

## Themes and backgrounds

### Themes

| Group | ID | Color | Description |
|-------|----|-------|-------------|
| Minimal | `dark` | #252526 | Default dark mode |
| Minimal | `light` | #d6ccc2 | Light mode |
| Animated | `neo` | #00c8e8 | Neon cyan with paired background |
| Animated | `jarvis` | #00d4f5 | Bright cyan JARVIS aesthetic |
| Animated | `orb` | #2288ff | Blue orb with radial background |
| Animated | `fire` | #ff5500 | Fire orange with fire-orb background |

Animated themes come paired with a background. Each theme exposes a full set of CSS
design tokens (`--glass-*`, `--bg-*`, `--text-*`, `--border-*`, `--accent-*`).

### Backgrounds

| ID | Description |
|----|-------------|
| `none` | No background (transparent / OS) |
| `aurora` | Animated conic gradient (#7c5cfc → #00d68f → #f0508c) |
| `jarvis` | Cyan Canvas 2D animation with scan lines and process log |
| `nebula` | Purple gradient nebula |
| `orb` | Radial blue orb (#0051bb → #00bbff) |
| `fire-orb` | Radial fire orb (#aa2200 → #ff6600) |

Opacity of glass panels is adjustable (0–100 %) via the QuickBar settings.

---

## MCP tools

Connect any MCP-compatible agent to `http://localhost:3335/api/v1/mcp/sse`.

### Knowledge graph (9 tools)

| Tool | Description |
|------|-------------|
| `knowledge_search` | Hybrid search: full-text (BM25) + semantic similarity when a local embedding model is configured |
| `knowledge_read` | Read a node by id or title |
| `knowledge_save` | Create a node (`atomic`, `concept`, `research`, `moc`, `daily`, `decision`, ...), optionally in several modules and with its author |
| `knowledge_update` | Update title, content, tags, status, modules, or author |
| `knowledge_list` | List nodes with filters (type, tag, status, title, project, module, author) |
| `knowledge_link` | Create a named relationship between two nodes (incl. `part_of` / `uses` between modules, `maintains` from a person) |
| `knowledge_edges` | Get all outgoing and incoming links of a node |
| `knowledge_unlink` | Delete a specific relationship |
| `knowledge_delete` | Archive a node |

### Kanban (7 tools)

| Tool | Description |
|------|-------------|
| `kanban_list_tasks` | List tasks (filterable by status, project, module) |
| `kanban_create_task` | Create a task with title, description, project, modules |
| `kanban_get_task` | Read a task by id |
| `kanban_update_task` | Update title, description, or notes |
| `kanban_move_task` | Move task to `todo`, `doing`, or `done` |
| `kanban_delete_task` | Delete a task |
| `kanban_next_task` | Get the most important pending task |

### Learnings (5 tools)

| Tool | Description |
|------|-------------|
| `learning_search` | Search learnings by keyword |
| `learning_list` | List learnings (filterable by category) |
| `learning_save` | Create a learning (`convention`, `pattern`, `decision`, `error`, `gotcha`) |
| `learning_update` | Update a learning |
| `learning_delete` | Delete a learning |

### Projects (10 tools)

| Tool | Description |
|------|-------------|
| `project_list` | List projects |
| `project_create` | Create a project with name, color, path, description |
| `project_update` | Update project fields |
| `project_delete` | Delete a project |
| `project_resolve` | Resolve a project by id, path, or name (any of its folders); shows its folders |
| `project_get_claude_md` | Generate the project's CLAUDE.md |
| `project_setup_agents` | Write the Claude Code hooks config into the project folder |
| `project_folder_add` | Add a documents folder (e.g. client docs in a synced drive) |
| `project_folder_update` | Change a folder's path, label, document indexing or exclusions |
| `project_folder_remove` | Remove a folder (its documents are kept) |

A project's **primary folder** (its `path`) holds the code; extra folders hold documents only.
Elodyne never writes into any of them.

### Modules (4 tools)

A module is any named slice of a project — a layer, a folder, an algorithm, a shared helper, a
cross-cutting feature, a phase. Modules are optional, live only in Elodyne, and a node or task
can belong to several. Modules relate freely with `part_of` (several parents allowed, no
cycles) and `uses` links.

| Tool | Description |
|------|-------------|
| `module_list` | Modules of a project with their path globs and relations |
| `module_create` | Create a module (name unique per project, optional path globs) |
| `module_update` | Rename, describe, or change path globs |
| `module_delete` | Delete a module (members are kept) |

### Activity from git (2 tools)

What actually happened in a project, read **read-only** from the git history of its folder:
commits and merges by everyone, linked to people (by git email) and to modules (by their path
globs), plus the active branches — who is working on what. Nobody has to record anything for
their work to show up. The Kanban's **Actividad** tab shows it as a timeline, and the
**Panorama** tab (the default of a project) sums it up: goal progress, what needs attention
(goals with two people on them, stalled goals, the review inbox), what others did since your
last visit, and your own work that went quiet. Its **timeline** view tells what happened day by
day — commits grouped by person and goal, decisions, new goals — filterable by period, person,
module and goal. Its **nodes** view draws how goals, modules, decisions and people connect,
narrowed by goal, module or person so it stays readable.

With several projects, add the **Inicio** widget from the launcher: one card per project,
the ones that need you first — blocked goals, goals with two people on them, your own work
that went quiet, what others did this week, what waits in the review inbox. A click opens that
project's desktop.

| Tool | Description |
|------|-------------|
| `project_activity` | Recent commits (filter by days, person, module, goal, or `unlinked` = not on any goal yet) and active branches |
| `project_git_refresh` | Re-import now; `fetch: true` also runs `git fetch --all` (refs under `.git` only) |

### Goals (5 tools)

A **goal** is something the project must achieve, nested (phase → item). Its status is
computed from the work linked to it — commits, tasks, sub-goals — and can be pinned by hand.
Commits link by themselves when their message mentions one of the goal's `terms` (keep them
specific: "Phase 3, task 8", never a bare "task 8"). Elodyne flags a goal when two people
committed to it recently (possible duplicated work) or when it stalled.

| Tool | Description |
|------|-------------|
| `goal_list` | Goals as a tree with computed status, contributors, overlap and stalled flags |
| `goal_create` | Create a goal (optionally under a parent) with the terms that link commits |
| `goal_update` | Edit title, parent, terms, due date; pin or release (`auto`) the status |
| `goal_delete` | Delete a goal; sub-goals move up, commits and tasks are kept |
| `goal_link` | Link commits (shas) the terms missed, or tasks / notes, to a goal (`unlink` reverses) |

### Review inbox (2 tools)

Whatever Elodyne or Claude is **not sure about** waits in the project's "Por revisar" inbox
(Estructura tab) for one click, instead of being guessed into the map: two people that may be
the same human (detected from git authors — name, e-mail user, initial + surname), something
Claude recorded without knowing which goal or module it belongs to, or a question. Nothing is
applied until the user decides, and a dismissed pair of people never comes back. Every item
keeps who raised it and why.

At every session start Claude also receives the rules for keeping the map current: search
before adding, record decisions with their reason and author, link to goals, send the doubtful
to the inbox, and never edit the project's own files.

| Tool | Description |
|------|-------------|
| `review_list` | Items waiting for the user (call before adding, to avoid repeats) |
| `review_add` | Raise a question or a placement doubt (`node_id` + best guess); the user confirms |

### People (3 tools)

Every node and task can record its **author** — who decided or did it — separately from who
recorded it (you or Claude). People are shared across projects; you are always one of them.
Authors are given as a person id, an email, a name/alias, or `self`. Unknown names create a
person (flagged `auto_created`) so an attribution is never lost; fix duplicates by merging.

| Tool | Description |
|------|-------------|
| `person_list` | People, or only those who participate in a project |
| `person_upsert` | Create or update a person (name, aliases, emails) |
| `person_merge` | Merge a duplicate into another person (authorship and links move over) |

### Canvas (4 tools)

| Tool | Description |
|------|-------------|
| `canvas_get_state` | Read current canvas state (widgets, viewport, widget states) |
| `canvas_set_layout` | Declaratively set theme, background, and widget positions |
| `canvas_send_event` | Send a real-time event (`chat.inject`, `data.changed`, etc.) |
| `canvas_open_project` | Show a project's desktop (created on first use with its Kanban and graph) |

Every project has its own desktop: open it from the **+** of the desktop bar or a project's
**⋮** menu. Its widgets are scoped to the project (the Kanban hides the project list, the
graph shows only the project's nodes). Closing the tab keeps its layout for next time;
deleting the project removes its desktop.

---

## REST API

All endpoints are served by `elodyne-core` on port 3335.

### Knowledge graph — `/api/v1/knowledge`

```text
GET  /nodes              — list nodes
POST /nodes              — create node
GET  /nodes/:id          — get node
PUT  /nodes/:id          — update node
POST /nodes/:id/archive  — archive node
GET  /nodes/:id/edges    — outgoing links
GET  /nodes/:id/backlinks — incoming links
POST /links              — create relationship
DELETE /links/:id        — delete relationship
GET  /search             — full-text search
GET  /graph/full         — full graph
GET  /graph/local        — local neighborhood (n hops)
GET  /stats              — graph statistics
GET  /daily/:date        — get or create daily note
```

### Kanban — `/api/v1/kanban`

```text
GET  /tasks          — list tasks
POST /tasks          — create task
PUT  /tasks/:id      — update task
PUT  /tasks/:id/move — move to column
PUT  /tasks/reorder  — reorder tasks
DELETE /tasks/:id    — delete task
```

### Learnings — `/api/v1/learnings`

```text
GET  /          — list learnings
GET  /search    — search learnings
POST /          — create learning
PUT  /:id       — update learning
DELETE /:id     — delete learning
```

### Projects — `/api/v1/projects`

```text
GET  /          — list projects
POST /          — create project
GET  /:id       — get project
PATCH /:id      — update project
DELETE /:id     — delete project
POST /resolve   — resolve by id, path, or name

GET    /:id/roots             — list the project's folders
POST   /:id/roots             — add a folder (documents by default; returns warnings)
PATCH  /:id/roots/:root_id    — update path, label, index_documents, exclude
DELETE /:id/roots/:root_id    — remove a folder

GET    /:id/modules           — modules + relations
POST   /:id/modules           — create a module
```

### People — `/api/v1/people`

```text
GET   /            — every person (?project_id= → only participants)
POST  /            — create a person
PATCH /:id         — update name, aliases, emails
POST  /:id/merge   — merge into {"into": "<person id>"}
```

Nodes and tasks accept `author` (id, email, name or `"self"`; `null` clears it on update) and
filter with `?author_id=`. Created from the UI without an author, they are attributed to you.

### Activity — `/api/v1/projects/:id/...`

```text
GET  /activity          — events, newest first (?since&until&person_id&module_id&goal_id&unlinked&limit);
                          reads git in the background when new or stale (`importing: true` while it runs)
POST /activity/refresh  — import now; {"fetch": true} also runs git fetch
GET  /branches          — active branch heads, most recent first
```

### Home — `/api/v1/home`

```text
GET /home    every project with its progress, alerts and recent work by others, most urgent first
```

### Review inbox — `/api/v1/...`

```text
GET  /projects/:id/reviews    — open items (?state=open|accepted|dismissed|all)
POST /reviews/:id/resolve     — {"action": "accept" | "dismiss"};
                                person_merge: {"swap": true} keeps the other person;
                                placement:    {"goal_id", "module_ids"} (default: the suggestion)
```

### Goals — `/api/v1/...`

```text
GET    /projects/:id/goals   — goal tree with computed status
POST   /projects/:id/goals   — create {title, parent_id?, terms?, description?, due_date?, source?}
PATCH  /goals/:id            — edit; "status": "auto" returns to the computed status
DELETE /goals/:id            — delete (sub-goals move up)
POST   /goals/:id/activity   — link / unlink commits {shas, unlink?}
```

### Modules — `/api/v1/modules`

```text
PATCH  /:id   — rename / describe / change path globs
DELETE /:id   — delete (members kept, memberships removed)
```

Nodes (`/api/v1/knowledge/nodes`) and tasks (`/api/v1/tasks`) accept `module_ids` (ids or
names) and filter with `?module_id=`.

### Canvas — `/api/v1/canvas`

```text
GET  /state   — canvas snapshot
POST /layout  — apply layout
POST /event   — broadcast event
WS   /ws      — bidirectional canvas sync
```

### MCP — `/api/v1/mcp`

```text
GET  /sse      — MCP Server-Sent Events transport
POST /messages — MCP message endpoint
GET  /tools    — list available tools (JSON Schema)
POST /call     — call a tool directly (testing)
```

### Terminal

```text
WS /ws/terminal — interactive shell session (xterm.js ↔ portable-pty)
```

### Settings — `/api/v1/settings`

```text
GET /  — embedding configuration + whether semantic search is active
PUT /  — update it; verifies the provider with a probe embedding before activating
```

---

## Semantic search (optional, local)

By default `knowledge_search` is keyword-based (BM25). Enable semantic search to also find
notes that are phrased differently from the query:

1. Install [Ollama](https://ollama.com) and pull an embedding model:
   `ollama pull nomic-embed-text`
2. Open the **Settings** widget, choose **Ollama (local)** and save.

Embeddings are computed on your machine — no note leaves it, and no API key is involved.
The Ollama URL must be a loopback address (`localhost`, `127.0.0.1`, `[::1]`). Switching to
a different model clears the stored vectors (they aren't comparable across models); notes
regain semantic search as they are saved again. If Ollama is unreachable, search silently
falls back to keywords only.

---

## Stack

| Layer | Technology |
|-------|------------|
| Desktop shell | Tauri 2 |
| Frontend | React 18 + Vite 5 + TypeScript |
| State | Zustand |
| UI primitives | Custom CSS design tokens, no CSS framework |
| Terminal | xterm.js + @xterm/addon-fit |
| 3D / Canvas | Three.js (available), Canvas 2D |
| Drag & drop | dnd-kit |
| Backend | Rust 2021, Axum 0.8 |
| Async runtime | Tokio 1 (full) |
| Database | SurrealDB 2 (embedded, kv-surrealkv) |
| HTTP client | Reqwest 0.12 |
| Schema | Schemars 0.8 (JSON Schema for MCP) |
| Terminal pty | portable-pty 0.8 |
| Agent protocol | MCP over SSE |
| Canvas protocol | WebSocket (declarative layout) |

---

## Running locally

```bash
# Terminal 1 — backend sidecar
cargo run -p elodyne-core
# Listening on http://localhost:3335

# Terminal 2 — frontend
npm run dev
# → http://localhost:5180
```

As a Tauri desktop app (bundles the sidecar automatically):

```bash
npm run tauri dev
```

### Connect an agent via MCP

```bash
claude mcp add elodyne --transport sse http://localhost:3335/api/v1/mcp/sse
```

The agent now has read/write access to your knowledge graph, kanban, learnings,
projects, and full canvas control.

---

## Building a local production `.exe`

For a one-off production build (no CI, no signing) — useful to test a real
installer or a standalone `.exe` before pushing a release tag.

Tauri bundles `elodyne-core` as an external binary ("sidecar"), so it must be
compiled and placed in `src-tauri/binaries/` *before* running the Tauri build.

```bash
# 1. Build the sidecar in release mode
cargo build --release -p elodyne-core
```

```powershell
# 2. Copy it into src-tauri/binaries/ with the target-triple suffix Tauri expects
Copy-Item "target/release/elodyne-core.exe" `
          "src-tauri/binaries/elodyne-core-x86_64-pc-windows-msvc.exe" -Force
```

```bash
# 3. Build and bundle the desktop app (runs `npm run build` first automatically)
npm run tauri:build
```

Output:

| Artifact | Path |
|----------|------|
| Standalone `.exe` (no installer) | `src-tauri/target/release/elodyne.exe` |
| NSIS installer | `src-tauri/target/release/bundle/nsis/Elodyne Workspace_<version>_x64-setup.exe` |
| MSI installer | `src-tauri/target/release/bundle/msi/Elodyne Workspace_<version>_x64_en-US.msi` |

No signing keys required for a local build — `TAURI_SIGNING_PRIVATE_KEY` /
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are only needed to produce a signed
`latest.json` for the auto-updater (see *Releasing a new version* below).

---

## Releasing a new version

Elodyne uses GitHub Actions to build and publish releases automatically.
Pushing a version tag triggers the pipeline; the result is a signed Windows installer
and a `latest.json` file that the in-app auto-updater consumes.

### One-time setup (do this once per machine)

#### 1. Generate the signing key pair

```powershell
npx tauri signer generate -w ~/.tauri/elodyne.key
```

This creates two files:

- `~/.tauri/elodyne.key` — private key (keep secret, never commit)
- `~/.tauri/elodyne.key.pub` — public key (already embedded in `tauri.conf.json`)

#### 2. Add secrets to GitHub

Go to your repository → **Settings → Secrets and variables → Actions** and create:

| Secret name                          | Value                                  |
|--------------------------------------|----------------------------------------|
| `TAURI_SIGNING_PRIVATE_KEY`          | Contents of `~/.tauri/elodyne.key`     |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password entered during key generation |

> The public key is already committed in `src-tauri/tauri.conf.json` under
> `plugins.updater.pubkey`. Do not change it unless you regenerate the key pair.

---

### Publishing a release

#### Step 1 — Bump the version

```powershell
.\scripts\bump-version.ps1 0.2.0
# or for a pre-release (use numeric-only suffix — WiX MSI requirement):
.\scripts\bump-version.ps1 0.2.0-1
```

> The Windows MSI bundler (WiX) only accepts numeric pre-release identifiers.
> Use `0.2.0-1` instead of `0.2.0-beta.1`. The git tag and GitHub release
> title can still use the friendly name (e.g. tag `v0.2.0-beta.1`).

This updates the version in three files simultaneously:

- `src-tauri/Cargo.toml` (source of truth for the installer)
- `Cargo.toml` (workspace)
- `package.json` (cosmetic sync)

#### Step 2 — Commit, tag, and push

```powershell
git add src-tauri/Cargo.toml Cargo.toml package.json
git commit -m "chore: bump version to 0.2.0"
git tag v0.2.0
git push origin main --tags
```

Pushing the tag starts the GitHub Actions release pipeline automatically.

#### Step 3 — Wait for the build (~10 min)

The workflow (`.github/workflows/release.yml`) will:

1. Build the `elodyne-core` sidecar (Rust)
2. Build and sign the Tauri app (Windows installer `.msi` + `.exe`)
3. Create a **draft** GitHub Release with the installer and `latest.json`

Tags containing `beta`, `alpha`, or `rc` are automatically marked as pre-releases.

#### Step 4 — Publish the draft release

Go to **GitHub → Releases**, review the draft, edit the release notes if needed,
and click **Publish release**.

Once published, users who already have Elodyne installed will see an update prompt
the next time the app checks (on startup or via the updater plugin).

---

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `ELODYNE_PORT` | `3335` | Backend HTTP port |
| `ELODYNE_DB_PATH` | `~/.elodyne/core-db` | SurrealDB data directory |
| `VITE_SERVER_URL` | `http://localhost:3335` | Frontend → backend URL |

---

## Project structure

```text
crates/
  elodyne-memory/         — SurrealDB store and knowledge graph types

elodyne-core/
  src/
    routes/
      canvas.rs           — WebSocket + declarative layout API
      knowledge.rs        — Knowledge graph REST API
      kanban.rs           — Kanban REST API
      learnings.rs        — Learnings REST API
      projects.rs         — Projects REST API
      voice.rs            — Audio transcription
      mcp.rs              — MCP tool registry and dispatch
      mcp_sse.rs          — MCP SSE transport

src/                      — React + Vite frontend
  canvas/
    engine/               — Drag, resize, viewport physics
    layout/               — Zustand store, layout templates, persistence
    registry/             — Widget type registry
    renderer/             — Backgrounds, world renderer
  components/             — QuickBar, LayoutPicker, ConfirmDialog, Dock, Toast
  hooks/                  — Theme, opacity, SFX, STT, click-outside, toast
  widgets/                — All widget components (chat, knowledge, kanban, …)

src-tauri/                — Tauri shell
  src/
    lib.rs                — Sidecar launch, tray icon, Tauri commands
    tasks.rs              — Local SQLite tasks DB
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions, code conventions, and how to submit a PR.

---

## License

This project is licensed under the **MIT License** — see [LICENSE](LICENSE) for details.

**Dependency note:** The embedded database [SurrealDB](https://surrealdb.com) is licensed under the
[Server Side Public License (SSPL)](https://surrealdb.com/license). This applies to SurrealDB itself,
not to this project's source code.
