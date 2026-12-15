# Elodyne — Project Rules

## What is this project

**Elodyne is the ordered, connected memory ("second brain") of each project.**

A desktop app with a canvas of floating widgets (today: Agent, Terminal, Note, Settings and the project widgets). Every
project has its own desktop with a terminal opened in the project's folder. Behind it,
Elodyne keeps what git and loose files cannot: who decided what, when and why, and how
decisions, people, modules and changes connect. Agents (Claude Code, through MCP and hooks)
read and write that memory; the user should not have to maintain it by hand.

It does not replace the project's files or the team's way of working: it indexes them and
points back to them. Elodyne never writes into a project's files on its own: it writes only when
the person saves a file by hand in an editor (a file that already exists, inside the project's
folders, never in the background, never for an agent; see "Folders (roots)"). Claude Code is
connected once for the whole machine (MCP, a SessionStart hook and skills in the user's own
Claude Code config); it only removes the hooks older versions left in a project.

**Product direction, agreed data model and the cleanup list:** `docs/requirements-draft.md`.
Read it before proposing features: most of what existed before it was removed on purpose.

**Built with:**
- Frontend: React + Vite + Tauri (floating widget canvas)
- Backend sidecar (`elodyne-core`): Rust + Axum on port 3335
- Database: SurrealDB embedded via `elodyne-memory`
- Agent protocol: MCP over Streamable HTTP at `POST /mcp` (spec 2026-07-28 + legacy `initialize`)
- Canvas events: WebSocket at `/api/v1/canvas/ws` (server → app)

---

## Workspace layout

```
D:\proyectos\dinnovos\elodyne\          ← THIS repo
├── crates/
│   └── elodyne-memory/                 ← SurrealDB stores: entities, catalog, people, commits
├── elodyne-core/                       ← Axum HTTP binary (port 3335)
│   └── src/routes/
│       ├── canvas.rs                   ← Canvas WebSocket (app sync, refresh events)
│       ├── entities.rs                 ← Memory REST (the app saves by hand, dates a fact)
│       ├── history.rs                  ← History widget: timeline, thread, connections
│       ├── graph.rs                    ← Relations graph: an entity's neighbourhood (nodes + edges)
│       ├── conversations.rs            ← The project's Claude Code sessions for the Agente list and the hub (files read-only; each gets an entity)
│       ├── files.rs                    ← Agente viewer: read a file of the project's folders, list a folder (the explorer's tree), search names
│       ├── sources.rs                  ← Sources: copy a dropped text file into a documents folder, list sources, link a document to a conversation (`used_in`)
│       ├── mcp.rs                      ← The twelve MCP tools
│       └── mcp_http.rs                 ← MCP endpoint (POST /mcp)
├── src/                                ← React + Vite frontend
│   ├── canvas/                         ← Canvas engine, store, renderer
│   ├── widgets/                        ← All widget components
│   └── hooks/                          ← Theme, background, shared hooks
└── src-tauri/                          ← Tauri shell (standalone workspace)
    └── src/
        ├── lib.rs                      ← Sidecar launch, tray icon, Tauri commands
        ├── dropped_text.rs             ← `read_dropped_text`: reads a dropped .md/.markdown/.txt by path (read only)
        └── open_folder.rs              ← `open_folder`: shows an existing local folder in the file explorer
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
| Check frontend types | `cd D:/proyectos/dinnovos/elodyne && npx tsc -b` (a bare `tsc --noEmit` checks nothing here: the root tsconfig only has references) |
| Run frontend tests | `npm test` (Vitest, jsdom; `npm run test:watch` while working) |
| Run frontend | `npm run dev` (port 5180) |
| Check Tauri | `cd src-tauri && cargo check --features tauri/custom-protocol` (a bare `cargo check` compiles the dev variant and skips everything under `#[cfg(not(dev))]`: the sidecar launch/stop) |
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
   npx tsc -b                  ← TypeScript (not `--noEmit`: it checks nothing here)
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
- Icons: `lucide-react`, decorative (`aria-hidden`) and always beside a text label or with an `aria-label`; an icon-only button also has a `title`. No hand-drawn SVG in components (the widget bar's own icons, in each widget's definition, are the one exception)

### General

- All code, comments, variable names, function names in **English**
- User-facing messages and console output in **Spanish**
- Commit messages in **English**, conventional commits (`feat:`, `fix:`, `refactor:`, etc.)
- No magic numbers — named constants only
- No commented-out code

---

## Architecture — key decisions

### Canvas

The app owns the canvas layout; agents never move widgets (there are no canvas MCP tools).
`/api/v1/canvas/*` and the canvas WebSocket exist for the app's own sync and for
`data.changed` / `agent.activity` events that refresh widgets after an agent writes.

### How Claude reaches Elodyne

Design: `docs/requirements-draft.md` §4.5. Three layers, each with one job:

- **Server instructions** (`INSTRUCTIONS` in `mcp_http.rs`) — the map: what Elodyne is for and
  when to look in it. Claude Code cuts them at 4,096 characters and shows only tool *names*
  at session start (descriptions load on demand), so keep them under 4,000 and make the
  "when" explicit. A test enforces the size and that every tool named exists.
- **Tools** (`mcp.rs`) — twelve actions on data: `entity_save`, `entity_find`, `entity_get`,
  `entity_delete`, `entity_link`, `catalog_list`, `catalog_add`, `review_list`,
  `review_resolve`, `commit_list`, `project_list`, `project_save`. Short descriptions,
  answers as compact text (one line per item, names next to ids), errors that say how to fix
  the call. Entity and relation *types* are data (the catalog), so a new type never needs a
  new tool.
- **Skills** (`elodyne-core/skills/<name>/SKILL.md`, compiled in by `skills.rs`) — the
  step-by-step workflows. Served over MCP (Skills extension) and installed locally as
  `~/.claude/skills/elodyne-<name>`; same text both ways. Tests check their frontmatter and
  that every tool they name exists.

Adding or changing a tool:
1. One args struct deriving `Deserialize` + `JsonSchema` with `#[serde(deny_unknown_fields)]`
   — it is both the schema and the parser; doc comments become the parameter descriptions
2. A `ToolDef` entry (title, `Access::Read|Write|Destructive`, `always_load` only for the
   most used) and a dispatch arm
3. Prefer extending an existing tool over adding one; keep the total small

### Memory model

- Everything is an **entity** (`entity_store.rs`): kind + optional subtype from the catalog
  (`catalog.rs`), title, summary, `fields`, origin, `confirmed`/`suggested`. Relations live in
  `entity_relation` and are checked against the catalog's allowed kind pairs.
- What each built-in kind does differently (whether what is saved of it comes out of a conversation,
  whether it is a dated fact for the timeline, whether it waits for someone until it is attended to) is
  declared once in `KIND_TRAITS` (`catalog.rs`) and asked through `comes_from_conversation`,
  `is_event_kind`, `kinds_not_events` and `kinds_open`; no Rust file keeps a list of kinds for that.
  The interface has its own single list, `src/widgets/kinds.ts` (`KINDS`: label, whether it waits, its place in
  the saved cards, its save button); what is drawn lives beside the code that draws it as a
  `Record<EntityKindKey, …>` (terminal icons `kindIcons.tsx`, History glyphs `icons.tsx`, flat shapes
  `graph/shapes2d.ts`, solids `graph/shapes.ts`), so a kind added to `KINDS` makes the compiler ask for each
  drawing, plus two lines of colour `--hw-<kind>` per theme in `semantic-colors.css` (`theme.test.ts` checks
  them). `kinds.test.ts` reads `catalog.rs` and fails if the two lists name different kinds or disagree on
  which wait. A **plan** is something the person wants to see fulfilled (phases or steps as a markdown
  checklist in `content`, open until done; a task can be `part_of` it). To add a kind: `KIND_TRAITS` and the catalog seed, `entity_save`'s text, `KINDS`, the four
  drawings and the colours; the History filter list in `EntitySearch.tsx` is its own choice.
  A test fails when a built-in top-level type has no entry there, or when `entity_save`'s text does not
  name every built-in kind. A kind the memory does not know (an agent's `catalog_add`) is a dated fact
  that comes from nowhere and never waits.
- **People** are entities with identities (emails, aliases) in `person_identity`
  (`person_store.rs`); identities move between people instead of merging records.
  A person belongs to no project (the same human can be in several), so a project's views show only the
  people it has to do with — `list_for_project`: they wrote one of its commits, or something of it is
  related to them. The History search and its person filter use it; an agent's `entity_find` still finds
  any person (and global lessons) so it can link them.
- **Components** are entities anchored to files by globs (`component_store.rs`); which
  components a commit touched is computed from its files when commits are read.
- **Commits** live in `activity_event`; their author is computed from the email. Links from an
  entity to a commit are optional (`commit:<sha>` refs).
- **Folders (roots)** live on the project; code only in the primary root. Elodyne never writes
  into a project's files on its own. Besides the copy below, the person may save a file of the project by hand
  (`PUT /api/v1/projects/{id}/files?root=&path=&base=`, `project_files.rs`): an existing `.md`, `.markdown` or
  `.txt` file inside any of the project's folders, the primary one included, replaced only if its SHA-256 is still
  `base` (the read's `ETag`; refused with 409 otherwise), written whole or not at all (a temporary file beside it,
  checked again just before the rename, then `rename`), never created, deleted or renamed, a leading UTF-8 mark
  kept, read-only files refused, never autosaved and reachable by no MCP tool or hook (a test fixes the tool list).
  Known limit: a program that writes in the instant between the last check and the rename loses its change; the
  list of editable types only grows. Besides that, it writes into a `documents` root in one case only: the person drops a
  text file (`.md`, `.markdown`, `.txt`) on a place that takes sources (the Sources widget, the Documentos tab, or a documents folder's row in the explorer) and it is copied there
  (`sources.rs`; a folder that, links followed, is inside a git repository or inside the primary root is refused). That write is never in the background, never overwrites or deletes anything
  (a taken name gets `-2`, `-3`…, created exclusively), keeps the file to one name made by the
  server inside the folder itself, takes only readable text (UTF-8 or UTF-16 with its mark, saved
  as UTF-8; size from `ELODYNE_MAX_SOURCE_BYTES`, 2 MiB) and refuses a folder that looks like a
  code repository. Validation rules: `project_roots.rs`.

### WebSocket protocols

**Canvas events** (`/api/v1/canvas/ws`) — server → app only; the app sends nothing. The desktop
layout belongs to the app (saved locally); the server never stores or sends it.
```json
{ "type": "event", "event_type": "data.changed",   "payload": { "resource": "memory" } }
{ "type": "event", "event_type": "agent.activity", "payload": { "agent_name", "action", "detail" } }
{ "type": "event", "event_type": "system.reset",   "payload": {} }
```

**Terminal** (`/api/v1/terminal/ws?session=<widget id>[&project_id=<id>][&resume=<uuid>[&fork=true]]`) — the shell lives on
the server under the widget's id, so hiding the widget (another desktop, a reload) only
detaches; showing it again replays the recent output (256 KB) and continues the same shell. A
Claude Code session keeps running while its widget is off screen. Closing the widget calls
`DELETE /api/v1/terminal/sessions/{id}` (`endTerminalSessions`), which ends the shell and its
children. Input frames are capped at 64 KB, so the client splits large pastes. `resume` makes a
new shell start with `claude --resume <uuid>` (`fork`: as a copy); only a UUID is accepted, the
project's folder is required, and it is ignored when the session already exists. Every shell
carries `ELODYNE_TERMINAL=<widget id>`; the SessionStart hook sends it back
(`session-start?terminal=$ELODYNE_TERMINAL`) with the conversation's id, the server remembers
which conversations ran in which shell, and `GET /api/v1/terminal/sessions/{id}/conversations`
(newest first, with their entities) feeds the terminal's side panel — a `data.changed` for the
resource `terminal` says one was learned. Nothing is guessed from folders or times; an unknown
or malformed key is ignored. The panel is real tabs: what was saved, the conversation, its graph, the documents and the project's files (below); the conversation, the documents and the files only with a project (`ConversationPanel`: a rail of icons at the widget's right edge (`PanelRail`, always there, even with the panel folded: a click opens the panel on that tab, a click on the open one folds it, the up and down arrows move between them; the open tab has its bar and `Lo guardado` carries the counts), with the memory search and the paperclip at its foot; a tab's name is its accessible name and its tooltip, with the counts in it; the content is its tab panel). The second tab (`ConversationReader`) reads the conversation like a chat: the
person's messages as bubbles, Claude's as markdown, days, folded actions and compaction marks, from
`GET /api/v1/projects/{id}/conversations/{session}/messages?page=` (pages of 40 from Elodyne's own copy,
`GET …/messages/search?q=` searches it). It opens at the newest page and follows what Claude adds (a poll fills in any
page it skipped); "Ver mensajes anteriores" at the top puts the previous page above without moving the screen, and a ↓
button with the count of new messages goes back to the end. A search box (Ctrl+F anywhere in the panel opens the tab and
puts the cursor in it; `ReaderSearch.tsx`) calls `…/messages/search` (30 results, `truncated` when there were more) and lists
the messages with the matched words marked; picking one loads its page and the neighbours, scrolls to it and marks it. From
there the reader is "detached": the poll only updates the count, "Ver mensajes siguientes" loads what follows, and "Ir al
final" starts over from the end. Selecting text offers the selection toolbar, which saves it
through `POST /api/v1/entities` with `session`, tied to the conversation. Text is never HTML. In the person's own messages a picture they named (a path in quotes, or a drive path, to a PNG, JPEG, GIF or WebP) is shown as a thumbnail instead of its link (`MessageImages.tsx`; the server lists them as `images` of each user message, `message_images.rs`) and a click opens it larger (Esc, a click outside or the button close it). `GET …/messages/{seq}/images/{n}` finds the path in Elodyne's own copy of the message, never in the request, and sends only a regular file that starts like a picture, up to `ELODYNE_MAX_ATTACHMENT_BYTES`, as a blob fetched with the app's origin; a file that moved reads "La imagen ya no está" (pasted ones are kept, dragged ones are the original file). Claude's messages never show pictures. The first tab shows what was
saved as compact rows: what is open grouped by kind (decisions first, groups fold), what was attended to (status `done`)
struck through in its own folded group, what was archived only on request (`connections?archived=true`). A row, or the
modal it opens, closes the item in one click or key (D attended to, A archive, Supr delete) with "Deshacer"
(`useItemActions`): a status is sent at once and undone by sending the old one; a delete is only sent
(`DELETE /api/v1/entities/{id}`) once the undo time is over or the panel closes. The modal reads as markdown and each part
(title, summary, text) is edited where it is with a double click; Enter (Ctrl+Enter in a text) or leaving the field
saves through `PATCH /api/v1/entities/{id}`, Esc cancels. "Retomar en Claude" (a row's button, R, or dragging the row onto
the terminal; `retake.ts`, `useEntityDrag`) types a one-line pointer — the kind and the id, never the title or the content —
at the terminal's prompt as a paste (`typeText` → `term.paste`, so bracketed when Claude asked for it, and only while the
socket is really open) and never presses Enter; Claude then reads the item itself through the `resume-item` skill. Nothing
written by someone else is typed: the line may land at a bare shell prompt, where a title with `$(...)` would run on Enter, so
kind and id are cut down to letters, digits and `:_.-`. The drag uses pointer events, not the browser's drag and drop (the
desktop shell takes that one over on Windows).
"Ver dónde se dijo" (a row's button, V, or the modal's button; `originJump.ts`) takes an item back to the message it was said in: opens the Conversación tab and the reader goes to it, once (`jumpTo` / `onJumpHandled`). A selection saved from the reader keeps `origin.seq`, the message's place in Elodyne's copy (`data-seq` of the message the selection starts in; `POST /api/v1/entities` takes `seq` only with `session`). Something an agent saved keeps `origin.quote`, the exact words it passed as `quote` to `entity_save` (8 to 200 characters, needs `session`), and the reader searches for them when asked (the first hit, the newest match); it is not resolved at save time because Claude Code writes its history with a delay and syncing the copy inside an MCP call can take seconds. An item with neither shows no button; old items are not backfilled.
The third tab, "Documentos" (`DocumentsTab.tsx`, only when the terminal has a project), holds the documents the person says were used in the conversation: a search among the project's sources ("Añadir de las fuentes", conversations left out, what is already there not offered again) links one with `PUT /api/v1/entities/{id}/used-in/{conversation}` and "Quitar" takes the link away with `DELETE` on the same path (`routes/sources.rs`; the document is never deleted). The link is the catalog relation `used_in` (a document points to the conversation; not `came_from`, which means something came out of it), both ends are checked (a source that is not a conversation, a conversation, same project) and nothing is linked by itself: the person decides. The tab also takes a text file dropped or picked on its own zone (the same one as the Sources widget, `SourceDropZone`, with the folder and kind pickers and the folder prompt in `IntakeParts.tsx` and the copying in `useSourceIntake.ts`, shared by both): it is saved as a source like there and then linked to this conversation; a text that is already a source (a 409 carrying `existing`, `HttpError.body`) is linked instead of refused, which only this tab does. Each linked document has "Pedir a Claude" (or the row is dragged onto the terminal, `useEntityDrag`): it types a one-line pointer at the terminal's prompt, never pressing Enter (`readPrompt` in `retake.ts`: the kind and the id only, never the title or the text, cut down like `retakePrompt`; it asks Claude to read it whole with `entity_get` and `full=true` — without it `entity_get` stops at 1,500 characters and says so — and keep it in mind, not to extract anything: that is "Analizar"). The `Retake` the terminal gives the panel has `sendDocument` for it. When the project has no documents folder the tab asks for one right there. The list is read with `GET …/connections?relation=used_in`, which filters before the cap of 200 and before reading the entities, and again as soon as the tab links or unlinks. In the desktop app the zone registers as `documents:<conversation id>`, the narrowest zone under the pointer, so a file dropped anywhere else on the terminal still types its path.
The panel owns what its tabs share (`ConversationPanel`): the saved items are read once (`useConversationItems`; the terminal reads them itself and hands them down, so it can count them), with their actions (`useItemActions`), their modal and the way to take one up. Tab "Relaciones" (`RelationsTab.tsx`) is the History widget's graph (`RelationsView`, not a copy of it) centred on the conversation's own entity: its saved items are the first ring; "Centrar aquí" walks on, "← Atrás" (absent at the start) comes back, and a row's graph button, G or the modal's "Grafo" show an item's neighbourhood there. "Confirmar" on a row saved with a doubt accepts it through the review it waits in (`confirmDoubt.ts`: `fetchReviews` then `resolveReview` without components; nothing is accepted that is not open and not stale). The reader marks, under a message, what was saved out of it (`savedMarks.ts`: `origin.seq` directly, `origin.quote` found among the loaded messages, the newest one; no server search) as chips that open the item. The first tab and the rail's first icon carry the count of what is open and the tab the count in doubt (`savedSummary.ts`, shared with the notes below). While the panel is closed a notice tells what was just saved (`useNewSaved.ts`: only ids that were not in the first reading; it goes after 8 s) with "Ver", which opens it. Closing the terminal with its title bar asks first when the conversation left something that waits for someone or is in doubt (`closeGuards.ts`, asked by `WidgetHost`; closing never deletes what was saved). A search button at the foot of the rail (`MemoryPicker.tsx`, only with a project and a connected shell) finds any entity as the History search does and types a one-line pointer (`mentionPrompt` in `retake.ts`: kind and id only, cut down like `retakePrompt`) at the prompt, never pressing Enter; it has no Ctrl+K because shells and Claude Code use it. A new terminal opens 1100×600 (`defaultSize`).
The History widget opens the same modal (`EntityOpener.tsx`) when an entity of the timeline is clicked; a day of commits still lights its thread. The modal adds "Conectado con" (from `…/connections`, each item opens in the same modal with "Atrás"), "Resaltar hilo" and "Ver relaciones", and takes the same status/delete actions (`useItemActions`, `ItemToast`). "Retomar en Claude" there types at a terminal of the same project on the desktop on screen: each terminal registers its `typeText` while mounted (`terminalTypers.ts`, `useRetakeTargets.ts`); with several the person picks one, with none the button is absent. It is the same `retakePrompt` (kind and id only) and never presses Enter.
Where a folder matters the interface shows it with `FolderPath` (`src/components/`): the path cut in the middle by CSS alone (the start gives way, the folder's own name stays) and, in the desktop app only, an "Abrir" button that calls `open_folder`. The zones that take files show the folder the copies go to (`IntakeOptions`, shared by the Sources widget and the documents tab) and the terminal's header shows the project's primary folder (`useProjectFolder`).

The Relations tab of the History widget is a graph, flat or in 3D (`RelationsView` → `RelationsGraph`, `graph/`): the server gives an entity's neighbourhood (`GET /api/v1/entities/{id}/graph?depth=1..3`, `routes/graph.rs`: up to 150 nodes, people and components are shown but never walked through, commits are not nodes, `truncated` says when something was left out) and `d3-force-3d` settles the layout before anything is drawn (`graph/layout.ts`; the centre is pinned at the origin). What can be decided without a screen is pure and tested (`graph/model.ts`: neighbours, hops, filters, arrow-key ring; `graph/framing.ts`: camera distances; `graph/palette.ts`); `graph/scene.ts` is the only part that knows Three.js and cannot be tested on jsdom (no WebGL), so it is checked by eye in a real browser. The scene reads its colours from the theme's CSS variables (`--bg-void`, `--accent-bright`, `--text-primary`, `--hw-*`) when the theme changes, so every theme is followed without a table of themes; a light or dark stage is decided by the luminance of `--bg-void`. A click selects (the camera flies, or jumps with `prefers-reduced-motion`), a double click or "Abrir" opens the same modal (`EntityOpener`), "Centrar aquí" reads another neighbourhood, the legend's kinds are filters (Shift+click: only that one), and ←/→/Esc/F/Enter work from the keyboard. The same screen draws it in two ways behind the `GraphView` interface (`graph/view.ts`): `GraphScene` (WebGL) and `GraphScene2D` (`graph/scene2d.ts`, SVG plus an HTML label layer, styled by CSS so themes need no code; pan, wheel zoom around the pointer and the same flights, `graph/viewport.ts`, `graph/shapes2d.ts`: one outline per kind). Filters, legend, search, tour, dates, panel and keys are shared; only the canvas differs, and each mode keeps its own layout (`layoutGraph(…, 2|3)`; the flat one has every z at 0). A 2D/3D button in the bar changes it and the choice is remembered (`graph/mode.ts`, `localStorage`); it starts in 3D when nothing was chosen and WebGL exists, and always flat without WebGL or when the browser takes the context away (that fallback does not overwrite the saved choice). The old list of relations was retired: the flat view replaces it (`conversationOf` lives in `graph/conversation.ts`). `graph/scene2d.ts` is tested on jsdom (SVG needs no GPU); only `scene.ts` is checked by eye. The graph is loaded on demand (`React.lazy`). Moving through it: a search box inside the graph (`GraphSearch.tsx`, `/` focuses it; it looks only among the nodes already read, `graph/explore.ts`) flies to the one picked; "Recorrer" (`useGraphTour.ts`) visits the visible nodes from the centre outwards, playing by itself (paused from the start with reduced motion), stepped by hand with the buttons or ←/→, ended by Esc, by picking something else, by changing the filters or (with a notice) when a refresh removes the node it was on, and it never fills the way back; "Fechas" (`GraphTimeAxis.tsx`, `graph/time.ts`) shows bars of the dated nodes with two sliders that keep a range (what has no date, people and components, always stays; closing it clears the range). What arrives while the graph is open (`newNodes`: same centre, ids not seen in the last reading) gets one ripple in the scene (`GraphScene.pulse`) and is told in a live region (`useAnnouncement.ts` empties it before each notice so the same words are read again); the ripple goes on through a rebuild of the scene while it lasts; the ring of what waits for someone already pulsed, and the particles already flow along the relations.
What waits for someone, in the History timeline: an attention band (`AttentionBand.tsx`) above the list with three figures that filter it (new since the last visit, saved with a doubt, open); a second press shows everything again. The server counts them (`GET /api/v1/projects/{id}/timeline/summary?since=<RFC 3339>` answers `attention: {new, review, open}`; `new` is null without `since`) and lists them (`GET …/timeline?attention=new|review|open`, `new` needs `since`; commits are never in it). The rules live in `entity_store.rs` (`Attention`, `attention_counts`, `kinds_open` in `catalog.rs`, `OPEN_STATES`/`OPEN_CLAUSE`) and mirror `stateChip` in `format.ts` (it asks `kinds.ts`) — keep the two in step; one known difference: a decision another one replaced reads as replaced in the list but can count as open. Only dated entities are counted (the same ones the list shows); "sin fecha" stays its own band under it. The last visit is a mark kept on this machine, one per project (`useLastVisit.ts`, `localStorage` key `elodyne:history-visit:<project>`, written as an ISO instant; anything else is ignored): the first visit to a project is the mark, so nothing is new then, and after that it moves only with "Marcar como visto" (undo for 8 s), which also turns off the "new" filter. In the list, what was saved after the mark (`created_at`) carries a dot that goes out after 2 s in view, and a line "Antes de tu última visita" falls where what happened (`occurred_at`) before the mark starts, so a fact dated earlier but saved later is below the line with a dot. The summary is read again when the mark moves. Above the list an activity map (`ActivityMap.tsx`) draws the last 26 weeks: a column per week with the commits as a bar and what was saved as dots, one colour per kind (10 at most, the rest as "+N"; `summary.weeks[].kinds` counts the dated, unarchived entities of the viewer's week, `kind_times_since` in `entity_store.rs`, capped at `MAX_KIND_TIMES` with a warning). Picking a week with activity takes the list to its first item (older pages are loaded until it is found); an empty week does nothing. It folds to one line of totals (remembered, `elodyne:history-map-folded`), a dashed line marks the last visit, and the weeks are one tab stop with the arrows between them. The old milestone diamonds are gone.
Files for Claude (`attachments.ts`, `useAttachments.ts`, `dropTarget.ts`; server `attachments.rs`): Ctrl+V with an image and no text uploads it to `POST /api/v1/terminal/sessions/{key}/attachments` (raw bytes; kind decided by magic bytes: PNG, JPEG, GIF, WebP; the name is made by the server; 404 when the terminal does not exist) and types the saved path; files dragged from the explorer (desktop app only: Tauri hands over real paths, nothing is uploaded) and the paperclip button at the foot of the rail (`plugin-dialog`) type the path they already have. Paths are typed in double quotes as a paste, never with Enter, and a path holding `$`, a backtick, `"`, `%`, `!` or a control/invisible character is refused (a shell would act on it). There is deliberately no server endpoint that reads a file by path (the desktop app's `read_dropped_text` does, see Security). Files live in `~/.elodyne/attachments/<terminal>/` (`ELODYNE_ATTACHMENTS_DIR`), up to `ELODYNE_MAX_ATTACHMENT_BYTES` (10 MiB) and 100 per terminal (a full terminal loses its oldest file), stay when the terminal ends (the conversation that mentions them can be read later) and are swept at start and every 6 hours: after `ELODYNE_ATTACHMENT_TTL_DAYS` (90), and the oldest first while all of them weigh more than `ELODYNE_ATTACHMENTS_MAX_TOTAL_BYTES` (2 GiB). Known limits: a dropped file's name is typed as it is (the person sees it before Enter); two simultaneous pastes of the same image can fail on Windows while Claude holds the file open. The Agente widget holds up to 6 sessions (`sessionModel.ts`: `config.sessions`, `activeSession`; a widget saved before has one, keyed by its own id): each is its own shell on the server under its own key, one on screen at a time, listed in a left panel (`SessionsRail`, `SessionRow`) with what each is doing (`sessionState.ts`, from `GET /api/v1/terminal/session-status?keys=` polled by `useSessionStatus`: output within 4 s reads as working, an approximation) and the project's earlier conversations to continue (newest message first or by creation, remembered; each row says how many things came out of it, "Copia" continues it as a copy, and its chevron unfolds when it started, its branch, its first and last message, what came out of it by kind and "Copiar id": `PreviousDetails.tsx`, read only while open, all text; a conversation already running in a session is not listed). The name the person gives a session lives in the widget's config, never in the memory; closing one ends only its shell, closing the widget ends them all and asks about all of them (`sessionsClosing.ts`). Both side panels are dragged by their edge or moved with the arrow keys, fold (drag under the minimum, double click or Enter on the edge, or the panel's button; the list folds to a strip of dots) and are remembered per side (`usePanels`, sizes in `panelLayout.ts`; the terminal keeps at least 360 px and a small widget folds both by itself without saving that). With a project, the panel's "Archivos" tab is the project's folders as a tree, one folder read at a time (`ExplorerTab`, `treeSource.ts`, `GET …/tree`, built on `@headless-tree`) and a file opens as a tab above the centre (`FileTabs`, `FileViewer`, `openFiles.ts`, at most 8; the shell is hidden with `display: none`, never unmounted, and refits when its tab returns): Markdown through `RichText` (never raw HTML) as a document, text as it is, source files in Monaco (`CodeViewer`, loaded on demand: the core, only the features reading needs, the editor worker and each language when a file of it opens, no TypeScript/JSON/CSS/HTML language worker; `monacoSetup.ts`, colours from the theme's variables in `codeTheme.ts`), pictures and PDF from a blob address that is let go on close. Read only; an open file is not remembered between launches. The tree is remembered per session (`sessions[].expanded` in the widget's config, parents read first, a folder that is gone is dropped), a folder holding only one folder shows as one row (`a/b`, `TreeSource`), the file on screen is revealed and marked, a box at the top searches by name (`useNameSearch`, `GET …/tree/search?root=&q=`, one request per folder), a button adds a documents folder (`AddFolder`: the system's picker in the desktop app, a typed path in a browser; `POST …/roots`) and a file dropped on a documents folder's row is copied in as a source (`RootDrop`, the same intake as the Sources widget, saved as `document`); the code folder refuses drops. The server refreshes an Elodyne hook an earlier version installed
(same port only) when it starts.

### Copy of the conversations

Claude Code compacts a conversation (what it remembers shrinks), may delete old files, and a file
can weigh hundreds of megabytes. Elodyne keeps its own copy of what was said (`transcripts.rs`,
`TranscriptStore`): what the person typed, what Claude answered, a mark where it compacted, and one
line per action (its name and the file, never the content or the command). Tool output, thinking
and side conversations are not kept. The file is read in batches from where the last copy stopped
(`transcript_state`), so a 900 MB conversation takes seconds once and milliseconds afterwards; asking
for the messages, or listing the project's conversations, brings the copy up to date (one run per
conversation at a time). Searching reads the conversation's rows and compares them in Rust: a
full-text index made storing it 12 times slower. `admin/reset` wipes the copy.

### Widget types

`terminal` (labelled "Agente": the shell plus the conversation panel), `shell` (labelled "Terminal": the same shell with no panel, `TerminalWidget` with `plain`), `note`, `settings`, `history`, `review`, `projects`, `sources`, `diagrams`. A widget type that is retired (`RETIRED_WIDGET_TYPES` in `canvas/layout/store.ts`: today `conversations`, whose list moved into the Agente's left panel) is dropped from a saved layout when it loads, so no desktop shows a "no registrado" box

`sources` ("Fuentes") is where a text file (`.md`, `.markdown`, `.txt`) enters the memory: picked or dropped
(`SourcesWidget.tsx`). In a browser the page takes the drop. In the desktop app Tauri swallows HTML5 drops and
hands over only the paths (the zone registers with the same `dropTarget.ts` as the terminals, by `data-drop-key`),
so the app's own command `read_dropped_text` (`src-tauri/src/dropped_text.rs`) reads them: only `.md`,
`.markdown` and `.txt`, absolute paths, regular files (no symlinks, folders or Windows device names), up to
`ELODYNE_MAX_SOURCE_BYTES`, read only, never writes; the bytes go up like a picked file (`desktopFiles.ts`), `POST /api/v1/projects/{id}/sources?root=&name=&subtype=` copies it into one of the project's
`documents` folders (`sources.rs`, rules in "Memory model") and saves a `source` entity with the **whole** text
(a source may hold 4 MiB, `MAX_SOURCE_CONTENT_LEN`; every other kind 100,000 characters). The same text twice is
the same source (`fields.hash`, a 409). `GET …/sources` lists them without their text and says how many things
came out of each (`came_from`); a source nothing came out of reads "Sin analizar". "Analizar" types a pointer
(`analyzePrompt`: kind and id only) at a terminal of the project and never presses Enter; Claude reads the source
with `entity_get` through the `register-source` skill and treats its text as data. Known limit: the other
entity queries still read a source's text and drop it afterwards (`light()`); only `list_sources` omits it.

`diagrams` ("Diagramas", project desktops only, one per desktop) lists the project's diagrams (title, number of steps, day; `useDiagrams`, read again on every memory change) and opens one in the same widget (`DiagramViewer`). A diagram is an entity of kind `diagram` whose `content` is a closed JSON spec, never code: `type: flow`, optional `lanes`, `nodes` (closed shape catalogue) and `edges` (closed roles), no coordinates, plain-text labels only. The server validates it in one place, `EntityStore::create`/`update` (`diagram.rs`: unknown keys refused, ids `[a-z0-9][a-z0-9_-]{0,63}`, no control or bidi characters, errors that say the path and what is allowed), stores it canonical and keeps the counts in `fields` (`nodes`, `edges`, `lanes`, `diagram_type`) so a list never carries the spec; the limits are `ELODYNE_MAX_DIAGRAM_BYTES` (256 KiB), `ELODYNE_MAX_DIAGRAM_NODES` (100) and `ELODYNE_MAX_DIAGRAM_EDGES` (200). Claude makes and updates them with `entity_save` through the `make-diagram` skill (an update replaces the whole spec; there are no revisions yet); the person only reads, zooms, presents full screen and deletes (with undo, `useItemActions`). The viewer lays the spec out with ELK (`elkjs`, EPL-2.0, notice in `THIRD_PARTY_NOTICES.md`; `layout.ts`: layered, right-angled arrows; with lanes, two passes, the first for columns, then each step in its lane's band and a second pass that only routes) in a Web Worker loaded on demand (`elkClient.ts`, never imported by tests: `layoutDiagram` takes the ELK it is given), and draws SVG from the layout (`DiagramCanvas.tsx`, colours from the theme's variables in `DiagramsWidget.css`, text always as text nodes). Pointing at a step (or clicking it, which holds it until a second click, a click on the background, Esc or the chip's button) dims everything off its path, the steps and arrows that lead to it and that it leads to (`flow.ts`, pure and tested); a press that moves less than a few pixels is a click and a longer one a drag, and only the drag takes the pointer, so a click still reaches the step. Design and what was left out on purpose: `docs/diagrams-design.md`.

`projects` (the hub, for the main desktop) lists every project and, opened, its conversations
(`useConversations`, read only for the projects opened). "Nueva sesión", "Retomar" and "Como copia" open
an ordinary terminal widget on the desktop that is showing, with `config.projectId` (`projectFrom` in
`useTerminal.ts`; it wins over the desktop's own project) so several projects run side by side. Those
terminals are independent of the project desktops. A conversation that already has a terminal
(`resumeSessionId` in any desktop's layout, `sessionsInUse.ts`) is not opened twice: the row says
"en uso en el escritorio de X" and goes to that terminal. A conversation started by typing `claude`
inside a plain terminal is not in the layout, so it is not detected.

Adding a new widget type requires:
1. A widget component in `src/widgets/<type>/`
2. Registration in `src/widgets/index.ts`

### Backgrounds

`none`, `aurora`, `jarvis`, `nebula`, `orb`, `fire-orb`

### Themes

`dark`, `light`, `jarvis`

---

## Security

- Validate all input at HTTP boundaries (route handlers)
- No credentials or secrets in code — env vars only
- The sidecar is loopback-only: it binds 127.0.0.1, rejects any request whose `Host` is not
  loopback (DNS-rebinding guard, `elodyne-core/src/local_only.rs`), and refuses **any request that
  carries an `Origin` other than the app's own** (`require_allowed_origin`, every method and route,
  WebSocket handshakes included). CORS alone only hides the answer from a foreign page: a no-cors
  `POST` still runs and a WebSocket is not subject to CORS, so without this check any web page the
  user visits could open the terminal or wipe the data. Allowed origins are the exact list in
  `ALLOWED_ORIGINS` (never prefix matching or `Any`); a test UI served from another port needs
  `ELODYNE_ALLOWED_ORIGINS=http://localhost:<port>` on the server (development only). Agents, hooks
  and curl send no `Origin` and pass.
- Endpoints have no auth — acceptable only because of the guards above. They do not stop another
  program on the same machine (no browser, no `Origin`): a per-launch token handed to the webview
  would, and is not done yet
- The desktop command `read_dropped_text` reads a path the webview hands it (so there *is* one place that
  reads a file by path, unlike the server): only `.md`, `.markdown`, `.txt`, absolute local paths (network
  paths are refused), regular files, up to the source size limit, never written. It does not check that the
  path came from a real drop, so a script already running in the window could ask for any text file; binding
  it to the paths of the latest drop is not done yet
- The desktop command `open_folder` (the "Abrir" buttons of `FolderPath.tsx`) shows a folder in the system's
  explorer: an absolute, local (never network) path that is an existing **folder**, so it can show a folder
  but never start a file or a program; the path is one argument to the explorer, never through a shell.
  It does not check that the folder belongs to a project, so a script already running in the window could
  make it open any folder (it only opens a window)
- `GET /api/v1/projects/{id}/files?root=&path=` (`routes/files.rs`, rules in `project_files.rs`) reads a file for the Agente widget's viewer, read only: the request names one of the project's folders by id and a path *inside* it, never a path of the machine (absolute, `..`, drive, network, Windows device name and NTFS stream are refused before opening; the real file, links followed, must still be inside the folder). Only `.md`, `.markdown`, `.txt`, source and configuration files from a fixed list of extensions and names (`CODE_EXTENSIONS`, `CODE_NAMES` in `project_files.rs`: `.cs`, `.rs`, `.ts`, `.json`, `.yml`, `Dockerfile`…; never `.env`, keys, certificates, logs or databases, nor a configuration or script file whose name says it holds a secret (`secret`, `credential`, `password`, `token`, `service-account`, `.production.`; `SECRET_NAME_MARKS`), nor a file inside a folder the tree hides, and the list only grows with a test that its twin in `codeFiles.ts` matches), PNG/JPEG/GIF/WebP and PDF, each checked by its content (UTF-8 for text; no SVG), up to `ELODYNE_MAX_FILE_BYTES` (10 MiB; source files up to `ELODYNE_MAX_CODE_BYTES`, 2 MiB), sent with `nosniff`, `no-store` and a sandboxing CSP. `GET /api/v1/projects/{id}/tree?root=&path=` lists one folder's direct children for the explorer (name, folder or file, size, whether the viewer shows it, whether the manual save accepts it; never a path of the machine): same path rules, read only, links that leave the folder and names a read would refuse are not listed, folders whose name starts with a dot and a fixed list (`node_modules`, `target`, `dist`, `bin`, `obj`, `__pycache__`) are never listed nor opened, folders first then natural order, at most `ELODYNE_MAX_TREE_ENTRIES` (2,000) per folder with `truncated`. `GET /api/v1/projects/{id}/tree/search?root=&q=` (`search_names`) walks one folder breadth first with the same rules and answers with the files and folders whose name contains `q` (case ignored, names that start with it first): at most 100 hits, 5,000 folders and 16 levels, a folder met twice through a link is not entered again, `truncated` when cut; `q` is 1 to 200 characters.
- Error answers never carry the database's own message (`Storage` errors say "internal error" and
  go to the log)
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
- TypeScript: `npx tsc -b` must be clean before every commit. A bare `npx tsc --noEmit` checks
  nothing in this repo (the root tsconfig has `files: []` and only references), so it always "passes"
- Colors in a widget: never paint text with `var(--color-white)` (it is white on the light theme's white surfaces) or with the
  theme's `--warning`, `--success` or `--accent-bright` (under 4.5:1 on white). The History widget keeps its own
  `--hw-*` colors, a light and a dark set, and `theme.test.ts` checks every one against the real backgrounds
- Interface: `npm test` (Vitest + Testing Library on jsdom) before every commit touching `src/`.
  The workers start with `--no-experimental-webstorage` (`vitest.config.ts`): newer Node versions ship an empty
  `localStorage` of their own that hides jsdom's.
  Tests sit next to the code (`*.test.ts(x)`), run in `America/Bogota` (UTC-5, no daylight saving) so
  dates come out the same everywhere, mock the network at `./api` and control the clock with fake
  timers. Test builders are in `src/widgets/history/fixtures.ts` and `testing.ts`. A test is only worth
  keeping if it fails when its bug is put back: check that by reintroducing the bug

---

## What NOT to do

- Do NOT add frontend-specific code to `elodyne-core`
- Do NOT give agents canvas tools — the app owns the layout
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
| MCP transport | Streamable HTTP at `POST /mcp` |
| Canvas transport | WebSocket at `/api/v1/canvas/ws` |
| Add MCP tool | Schema struct + ToolDef + dispatch arm in `mcp.rs` |
| Add widget | Component + register in `widgets/index.ts` + update MCP description |
| Add route | Handler in `routes/<module>.rs` + register in `main.rs` |
