# Elodyne

**The ordered, connected memory of each project.**

Elodyne is a desktop app for people who work on software with an AI agent. Every project gets
its own desktop with a terminal opened in the project's folder. Behind it, Elodyne keeps what
git and loose files cannot: **who decided what, when and why, and how decisions, people,
modules and changes connect.** Agents such as Claude Code read and write that memory through
MCP and hooks, so nobody has to maintain it by hand.

It does not replace the project's files or the way the team works. It indexes them and points
back to them.

![Elodyne Workspace](screen.PNG)

> **Status.** The app is being reshaped around that idea. The product direction, the agreed
> data model and the list of what was removed are in
> [docs/requirements-draft.md](docs/requirements-draft.md). What this README describes is what
> exists today.

---

## The idea

Project knowledge ends up scattered: decisions buried in huge files, no quick way to see who
built a module, no trace of why a screen changed. A coding agent can read git and files, but
it has no place to keep the decisions, reasons and connections that are in nobody's code.

Elodyne is that place:

- **Memory graph** (SurrealDB) with people, projects, modules, decisions, ideas and tasks,
  connected by typed links.
- **Git, read-only.** Commits are imported from the project's folder and tied to people and
  modules by file paths. Elodyne never writes into the repository on its own: only when you save a file by hand in its editor (planned).
- **A review inbox.** What an agent is unsure about waits for one click instead of being
  guessed into the map.
- **Agents in the loop.** Claude Code gets the project context when a session starts and can
  save decisions as they are made.

---

## What it looks like

**One desktop per project.** Terminal in the project's folder, the history, the sources and the
conversations side by side.

![A project's desktop: terminal, history, sources and conversations](docs/images/desktop-overview.png)

**What was said stays with the conversation.** Next to the terminal, the saved items of the
conversation are grouped by kind (decisions, tasks, plan, questions). Open ones come first, and
each one goes back to the message where it was said.

![The terminal with the panel of what the conversation saved](docs/images/terminal-saved.png)

**The history, in time.** Decisions, conversations and commits on one timeline, with what is new
since the last visit and what still waits for someone.

![The history timeline next to the terminal](docs/images/history-timeline.png)

**How it connects.** The relations of any item as a graph, flat or in 3D: pick a node to fly to it,
open it, or walk the neighbourhood.

![The relations graph around a plan](docs/images/relations-graph.png)

**Your own look.** Notes and conversations floating over the Jarvis theme and background; the
themes (dark, light, jarvis) and the backgrounds are chosen in Settings.

![Notes and the conversations list over the Jarvis background](docs/images/jarvis-notes-conversations.png)

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────────┐
│  Desktop app  (Tauri 2 + React 18)                              │
│                                                                 │
│  Desktop tabs · layout picker · settings                        │
│                                                                 │
│   Terminal · History · Review · Conversations · Projects        │
│   Note · Settings                                               │
│                  floating widget canvas                         │
└────────────────────────────┬────────────────────────────────────┘
                             │ WebSocket (canvas sync, terminal)
┌────────────────────────────▼────────────────────────────────────┐
│  elodyne-core  (Rust + Axum — port 3335)                        │
│                                                                 │
│  REST API     Memory · Projects · People · Reviews · Activity   │
│  MCP          POST /mcp — tools for agents (Claude Code)        │
│  Hooks        Session start briefing                            │
│  Git reader   Read-only import of each project's history        │
│  Terminal WS  Interactive shell in the project's folder         │
└────────────────────────────┬────────────────────────────────────┘
                             │ Embedded
                    ┌────────▼────────┐
                    │   SurrealDB 2   │
                    │  (KV embedded)  │
                    └─────────────────┘
```

---

## Widgets

| Widget | Label | Description |
|--------|-------|-------------|
| `terminal` | Agente | The agent's seat: an interactive shell (xterm.js + pty via Rust) in the project's folder, with the side panel of what its conversation left in the memory. Main and project desktops |
| `shell` | Terminal | Only the shell, same engine, no side panel and nothing about conversations. Every kind of desktop |
| `note` | Nota | Freeform markdown note with autosave indicator |
| `settings` | Ajustes | App settings panel (embedding provider) |
| `history` | Historia | The project's memory over time: timeline, relations graph (flat or 3D), activity map, what waits for someone |
| `review` | Por revisar | The review inbox: what an agent saved with a doubt |
| `conversations` | Conversaciones | The project's Claude Code conversations, read-only |
| `projects` | Proyectos | Hub for the main desktop: every project and its conversations |
| `sources` | Fuentes | Drop a `.md` or `.txt` (meeting minutes, an email) into a documents folder of the project and save it as a source; "Analizar" asks Claude to extract decisions, tasks and what falls to you |

### History widget

- **Timeline** by when things happened (not when they were saved), commits grouped by person
  and day, with filters by kind and person and text search. Selecting something lights its
  thread: what is connected to it, up to three hops.
- **Activity map** above the list: a column per week for the last six months, commits as a
  bar and what was saved as dots by kind. Picking a week takes the list to it; it folds to a
  line and a dashed line marks your last visit.
- **Attention band**: three figures that filter the list — new since your last visit, saved
  with a doubt, and open. The last visit is kept on this machine, one per project.
- **Relations**: an entity's neighbourhood as a graph, flat (2D) or in 3D, with search, a
  guided tour, a date range and filters by kind.

Creating a project (**+** in the desktop tabs → *Nuevo proyecto…*) creates its desktop with a
terminal in the project's folder. All widgets support **drag**, **resize**, **minimize**,
**maximize**, **close** and **bring to front**.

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

The persistent bar at the bottom of the canvas:

| Control | Function |
|---------|----------|
| **Desktop tabs** | Switch between desktops; **+** opens a project's desktop, creates a new project or a free desktop |
| **Layout picker** | Apply a layout template or minimize/restore all |
| **Settings** | Theme picker, opacity slider, SFX toggle |

The **widget buttons** next to the tabs add a widget to the current desktop with one click (a singleton that is open is brought forward instead). Each desktop kind (main, free, project) offers only the widgets that belong on it; what does not fit goes behind **⋯**.

---

## Themes and backgrounds

### Themes

| Group | ID | Color | Description |
|-------|----|-------|-------------|
| Minimal | `dark` | #252526 | Default dark mode |
| Minimal | `light` | #d6ccc2 | Light mode |
| Minimal | `neo` | #00c8e8 | Neon cyan, dark |
| Minimal | `blossom` | #f4b8c8 | Soft pink, light |
| Minimal | `sage` | #a8d5b5 | Soft green, light |
| Minimal | `lavender` | #c5bce8 | Soft purple, light |
| Minimal | `sky` | #aecde8 | Soft blue, light |
| Animated | `jarvis` | #00d4f5 | Bright cyan JARVIS aesthetic, with the `jarvis` background |
| Animated | `orb` | #2288ff | Blue orb, with the `orb` background |
| Animated | `fire` | #ff5500 | Fire orange, with the `fire-orb` background |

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

Served at `POST /mcp` (MCP 2026-07-28 and the older `initialize` handshake; listed at
`GET /api/v1/mcp/tools`). Twelve tools; the server instructions (under 4,000 characters) tell
Claude when to use them. Design: `docs/requirements-draft.md` §4.5.

| Group | Tools |
|-------|-------|
| **Memory** | `entity_save` · `entity_find` · `entity_get` · `entity_delete` · `entity_link` |
| **Types** | `catalog_list` · `catalog_add` |
| **Review inbox** | `review_list` · `review_resolve` |
| **Git** | `commit_list` |
| **Projects** | `project_list` · `project_save` |

`entity_save` and `entity_find` are always loaded; the read-only tools are marked so Claude
Code can run them in parallel.

### Skills

Six step-by-step workflows over those tools, in `elodyne-core/skills/<name>/SKILL.md`:
`register-source` (a meeting, email or document into the memory), `answer-why`,
`save-decision`, `review-inbox` and `save-pending` (what a conversation left open or settled,
saved with its `session`; locally `/elodyne-save-pending`) and `resume-item` (pick up a saved item the
user hands over, e.g. "Retoma esto de Elodyne"). The same text reaches Claude two ways:

- **Over MCP** (Skills extension, MCP 2026-07-28) as `elodyne:<name>` — Claude Code shows them
  when the account enables MCP skills (Pro, Max or Ultra; Team and Enterprise when the
  organisation turns them on; not in `claude -p`).
- **Locally** in `~/.claude/skills/elodyne-<name>/`, installed by **Connect** in the app and
  kept in step with each Elodyne version. They work in every account and session.

---

## REST API

Base URL `http://localhost:3335`. Everything is local-only: the host must be loopback and a request
that comes from a web page other than the app's own (`Origin` header) is refused with 403, WebSocket
included. Agents, hooks and `curl` send no `Origin` and are not affected. To serve the UI from another
port while developing, start the server with `ELODYNE_ALLOWED_ORIGINS=http://localhost:<port>`.

| Area | Routes |
|------|--------|
| **Memory** | `POST /api/v1/entities` — save an entity (the app's terminal uses it to keep an idea) |
| **Health** | `GET /api/v1/health` · `GET /api/v1/system/info` |
| **Projects** | `/api/v1/projects` (+ `/resolve`, `/{id}`, `/{id}/roots`, `/{id}/roots/{root_id}`) |
| **History** | `GET /api/v1/projects/{id}/timeline` (by when things happened, commits grouped by person and day; `?attention=new|review|open` lists what waits for someone) · `/timeline/summary` (commits and what was saved per week by kind, what waits for someone, undated) · `GET /api/v1/thread` · `GET /api/v1/entities/{id}/graph?depth=1..3` (the neighbourhood as nodes and edges, up to 150) · `GET /api/v1/entities/{id}/connections` (`?archived=true` also returns what was archived) · `GET /api/v1/entities/{id}/detail` (its own fields, a person's emails, a component's folders, the latest commits of either) · `GET /api/v1/projects/{id}/entities?q=&kind=&limit=` (search: by name, alias, email, summary or full text; latest changed when empty) · `GET /api/v1/entities/{id}/content` (its full text, only on request) · `PATCH /api/v1/entities/{id}` (date, status — `active`, `done`, `superseded`, `archived` —, title, summary or full text; the kind never changes) · `DELETE /api/v1/entities/{id}` (for good, with its relations; only from the app) |
| **Activity (git)** | `/api/v1/projects/{id}/activity` · `/activity/refresh` · `/branches` |
| **Review inbox** | `GET /api/v1/projects/{id}/reviews` (items with their entity, the suggested components and the project's components) · `/reviews/count` · `POST /api/v1/reviews/{id}/resolve` |
| **Sources** | `POST /api/v1/projects/{id}/sources?root=&name=&subtype=` (the body is a `.md`/`.markdown`/`.txt` file: it is copied into the project's documents folder and saved as a source with its whole text; the same text twice is a 409) · `GET /api/v1/projects/{id}/sources` (the sources, with how many things came out of each) · `PUT`/`DELETE /api/v1/entities/{id}/used-in/{conversation}` (say a document was used in a conversation, or take that back; the document is never deleted) |
| **People** | `/api/v1/people` · `/api/v1/people/{id}` |
| **User / settings** | `/api/v1/user` · `/api/v1/settings` |
| **Claude Code** | `GET /api/v1/claude/status` · `POST /api/v1/claude/connect` |
| **Hooks** | `POST /api/v1/hooks/session-start` (the project briefing) |
| **Admin (development)** | `POST /api/v1/admin/reset` with the body `{"confirm": "reset"}` wipes every record; without it nothing is touched (`scripts/reset.ps1` sends it) |
| **Canvas events** | `/api/v1/canvas/ws` — data changed, agent activity, reset (server → app) |
| **Terminal** | `GET /api/v1/terminal/ws?session=<widget id>[&project_id=<id>][&resume=<uuid>[&fork=true]]` — the shell outlives the widget and is replayed on reattach; `resume` starts it by continuing a Claude Code conversation (only a UUID is accepted) · `DELETE /api/v1/terminal/sessions/{id}` ends it · `GET /api/v1/terminal/sessions/{id}/conversations` the Claude Code conversations that ran in that shell (the hook reports them through `ELODYNE_TERMINAL`) · `GET /api/v1/projects/{id}/conversations/{session}/messages?page=` a page of 40 of what was said in a conversation (Elodyne keeps its own copy, so it survives Claude Code compacting or deleting the file) · `…/messages/search?q=` searches it |
| **Conversations** | `GET /api/v1/projects/{id}/conversations` (the Claude Code conversations of the project's primary folder, read-only from `~/.claude/projects`: title, first and last message, branch, last activity, plus the conversation's entity id and how many things came out of it) |
| **MCP** | `POST /mcp` (agents) · `/api/v1/mcp/tools` · `/api/v1/mcp/call` (debug) |

---

## Semantic search (optional, local)

`entity_find` is keyword-based (BM25), and when no entity has every word it returns the ones
with some of them. Semantic search (embeddings) is being reconnected to the new memory model;
the provider is configured here:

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
| 3D / Canvas | Three.js (backgrounds), Canvas 2D |
| Backend | Rust 2021, Axum 0.8 |
| Async runtime | Tokio 1 (full) |
| Database | SurrealDB 2 (embedded, kv-surrealkv) |
| HTTP client | Reqwest 0.12 |
| Schema | Schemars 0.8 (JSON Schema for MCP) |
| Terminal pty | portable-pty 0.8 |
| Agent protocol | MCP over Streamable HTTP (spec 2026-07-28) |
| Canvas events | WebSocket (server → app) |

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
claude mcp add --scope user --transport http elodyne http://localhost:3335/mcp
```

The agent can now read and write the project memory. It never moves widgets: the app owns the layout. The app can also
do this for you: creating a project offers to connect Claude Code.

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
| `ELODYNE_MAX_SOURCE_BYTES` | `2097152` (2 MiB) | Largest text file taken as a source (never more than 4 MiB; the desktop app reads the same variable) |
| `ELODYNE_ATTACHMENTS_DIR` | `~/.elodyne/attachments` | Where images pasted into a terminal are kept |
| `ELODYNE_MAX_ATTACHMENT_BYTES` | `10485760` (10 MiB) | Largest pasted image |
| `ELODYNE_ATTACHMENT_TTL_DAYS` | `90` | Days a pasted image is kept (a conversation read later still shows it); swept at start and every 6 hours |
| `ELODYNE_ATTACHMENTS_MAX_TOTAL_BYTES` | `2147483648` (2 GiB) | Most that all pasted images may weigh together; the oldest go first |
| `VITE_SERVER_URL` | `http://localhost:3335` | Frontend → backend URL |

---

## Project structure

```text
crates/
  elodyne-memory/         — SurrealDB stores: entities and relations (with the type
                            catalog), projects, components, people, git activity,
                            review inbox, settings

elodyne-core/
  src/
    routes/
      entities.rs         — Project memory REST API (used by the app)
      history.rs          — The History widget: timeline, thread, connections
      projects.rs         — Projects and their folders
      activity.rs         — Git import and activity API
      reviews.rs          — Review inbox
      conversations.rs    — The project's Claude Code conversations (read-only)
      graph.rs            — The relations graph: an entity's neighbourhood
      people.rs           — People
      terminal.rs         — Terminal WebSocket (PTY)
      canvas.rs           — Events to the app (data changed, agent activity)
      hooks.rs            — Claude Code session hooks
      mcp.rs              — MCP tool registry and dispatch
      mcp_http.rs         — MCP endpoint (POST /mcp) and agent instructions
    agent_config.rs       — The global SessionStart hook; cleans hooks older versions left in projects
    git_reader.rs         — Read-only git access

src/                      — React + Vite frontend
  canvas/
    engine/               — Drag, resize, viewport physics
    layout/               — Zustand store, layout templates, persistence
    registry/             — Widget type registry
    renderer/             — Backgrounds, world renderer
  components/             — Desktop tabs, new-project dialog, onboarding, the bottom bar (widget buttons, tabs), toast
  hooks/                  — Theme, opacity, SFX, click-outside, toast
  widgets/                — terminal, history, review (Por revisar), conversations, projects (hub for the main desktop), note, settings

src-tauri/                — Tauri shell (sidecar launch, tray icon, updater)
docs/                     — Requirements draft and design notes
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
