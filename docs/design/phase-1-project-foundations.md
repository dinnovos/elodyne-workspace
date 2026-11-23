# Phase 1 — Project foundations: modules, people, documents

> **Historical note.** Written before `docs/requirements-draft.md`. The folders (roots),
> modules and people described here still exist; the goals, the Kanban board and the Panorama
> mentioned in passing were removed.


> Status: **approved** — steps 1 (roots + modules), 2 (people + attribution) and 4 (UI: Kanban modules/authors/filters, "Estructura" tab with modules, decisions, people and folders; modules and author in the knowledge node view) implemented; then 3 and 5. The document indexer (3) was deliberately moved after the UI, to validate modules and people in real use first.
> Scope: data model + backend + MCP + minimal UI. No timeline, no command-center view, no graphs (later phases).

## 1. Motivation

Elodyne aims to be a per-project *command center*: one place that remembers what a project went
through — its decisions, who made them, what changed, and the files where its knowledge lives —
and scales from a weekend script to a multi-year, multi-team codebase.

Today the building blocks exist (projects, tasks, decisions with supersession history, agent
work sessions, learnings, a knowledge graph with hybrid search) but three foundations are missing:

1. **Structure inside a project.** A project is flat. Large projects need sub-modules, and every
   team slices them differently (by component, by phase, by client, ...).
2. **People.** `created_by_name` records *which AI model* wrote a node, not *who* decided or did
   something. On shared projects the most valuable memory is "Ana decided X in March, and why".
3. **Files as knowledge.** A project's knowledge mostly lives in files (`.md`, `.txt`, `.html`,
   later `.pdf`, `.docx`, `.xlsx`). Elodyne doesn't know they exist.

Phase 1 adds these three foundations. Everything later (timeline, command center, decision
support, graphs) is built on top of them.

## 2. Goals and non-goals

**Goals**

- Free-form, nestable modules within a project; tasks, decisions, notes and documents can belong
  to one.
- People as first-class entities, with **author** (who decided/did it) separated from
  **recorder** (who wrote it down — the user or Claude).
- Index a project's text documents (`.md`, `.txt`, `.html`): know they exist, keep them in sync,
  make their content searchable (BM25 + local embeddings) and linkable from other nodes.
- Read-only viewer for indexed documents.
- JSON export of a project, so no one's data is locked in.
- Works for non-code projects: `path` stays optional; modules and people don't depend on git.
- A project can span **several folders** (code repo, a docs folder in a cloud drive, loose
  notes), and Elodyne adapts to projects it didn't create: it never writes into those folders
  and lets the user exclude content without touching the other people's files.

**Non-goals (later phases)**

- Git history import and the unified timeline (phase 2).
- Project command-center view (phase 3) and decision support (phase 4).
- PDF / Word / Excel extraction and viewers, in-app editing, Markdown export (phase 1b).
- Multi-user accounts, sharing, authentication. Elodyne stays single-user and local.
- Graph visualizations of modules/people.

## 3. Current model (relevant parts)

- Everything is a `knowledge_node` (SCHEMAFULL, `properties` is a FLEXIBLE object). Projects
  are nodes with `node_type = 'project'` (the legacy `projects` table was removed in migration
  004); tasks are nodes with `node_type = 'task'` (migration 003).
- Nodes already have `project_id`, `parent_id` (used by `knowledge_get_tree`), `created_by`
  (`'user' | 'agent'`) and `created_by_name` (e.g. `"Claude"`).
- `NodeType::Person` already exists but nothing uses it.
- Edges live in the `links` relation table (`relation_type`, `metadata`).
- Search: BM25 full-text indexes on title/content + optional HNSW vector index (local Ollama).
- Migrations are idempotent functions guarded by `_schema_meta:<id>` sentinels; the latest is
  `005_local_only_embeddings`.

## 4. Design

### 4.1 Modules

A module is **any named slice of a project the user cares about** — closer to a tag with
superpowers than to a folder. It can be:

- a layer (`frontend`, `backend`) or a route/folder (`src/payments/`);
- a single algorithm (`fare calculation`) or a shared helper (`currency formatting`);
- a cross-cutting feature (`authentication`, `logging`) or something that isn't code at all
  (`phase 2`, `client X`, `cloud migration`).

Modules are **optional** (a project without modules works the same), live **only in Elodyne**
(they never create folders or touch the project's files), and can be created at any time,
including long after a project started. This matters on projects modeled by someone else.

A module is a `knowledge_node` with `node_type = 'module'`:

| Field | Use |
|---|---|
| `project_id` | Owning project (required) |
| `title` / `content` | Name / description |
| `properties.paths` | Optional list of `{ root, glob }` pairs, e.g. `[{ "root": "main", "glob": "src/payments/**" }, { "root": "client-docs", "glob": "contracts/**" }]`, used to auto-assign documents (and commits in phase 2). `root` is a root id from §4.3 |

#### Membership is many-to-many

A new indexed field **`module_ids: array<string>`** (default `[]`) on `knowledge_node`. A
decision, task, note or document can belong to **several modules at once**. A decision about
"how the browser keeps the session" is in both `frontend` and `authentication`, and filtering
by either finds it.

- Why a field instead of `links` edges: "everything in module M" is the most frequent filter,
  and `WHERE module_ids CONTAINS $m` on an indexed array is one cheap query. A graph
  traversal per list view would cost more for no gain.
- Path-glob auto-assignment adds a document to **every** module whose globs match it:
  `src/frontend/login.tsx` lands in `frontend` (`src/frontend/**`) and in `authentication`
  (`**/login*`). Auto-assigned and manually assigned memberships are tracked separately
  (`properties.auto_module_ids`), so a rescan never removes a module the user added by hand.

#### Modules relate to each other freely

Relations between modules are ordinary graph edges in `links`, not a fixed tree, so they can
be related in as many ways as the project needs:

| Relation | Meaning | Example |
|---|---|---|
| `part_of` | Optional grouping; a module may be part of **several** others | `discounts` part_of `payments` **and** part_of `promotions` |
| `uses` | A module relies on another | `checkout` uses `currency formatting`; `invoices` uses `currency formatting` |
| `related` (existing) | Loose association | `logging` related `monitoring` |

There is no mandatory hierarchy: modules can stay a flat set, or form any graph. Only
`part_of` cycles are rejected, because they would make "everything under payments"
undefined. Displays limit grouping depth to `MAX_MODULE_GROUP_DEPTH = 5`.

#### Worked example: a shared helper

Ana writes a currency-formatting helper used by checkout, invoices and reports:

- `currency formatting` is itself a module, with `paths = src/utils/currency/**`;
- `checkout`, `invoices` and `reports` each `uses` it;
- Ana `maintains` it (§4.2), and the decision "format with Intl, not a library" is authored
  by Ana and belongs to `currency formatting` (and to `invoices`, where it came up).

"What depends on the helper?", "what does Ana look after?" and "why do we format currency
this way?" are each answered by one query.

#### Rules

- A node's modules must belong to the same project (validated on write).
- Deleting a module removes its id from every `module_ids`, and removes its links. Nothing
  else is deleted.
- No predefined module types or names: structure is entirely the user's. Elodyne may
  *suggest* modules from a repo's top-level folders, but never creates them on its own.

### 4.2 People and attribution

A person is a `knowledge_node` with `node_type = 'person'`, **not tied to a project**
(`project_id = NONE`), because the same person appears across projects.

| Field | Use |
|---|---|
| `title` | Display name |
| `aliases` | Other names and handles, matched case-insensitively |
| `properties.emails` | Lower-cased emails (matching git authors in phase 2) |
| `properties.is_self` | `true` for exactly one person per user: the Elodyne user |
| `properties.auto_created` | `true` when created implicitly from an unknown author name |

Attribution: a new indexed field **`author_id: option<string>`** on `knowledge_node`.

- `author_id` = the person who **decided or did** it.
- `created_by` / `created_by_name` keep their meaning = who **recorded** it (`user` or the agent).
- Example: "In today's meeting Ana decided to move to Postgres" → a decision node with
  `author_id = <Ana>`, `created_by = 'agent'`, `created_by_name = 'Claude'`.

Resolution of an author reference (used by MCP tools and REST), in order:

1. Exact person id.
2. Email (case-insensitive) in `properties.emails`.
3. Name or alias (case-insensitive, trimmed).
4. No match → create a person with `auto_created = true`.

Step 4 favors never losing an attribution over avoiding duplicates. Duplicates are fixed with
**`person_merge(from, into)`**: re-points every `author_id` and every link, unions aliases and
emails, then deletes `from`. Ambiguous matches (two people sharing an alias) return an error
listing the candidates instead of guessing.

Authorship records a single act ("Ana decided this"). Ongoing responsibility is a graph edge,
so a person can be linked to as many modules or nodes as needed:

| Relation | Meaning | Example |
|---|---|---|
| `maintains` | Person → module or node they look after | Ana maintains `currency formatting` and `invoices` |

Participation in a project (who authored or maintains anything in it) is **derived**, not
stored, so it can't go stale.

### 4.3 Project roots

**The common case is one folder**: code and documentation (`README.md`, `docs/`, specs, notes)
live inside the project path, and nothing else needs configuring. Extra roots are the escape
hatch for the cases where that isn't true. They are modeled from day one because adding them
later would mean migrating every document's identity key.

A project's knowledge is sometimes spread across folders, especially on projects started by
someone else. For example, the git repo is in `D:\work\client-x`, the client's contracts and
minutes are in a synced `OneDrive\Clients\Client X`, and there are loose notes elsewhere.
A project therefore has a list of **roots** instead of a single `path`.

Stored on the project node as `properties.roots`:

| Field | Use |
|---|---|
| `id` | Short stable slug, unique within the project (`code`, `client-docs`, ...). Referenced by documents and module globs, so renaming the label or moving the folder doesn't break them |
| `path` | Absolute folder path |
| `label` | Display name |
| `role` | `primary` or `documents` — see "Root roles" below |
| `index_documents` | Per-root opt-in for document indexing (default `false`) |
| `exclude` | Extra glob patterns ignored by Elodyne, on top of the root's own `.gitignore` |

**Root roles — code lives only in the primary root.** Keeping code in one place keeps every
code-aware feature unambiguous: one working folder, one git history, one set of hooks.

| | `primary` (at most one) | `documents` (any number) |
|---|---|---|
| Holds | The code (and any docs inside the repo, e.g. `README.md`, `docs/`) | Documents only |
| Claude Code working folder, `project_setup_agents`, hooks | Yes | No |
| Git history import (phase 2) | Yes | Never |
| Document indexing | Yes (opt-in) | Yes (opt-in) |
| Module `paths` globs | Code and documents | Documents |

Enforcement:

- A `documents` root only ever indexes document formats. Code files there are ignored, even
  in later phases that understand code.
- Adding a `documents` root that looks like a code repository (contains `.git`, `Cargo.toml`,
  `package.json`, ...) returns a **warning** suggesting it be its own project or the primary
  root. It is not an error, because some documentation folders are git repos too (wikis).
- Non-code projects simply have no primary root, or a primary root holding only documents.

Rules:

- **Elodyne never writes into a root** in phase 1, and exclusions live in Elodyne, not in the
  folder. Indexing someone else's repo or a shared drive changes nothing for its owners.
  `project_setup_agents` remains the one explicit, user-triggered exception (primary root only).
- **Project resolution** for hooks and MCP (`project_resolve`) matches the longest prefix
  across all roots of all projects. A `documents` root still resolves to its project (useful
  when the agent is asked about a contract in that folder), but code work and git are
  always anchored to the primary root.
- **No overlap within a project**: two roots of the same project can't be equal or nested,
  which would index files twice. Across projects, overlap is allowed (two projects can share a
  folder). Resolution takes the longest prefix, and an exact tie is reported as ambiguous.
- **Too-broad roots are rejected**: a drive root (`C:\`, `/`) or the user's home directory itself.
- Roots can be added, relabelled, re-pointed or removed at any time. Removing a root marks its
  documents `missing` (§4.4) and never deletes them.
- `project.path` stays as a read-only alias of the primary root for backward compatibility
  with existing clients and MCP prompts.

**Cloud-synced folders** (OneDrive, Google Drive, Dropbox) need care. Their "online-only"
placeholder files download on first read, so a naive scan would pull an entire drive.

- The scanner checks the platform's offline/placeholder attributes (on Windows,
  `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` / `FILE_ATTRIBUTE_OFFLINE`) and indexes such files by
  metadata only (`extract_status = offline`) until they are available locally.
- File watching is unreliable on network and synced drives, so every indexed root also gets a
  periodic light rescan (`DOCUMENT_RESCAN_INTERVAL`, ~10 min) that compares size and mtime only.

### 4.4 Documents

#### Source of truth

Files stay on disk and remain the source of truth; Elodyne never copies or rewrites them in
phase 1. The database stores an **index entry** per file: a `knowledge_node` with
`node_type = 'document'`.

| Field | Use |
|---|---|
| `project_id`, `module_ids` | Owning project / modules (auto-assigned by path globs, §4.1) |
| `title` | First Markdown/HTML heading, else the file name |
| `content` | Extracted plain text, capped at `MAX_DOCUMENT_TEXT_CHARS` (feeds BM25 + embeddings) |
| `properties.root_id` | Root the file lives in (§4.3) |
| `properties.rel_path` | Path relative to that root, `/`-separated; `(root_id, rel_path)` is the identity key |
| `properties.format` | `markdown` \| `text` \| `html` |
| `properties.size_bytes`, `properties.modified_at` | Filesystem metadata |
| `properties.content_hash` | SHA-256 of the raw bytes (the `sha2` crate is already a dependency) |
| `properties.file_state` | `present` \| `missing` |
| `properties.extract_status` | `ok` \| `too_large` \| `unsupported` \| `offline` \| `error` |

New index: `(project_id, properties.root_id, properties.rel_path)`.

A file that disappears is marked `file_state = missing` and is **not** deleted, so decisions
that cite it keep their link and history. A missing file whose hash later reappears at a new
path, in the same or another root of the project, is treated as a **move**: same node, new
`root_id`/`rel_path`, links preserved.

#### Indexing pipeline

- **Opt-in per root** (`index_documents`, default `false`), enabled from the project settings
  or `project_update`. Indexing a large monorepo unannounced would be slow and surprising, and
  the user decides what gets indexed.
- **Full scan** when enabled and at startup, using the `ignore` crate (the walker behind
  ripgrep), so `.gitignore`, `.ignore` and hidden-file rules are honored, plus the root's
  `exclude` globs.
- **Watching** with `notify` + a debouncer (`DOCUMENT_WATCH_DEBOUNCE`, ~500 ms) while the server
  runs. Events only enqueue paths; one worker per project processes the queue.
- **Change detection**: skip if `modified_at` and `size_bytes` are unchanged; otherwise hash, and
  only re-extract and re-embed when `content_hash` changed. Editors that save often stay cheap.
- **Extraction**: Markdown and text are taken as-is; HTML is converted to text (tags, `<script>`
  and `<style>` removed) with a maintained HTML-to-text crate, chosen during implementation.
- **Embeddings** reuse the existing pipeline. Only the first ~8 000 characters are embedded in
  phase 1; per-section chunking of long documents is a known limitation, deferred to 1b.

#### Viewer

`GET /api/v1/documents/:id/content` returns the current file content (read fresh from disk,
falling back to the indexed text if the file is missing). The UI renders Markdown (sanitized,
no raw HTML) and plain text. HTML documents are shown as **source text** in phase 1; a
sandboxed rendered view comes in 1b.

#### Search and MCP

- Documents appear in `knowledge_search` like any node. `node_type = 'document'` filters to them.
- `document_read(id | rel_path, offset, limit)` pages through the full text, for agents that
  need more than the indexed text.
- Decisions and notes link to documents with the existing `cites` relation.

### 4.5 Export

`GET /api/v1/projects/:id/export` returns a single JSON document with:

- the project node,
- its modules, its nodes (embeddings omitted), and the links between them,
- the people referenced by `author_id`.

The output is versioned (`export_format_version`) so importers can evolve. Markdown export and
import come later.

## 5. API surface

### MCP tools (new)

| Tool | Purpose |
|---|---|
| `module_list` | Modules of a project with their relations (`part_of`, `uses`) and maintainers |
| `module_create` / `module_update` / `module_delete` | Manage modules (`delete` follows §4.1 rules) |
| `person_list` | People, optionally only those active in a project |
| `person_upsert` | Create or update a person (name, aliases, emails) |
| `person_merge` | Merge a duplicate into another person |
| `document_list` | Indexed documents of a project/module, with `file_state` |
| `document_read` | Paged full text of a document |
| `project_folder_add` / `project_folder_update` / `project_folder_remove` | Manage a project's folders (`path` keeps working as the primary folder) |

### MCP tools (extended)

| Tool | New optional arguments |
|---|---|
| `knowledge_save`, `knowledge_update` | `modules` (list of ids or names), `author` (id, email or name) |
| `knowledge_link` | new relation types `part_of`, `uses`, `maintains` |
| `knowledge_list`, `knowledge_search` | filters `module`, `author` |
| `kanban_create_task`, `kanban_update_task`, `kanban_list_tasks` | `modules`, `author`, filter `module` |
| `project_resolve` | also returns the project's folders |

All new arguments are optional, so existing agent prompts keep working.

### REST (new)

```text
GET    /api/v1/projects/:id/roots
POST   /api/v1/projects/:id/roots
PATCH  /api/v1/projects/:id/roots/:root_id
DELETE /api/v1/projects/:id/roots/:root_id     documents become `missing`, never deleted

GET    /api/v1/projects/:id/modules            modules + relations + maintainers
POST   /api/v1/projects/:id/modules
PATCH  /api/v1/modules/:id
DELETE /api/v1/modules/:id

GET    /api/v1/people                          ?project_id= to filter by participation
POST   /api/v1/people
PATCH  /api/v1/people/:id
POST   /api/v1/people/:id/merge                { "into": "<person id>" }

GET    /api/v1/projects/:id/documents          ?module_id=&file_state=   (module_id matches any membership)
POST   /api/v1/projects/:id/documents/rescan
GET    /api/v1/documents/:id/content

GET    /api/v1/projects/:id/export
```

## 6. UI (minimal in phase 1)

- Multi-select module chips (like tags) and an author selector in the create/edit forms of tasks, decisions and notes.
  Module and author filters in the Kanban and Knowledge widgets.
- Project settings, **simple by default**: the common case is a single project folder that holds
  both code and documents, so the settings show just "Project folder" plus an "Index
  documents" toggle with its status (files indexed, last scan, offline files, errors). Extra
  document folders sit behind a secondary "Add external folder" action, together with
  label, exclusions and per-folder status. A project with one folder never sees the word
  "root".
- When a project gets its folder (create or update), the UI offers to enable document indexing
  in the same step instead of hiding the toggle in settings.
- The rest of the project settings:
  a module editor (list with optional grouping, rename, relations, path globs, maintainers)
  and a people list (edit, merge, what each person maintains).
- Documents tab in the Knowledge widget: list grouped by module, plus the read-only viewer.

The command-center layout is phase 3. Phase 1 only puts the data in place and makes it editable.

## 7. Security

Document indexing reads the user's filesystem and is the main new attack surface.

- **Root confinement**: every path is canonicalized and must stay inside the canonicalized
  root it belongs to. Symlinks resolving outside that root are skipped, and `..` is rejected.
  `/documents/:id/content` reads only the stored `root_id` + `rel_path` of an indexed
  document — it never accepts an arbitrary path from the request.
- **Root validation**: roots must be existing absolute directories. Drive roots and the home
  directory itself are rejected (§4.3). Roots are added only through the loopback-only API, by
  the user or the agent, and every root added by the agent is visible in the project settings.
- **Read-only**: phase 1 never writes, renames or deletes anything inside a root.
- **No mass downloads**: online-only cloud placeholders are never read (§4.3).
- **Secrets denylist**, applied on top of `.gitignore`, so it holds even when a repo forgets to
  ignore them: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`,
  `.npmrc`, `.pypirc`, `credentials*`, `*secret*`, and the directories `.git/`,
  `node_modules/`, `target/`.
- **Format allowlist**: only `.md`, `.markdown`, `.txt`, `.html`, `.htm` in phase 1.
- **Resource limits** (named constants, not magic numbers): `MAX_DOCUMENT_BYTES` (5 MB),
  `MAX_DOCUMENT_TEXT_CHARS`, `MAX_DOCUMENTS_PER_PROJECT` (20 000). Exceeding them yields
  `extract_status = too_large` or a scan warning, never a crash.
- **HTML is never rendered in phase 1**; Markdown is rendered without raw HTML. Untrusted
  repositories can't inject script into the app.
- **Privacy**: content leaves the machine only through the configured embedding provider,
  which is local-only (Ollama) today. Any future cloud provider must make document embedding
  a separate, explicit opt-in.
- The existing loopback-only guards (Host check, exact CORS origins) protect the new endpoints
  without extra work.

## 8. Migrations

Each is idempotent, guarded by a `_schema_meta:<id>` sentinel, and shipped with the step that
needs it. New fields and indexes are declared in the base schema (applied on every boot).

**`006_project_foundations`** (step 1, implemented): field `module_ids` (`array<string>`,
default `[]`) + index; each project's legacy `path` becomes
`properties.roots = [{ id: "main", path, label: <project name>, role: "primary",
index_documents: false, exclude: [] }]` (projects without a path get `[]`); existing nodes get
`module_ids = []`.

**`007_people`** (step 2, implemented): field `author_id` (`option<string>`) + index.

1. For each user, create the `is_self` person if it doesn't exist, named after the user profile.
2. Backfill `author_id = <self>` on existing nodes with `created_by = 'user'`. Agent-created
   nodes keep `author_id = NONE` ("unknown author"); guessing would invent history.

No existing data is rewritten or deleted.

## 9. New dependencies

| Crate | Why | Notes |
|---|---|---|
| `ignore` | `.gitignore`-aware directory walking | Part of ripgrep, widely used, actively maintained |
| `notify` + `notify-debouncer-full` | Cross-platform file watching | De facto standard (used by cargo-watch, rust-analyzer) |
| HTML-to-text crate | HTML extraction | Pick during implementation after checking maintenance/licence |

## 10. Testing

- **Store tests (in-memory SurrealDB):**
  - module CRUD, multi-membership filters, `part_of` cycle rejection, delete cleanup of
    `module_ids` and links, manual memberships surviving a rescan;
  - author resolution order, ambiguity error and merge re-pointing;
  - document upsert, move detection and `missing` state;
  - migration 006 idempotency and backfill.
- **Indexer tests on a temp directory:** `.gitignore` and root `exclude` honored, denylist
  enforced, symlink escape skipped, nested roots rejected, move across roots detected, oversized file marked `too_large`, unchanged hash not re-embedded, watcher
  debounce coalesces bursts.
- **Route tests:** content endpoint cannot be steered outside the root; the export output
  round-trips through its JSON schema.

## 11. Delivery plan

Each step is a separate, reviewable change:

1. Migration 006 + project roots + modules (store, REST, MCP).
2. People + attribution (store, resolution, merge, MCP arguments).
3. Document indexer (scan, watch, extraction, search integration, MCP).
4. UI: selectors and filters, project settings (toggle, modules, people), documents tab and viewer.
5. Export.

## 12. Open questions

1. **Task assignee vs author**: for tasks, is "who did it" the author, or do we need a
   separate `assignee`? Proposal: phase 1 uses `author_id` only; add `assignee` with the
   command center if needed.
2. **Default for `index_documents`**: opt-in per root, offered when the project folder is set
   (proposed), or on by default?
3. **Self person**: auto-attribute everything the user creates in the UI (proposed), or ask?

Resolved: proposals 1-3 accepted (author only for tasks; document indexing opt-in per folder,
offered when the folder is set; UI-created nodes attributed to the self person).

Resolved: multiple roots per project are in phase 1 (§4.3). Projects started by other people
often keep code and documents in different places.
