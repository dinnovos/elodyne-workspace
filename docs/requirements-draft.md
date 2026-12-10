# Elodyne — Requirements (working draft)

Status: draft, built step by step with the product owner. Each section is marked
**agreed** or **open**. Nothing here is implemented by this document; it decides what to
build, keep and remove.

Input reviewed: `elodyne_workspace_product_architecture_v0.2.md` (close, not definitive).

---

## 1. Problem — agreed

Project knowledge is scattered and unordered:

- Decisions live in huge files (albi: `decisions.md` ~1 MB, `session-memory.md` ~1 MB,
  known issues ~600 KB), mixed with other content, and it is not quick to see who decided,
  when and why.
- Finding who built a function or module means digging through git.
- There can be several files with decisions mixed with other things.
- Order matters to the owner, and the connections between things are what let an agent
  answer "why was X changed on this screen?".

Evidence from the real test on albi (2026-11-21/22): using Claude Code inside Elodyne's
terminal gave no advantage over Claude Code in VS Code. Typing prompts is not the value.
The value is the organised, connected memory behind the agent.

## 2. Objective — agreed

> Elodyne is the ordered, connected memory ("second brain") of each project. A person or an
> agent can answer "who did this, when, why, and what else was decided around it?" without
> searching git or loose files. It does not replace the project's files or the way the team
> works: it indexes them and points back to them.

Duplicated information between the project files and Elodyne is accepted. Because of that,
every item keeps a short summary **and a reference to its origin** (file, commit, meeting),
so Elodyne is the ordered index, not a competing source of truth.

**How we know it works:** the same question ("why was X changed?") answered with Claude Code
alone versus Claude Code + Elodyne. If the second is not better or faster, the feature is
not worth keeping.

## 3. How information enters — agreed

Four channels:

| Channel | How | Used for |
|---|---|---|
| 1. Tell Claude (main) | "Save these decisions in Elodyne in an orderly way" / "We had a meeting, here is the file: extract the key points, tasks, errors and decisions and organise them in Elodyne" | decisions, meetings, tasks, errors |
| 2. Automatic from git | commits are read, never written | who did what and when |
| 3. Manual | simple form to create or fix an item | when Claude is wrong, one-off facts |
| 4. Import | Claude reads existing files (e.g. albi's `decisions.md`) and splits them into items | start with the memory that already exists |

**Save policy (option C):** what is clear ("we decided X") is saved directly; what is doubtful
goes to the review inbox ("Por revisar") for the user to confirm.

Rules for anything saved by an agent:

- Always record the **source** (who said it, which file or meeting, when).
- Search for an existing similar item first; do not create duplicates.
- Mark whether the item was confirmed by a person or only suggested by the agent.

## 4. Entities and relations — agreed (list may grow)

Everything is an entity connected to other entities, except commits (see 4.2). Entity types
and relation types are **data in a catalog, not code**, so adding one needs no recompilation.

Catalog rule: a new type or subtype can only be created with a **name and a description of
what it is for**, to stop agents from inventing near-duplicates ("decision",
"technical decision", "agreement").

Creation rule (avoids a hairball): a Component is created **when something mentions it**
(a decision, an error, a requirement). Large modules may be created up front; classes and
helpers appear when they matter. The project's code is never imported wholesale.

### 4.1 Entity types

| Type | What it is | Subtypes (extensible) |
|---|---|---|
| Person | someone who takes part | — |
| Source | where information comes from | meeting, email, conversation, document… |
| Component | a part of the code or product | module, screen, class, helper/function, submodule/repository, service, endpoint, table… |
| Requirement | what must be achieved | — |
| Decision | something agreed, with its reason | — |
| Task | work to do | — |
| Error | something that failed | — |
| Idea | something to analyse, not decided yet | — |
| Open question | something unresolved | — |
| Lesson | short technical note an agent keeps to avoid repeating mistakes; loaded at the start of each session | convention, error_fix, pattern, gotcha |

Type-specific fields:

| Type | Fields |
|---|---|
| Person | role |
| Source | date, original location, summary, optional full text (only when the original does not exist as a file). The final summary of an agent work session is a Source of subtype conversation |
| Component | description (anchors are in `component_anchor`) |
| Requirement | statement, priority, status (proposed, accepted, done, dropped) |
| Decision | statement, **reason**, date, status (active, replaced, revoked) |
| Task | status, due date |
| Error | severity, status (open, fixed) |
| Idea | status (exploring, adopted, dropped) |
| Open question | status (open, answered), answer |
| Lesson | statement, scope (global or project) |

### 4.2 Commits are a separate table, not entities

A commit is read-only, there are thousands, it carries a list of files and it comes from git.
Making each one an entity would pollute search and graph. Commits connect to the rest through
the same `relation` table (a relation can point at any record, entity or commit).

Three connections, and **no commit convention is required from the team** (people write
commits however they like, in English or Spanish):

| Connection | How | Automatic? |
|---|---|---|
| Commit → Person (author) | commit email resolved through `person_identity` | yes, computed at query time |
| Commit → Component | files the commit touched match the component's anchors | yes, computed at query time |
| Commit ↔ task / error / decision / requirement | one relation, `related to`, created by Claude or the user ("this commit fixes error 5") | **optional**; if nobody says it, nothing breaks |

Computed connections are not stored, so changing a component's paths updates them by itself.
Later refinements (`implements`, `fixes` as separate relations) can be added to the catalog
if needed; not now.

Git only knows files, not classes. A Component is anchored to a **file or folder**; the
symbol name is informational. A commit therefore links to "the file that holds the class",
not to the class itself. Analysing diffs to be more precise is possible later and costly.

### 4.3 Relations between entities (initial, extensible)

| Relation | From → To |
|---|---|
| came from | Decision, Requirement, Task, Error, Idea, Open question, Lesson → Source |
| took part in | Person → Source |
| requested by | Requirement → Person |
| decided by | Decision → Person |
| assigned to | Task → Person |
| reported by | Error → Person |
| affects | Decision, Requirement, Error, Task, Idea, Lesson → Component |
| part of | Component → Component; Task → Requirement |
| depends on | Task→Task, Requirement→Requirement, Component→Component |
| replaces | Decision→Decision, Requirement→Requirement |
| answers | Decision → Open question |
| born from | Requirement → Idea |
| related to | any → any (this is the one used for commits) |

Every relation carries date, who asserted it (person, agent or automatic) and whether it is
confirmed or suggested.

### 4.4 Tables

| Table | Purpose | Main fields |
|---|---|---|
| `entity_type` | catalog of types and subtypes | name, description (required), parent type, fields |
| `relation_type` | catalog of relations | name, inverse name, description (required), allowed from/to types |
| `entity` | every card | project, type, subtype, title, summary, status, confirmed/suggested, date of the fact, created by, origin reference, type-specific fields |
| `entity_relation` | every line (named `entity_relation` in the database to avoid the SurrealQL keyword) | from, to (any record, as `entity:<id>` or `commit:<repo>:<sha>`), relation, asserted by, confirmed/suggested, date, note |
| `component_anchor` | where a component lives in code | component, repo, path pattern, optional symbol |
| `person_identity` | git emails and names that belong to a person (reversible, replaces irreversible merge) | person, kind, value |
| `repo` | repositories of a project, including submodules | project, name, folder, parent repo |
| `commit` | each commit, read-only, imported incrementally | repo, hash, author email, date, title, branch |
| `commit_file` | files touched by each commit | commit, path |
| `project` | container of everything | name |
| `review_item` | inbox "Por revisar" | what is proposed, why, status |

Example of the question "why was X changed on this screen?": find the screen Component,
follow `affects` to the Decisions, `came from` to the Source (meeting), `decided by` to the
Person, and list the commits whose files match the screen's anchors.

### 4.5 How Claude reaches Elodyne — agreed (2026-11-26)

Researched against the current Claude Code (2.1.332) and MCP (spec 2026-07-28) behaviour:
Claude Code defers MCP tools (at session start the model sees only tool names and the server
instructions, capped at 4,096 characters; descriptions load on demand), and an MCP server can
now ship skills (Skills extension, beta since 2026-11-24, requires spec 2026-07-28).

**Three layers, each with one job.**

1. **Server instructions — the map** (under 4,000 characters). What Elodyne is for, when to
   look in it ("before answering why / who / when about this project"), which skills exist, and
   the minimum rules so Elodyne still works where skills are not available.
2. **Tools — actions on data**, short descriptions, compact answers with names rather than raw
   ids, errors that say how to fix the call. Read-only tools are marked `readOnlyHint` (Claude
   runs them in parallel); `entity_save` and `entity_find` carry `anthropic/alwaysLoad`.
3. **Skills — the workflows** (`register-source`, `answer-why`, `save-decision`,
   `review-inbox`, `save-pending`): register a source (meeting, email, document → decisions, tasks,
   errors, people, with save policy C), answer "why did X change?", save a decision, work
   through the review inbox, and save what a conversation left open or settled (the user asks
   for it with `/elodyne-save-pending`; the briefing and the server instructions also ask Claude
   to save, in the same turn, any list of pending or settled items it gives the user). Written once and delivered two ways: over MCP where the account
   allows it (Pro/Max/Ultra, or Team/Enterprise when the organisation enables it; not in
   `claude -p`), and as local skill files otherwise. The content is the same.

**Transport.** One `POST /mcp` endpoint speaking 2026-07-28 (stateless, `server/discover`,
per-request `_meta`), also answering the older `initialize` handshake because some Claude
Code sessions still use the previous runtime. The legacy SSE transport is removed. Written by
hand: the protocol is now simpler than the current SSE code, and the Rust SDK supports this
revision only in beta. The SessionStart hook is a single `curl` command that forwards Claude
Code's event to elodyne-core and prints its answer in the hook output format. It is installed
once, globally, in the user's `~/.claude/settings.json` by Connect (no scripts, no agent call,
nothing written into any repository): the server finds the project from the event's folder and
answers nothing outside a project. A per-project hook could not be installed in repositories that
version `.claude/settings.local.json` (albi does), so those sessions started without the
briefing. An `http` hook was the plan,
but Claude Code runs SessionStart hooks only as `command` or `mcp_tool`, and `mcp_tool` is
skipped at launch.

**The 12 tools.**

| Tool | What it does | Kind |
|---|---|---|
| `entity_save` | Create or update any entity, optionally connecting it in the same call. Warns about a similar existing item instead of duplicating. Doubtful items land in the review inbox. Also moves a person's identity | write · always loaded |
| `entity_find` | Search text; filter by type, subtype, status, person, component, date, unconfirmed | read · always loaded |
| `entity_get` | One entity with its connections; `depth` follows the chain (decisions and reasons, sources, people, commits) to answer "why did X change?" | read |
| `entity_delete` | Archive by default; a hard delete always asks the user | write · destructive |
| `entity_link` | Connect or disconnect two things (entities or commits), or confirm a suggested connection | write |
| `catalog_list` | Entity and relation types | read |
| `catalog_add` | Add a type (name and description required) | write |
| `review_list` | What waits in the review inbox | read |
| `review_resolve` | Accept, reject or re-place an inbox item | write |
| `commit_list` | Commits filtered by person, component, date | read |
| `project_list` | Projects and their folders | read |
| `project_save` | Create or update a project and its folders | write |

Gone from the agent surface: `entity_trace` (now `entity_get` with `depth`),
`relation_add`/`relation_remove` (now `entity_link`), `session_save` (an `entity_save` of a
Source of subtype conversation), `project_delete` (app only), `project_setup` (Connect sets up Claude Code once for every
folder), `canvas_open_project`,
`terminal_exec` and the canvas layout tools.

## 5. Views — History agreed (2026-11-27), the rest open

1. Ask the agent ("why was X changed?"); no screen needed.
2. **History widget** — agreed after a sketch the owner approved. One widget, two modes:
   - **Timeline** (opens first): everything that happened — decisions, meetings and other
     sources, ideas, tasks, errors, commits — **newest first, ordered by when it happened,
     never by when it was saved**. A fact whose date is unknown waits in a folded
     "Sin fecha" band until someone dates it ("Poner fecha"; a day, optionally a time).
     Commits are grouped by person and day (the component is shown when the files say
     it). Above the feed, an activity map: a column per week with commits as a bar and what was saved as dots by kind; a week takes the list to it. Filters by
     type and person, and text search. Selecting anything lights up its **thread** (what is
     connected to it, up to three hops, not walking through people or components).
   - **Relations**: one thing in the middle with its reason, where it came from on the
     left, what it led to or touches on the right, what it replaces or what replaced it
     underneath. Clicking anything connected makes it the centre; "Atrás" retraces.
   - **Detail**: under the relations of whatever is in the middle — who saved it, when, in
     which project and from what; its own fields (labelled in Spanish when known); for a person,
     how they are known (emails, aliases); for a component, the folders it lives in; for either,
     the latest ten commits (computed from emails or files) and, for a person, a button that shows
     everything of theirs in the timeline; and the **full text on request** (it can be a whole
     meeting's minutes, so no list carries it). Everything is shown as plain text. Anything can
     also be opened by **searching** in the Relations tab (name first, then alias, email,
     summary and, from three letters, the full text; narrowed by kind; Enter opens the first).
     Not yet: a component filter in the timeline, or editing from the detail.
   - **Live**: while open, what Claude saves appears by itself (marked new for a few
     seconds) and new commits are read every few minutes.
   - New project desktops open with the Terminal and the History side by side.
   - Entities record whether only the day is known (`occurred_day_only`), so the views never
     invent an hour. A bare day is stored at **12:00 UTC**, which is the same calendar day in every
     time zone from UTC-12 to UTC+11 (midnight UTC is the evening before in the Americas and would
     sort a fact under the wrong day); facts saved before the flag existed are fixed on start.
   - Paging is by instant (`before`, exclusive); the entities and the commits are read as two
     streams and a page ends where the older of the two ends, so neither skips anything. When more
     facts than a page holds share one instant (a bulk import with a bare day), that instant is read
     whole before moving on.
3. **The review inbox "Por revisar"** (save policy C) — agreed 2026-11-27, kept deliberately small.
   A widget with one card per doubt: Claude's question in its words, what it is about (type,
   title, reason, date, source), the components it suggests (kept or changed, or none), and two
   buttons. **Accept acts at once**; **Dismiss asks first** (it archives what Claude saved; Claude
   can restore it on request). There is no undo, keyboard shortcuts, bulk actions, editing or
   history of resolved items yet: add them when the real use asks for them. A counter in the
   title bar ("N por revisar") opens the widget (one per desktop) and follows the inbox live.
   Accepting confirms the entity *and the links Claude saved it with*; dismissing archives it and
   removes those links. An item is claimed before its decision is applied (the app and an agent
   resolving at once cannot both win) and reopened if applying fails. A doubt on a full inbox
   (200 open) saves nothing, so no entity is left with nobody to resolve it.
4. **The conversations widget** — agreed 2026-12-06, step one of "no losing what comes up during a
   session". A list of the project's Claude Code conversations, newest first (title Claude gave
   it, when, branch); clicking one unfolds its first and last message, with **Retomar** (a new
   terminal that continues it), **Retomar como copia** (`--fork-session`) and **Copiar id**.
   It never uses a terminal that is already open, which may be in the middle of something. The
   list is read-only from Claude Code's own folder (`~/.claude/projects/<project folder>/<id>.jsonl`,
   only the start and the end of each file, nothing copied to the database); a conversation counts
   when its recorded folder is the project's primary folder and the person typed something in it.
   The editor's context blocks (`<ide_opened_file>`…) are not part of what was typed.
   **Conversations are entities too** (agreed 2026-12-06): a `source/conversation` entity per
   Claude Code session, identified by `fields.session_id`. The SessionStart hook creates it
   (idempotent by session id, so resume/clear/compact/fork add nothing), and listing the
   conversations creates the ones that began before Elodyne knew them, dated when they started,
   and keeps the title of the entities whose title Elodyne wrote (`fields.synced_title`) equal to
   the one Claude Code gives. The briefing tells Claude its session id (`[THIS CONVERSATION]`);
   `entity_save` takes an optional `session`: what Claude saves is tied to that conversation with
   `came_from` (never guessed: without `session`, nothing is tied), and `kind=source
   subtype=conversation` + `session` saves the summary on the entity the hook already made. The
   widget shows how many things came out of each conversation and, unfolded, the tree grouped by
   kind; the History's relations view offers **Abrir la conversación** (a new terminal that resumes
   it). **The terminal's side panel** (read-only): every Elodyne shell carries
   `ELODYNE_TERMINAL=<widget id>`, the SessionStart hook returns it with the conversation's id,
   and the terminal shows the tree of what came out of the conversation running in it (the newest
   one after a `/clear`). Opened by default once there is a conversation, and it can be hidden.
   A session started outside an Elodyne terminal (VS Code) simply has no panel. Every conversation gets an entity, including empty ones and `claude -p` runs. Not yet:
   reminders before Claude compacts, searching inside conversations, and a chip in the timeline
   to hide conversations.
5. Later, if the real test asks for it: actions on the timeline, a whole-project graph.

### 5.1 App shell, onboarding and projects — agreed (one point open)

- The canvas stays; its widgets are Notes, Terminal and Settings (plus the small new ones
  from the list above).
- **Onboarding asks only for the person's name.** No life areas, no first-project step.
- **Creating a project automatically creates its desktop.** Default contents: a Terminal
  opened in the project folder and the project's History beside it.
- Today the onboarding's last step asks consent to connect Claude Code (it writes to the
  user's `~/.claude.json`). That consent must not disappear. For now: it moves to Settings
  and is offered the first time a project is created (the owner accepted this "for now").

## 6. Non-functional requirements and constraints — open

Known so far:

- Elodyne must not write into the project repository.
- Reuse the current stack (Tauri + React + Rust sidecar + SurrealDB).
- Must also work when Claude Code is used from VS Code.
- No commit-message or branch-naming convention may be required from the team.
- The git reader reads every repo of a project, submodules included, and never writes.
- No data migration: the current database (`~/.elodyne/core-db`) holds only test data and is
  discarded when the new model starts. Confirmed by the owner on 2026-11-22.

## 7. Cleanup of the current version — done on branch `limpieza` (not merged)

The owner expected to remove roughly 60% of the app. The deletion phase is finished: the code
went from about 54,900 lines to about 29,800 (−46%); the rest comes from rewriting the
knowledge store and the MCP layer on the new model. The state before the cleanup is the tag
`pre-limpieza`; the work is on branch `limpieza`, one commit per step, tests passing at each.

Also removed beyond the list below: the legacy node types (only project, person, idea, task,
decision and module remain), the MCP tool `person_merge`, the "Proyectos" hub, the unused npm
packages (dnd-kit, lucide-react, the graph and Markdown libraries) and the unused Tauri
dependencies (`rusqlite`, `uuid`, `serde`).

Still pending from this section: the Dock/QuickBar tidy-up, learnings and work sessions folding
into the model, and replacing the internal person merge with reversible identities.

Decided by the owner on 2026-11-22: **keep the canvas and the Notes, Terminal and Settings
widgets; every other widget goes.**

**To keep:**

- The canvas engine (desktops, tabs, widget layout) and the Notes, Terminal and Settings widgets.
- Backend pieces the new model needs: the incremental commit importer (simplified: commits and
  their files only), the review inbox backend, the MCP server and its instructions, hooks,
  the git reader, project and person stores, semantic search (`embedding`).

**To remove (decided):**

- Every other widget: the project screen (today's "Kanban" widget, which also holds the Hub,
  Estructura, Grafo, Panorama, Actividad and Conocimiento tabs), the Knowledge widget
  (explorer and graph), Home and Dynamic.
- Goals (`goal`): replaced by Requirement and Component with anchors; includes goal-by-terms
  linking of commits and the `activity_goal` link table.
- Kanban tasks as their own store and routes (a task becomes a normal entity type) and the
  `kanban_*` MCP tools.
- Person-merge suggestions based on git (replaced by `person_identity`).
- Legacy node types: note, research, daily, concept, workflow, MOC.
- The orphan file `src/widgets/kanban/SessionsTab.css`.
- The life-areas step of the onboarding.
- Dead leftovers of an earlier assistant design, unused by the server: `span_buffer` (with
  its vector index and the 9 failing tests), `token_monitor`, `domains`. Touch-ups needed in
  `lib.rs`, `surreal_db.rs`, `admin.rs`, `traits.rs` and `test_utils.rs`. Rows already stored
  in `span_buffer` in an existing database are left orphaned or cleaned at the end.
- The per-action log of agent work sessions (every Edit/Write/Bash call). Only the final
  summary is kept, as a Source.
- The live agent-activity panel (`ActivityFeed`).
- Separate stores for agent learnings and work sessions: both fold into the model (Lesson and
  Source) and their MCP tools (`learning_*`, `session_*`) are rewritten on top of it.

**Consequence to handle:** the review inbox UI and the card/search view live inside widgets
that are being removed, so they come back as new, small widgets built on the new model
(section 5). Until then the agent is the way in.

**Also kept:** the Dock (add widgets) and the QuickBar (theme settings, layout picker and the
desktop tabs).

**Rule for anything not listed:** what the new model does not use is removed. Before deleting
it, show the owner what it does.

## 8. Phased plan, each phase validated against "Claude Code alone" — open

## 9. Open points

- Owner is still thinking about whether any table or relation is missing.
- Albi's submodule: is its folder inside the project on the owner's disk with its own `.git`?
  (Decides whether its history can be read.)
- How the first import of `decisions.md` should be split into entities.
- Whether a whole-project graph comes back later; the History's Relations mode shows one
  thing and its neighbours instead.
- **Pending removal: the legacy MCP handshake.** `POST /mcp` still answers `initialize`
  (2025-03-26 to 2025-11-25) because Claude Code runs the 2026-07-28 runtime only in some
  sessions (it can also be forced back with `MCP_PROTOCOL_NEGOTIATION=legacy` or
  `MCP_SDK_GENERATION=v1`). Remove the `Era::Legacy` path in `elodyne-core/src/routes/mcp_http.rs`
  once Claude Code uses 2026-07-28 in every session; check its changelog when updating.
