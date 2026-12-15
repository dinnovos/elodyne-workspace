# Diagrams — design

**Status: draft for review. Nothing is implemented.** Written to be read and changed by the owner before any code.

A project keeps a list of **diagrams** that an agent writes and the person reads, comments, presents and keeps up to
date. They range from a three-box sketch to a process flow with lanes, branches and returns. They are part of the
project's memory, so they connect to what the memory already knows (decisions, components, conversations) instead of
being loose pictures.

## Goals

1. **Claude creates and updates them** from a sentence ("draw the flow of process X"). The person does not drag boxes.
2. **From simple to complex** with the same model: a handful of nodes, or dozens with lanes, groups and drill-down.
3. **They never get lost**: a list per project, searchable, with every change kept as a revision.
4. **They are discussed on**: comments and meeting notes pinned to a node or a relation, as memory entities.
5. **They can be shown to a client**: a presentation mode and a manual export.
6. **Safe and able to grow**: a new diagram type, a bigger limit or a new view must not need a rewrite.

## Non-goals (now)

- A visual editor (dragging nodes, drawing arrows). Changing a diagram means asking Claude, or editing its source text.
- Free-hand drawing that survives a diagram change (see "Ink", phase 4: it is tied to one revision).
- Live collaboration, network sharing or publishing. Nothing leaves the machine unless the person exports it.
- Writing into the project's folders. Elodyne's rule stays: it never writes there on its own.

## Decisions taken with the owner

- Diagrams are created by Claude, not drawn by hand.
- Quality of the drawing matters more than speed of delivery: a generic look is not acceptable for real work or client demos.
- It must be designed to grow safely before it is built.
- **We build our own model and renderer.** Confirmed by the owner. Archify is a reference only (see "Archify"): no dependency on it, no Node runtime inside the app.

## The model: a diagram is data, never code

A diagram is a JSON document (the *spec*) validated by the server against a closed schema. There is no HTML, script,
style or URL in it. The app draws it with its own code. This one rule carries most of the security and most of the
longevity.

```jsonc
// type "flow": a process with lanes, steps, branches and returns
{
  "schema_version": 1,
  "type": "flow",
  "title": "How a conversation reaches the memory",
  "lanes":  [{ "id": "terminal", "label": "Terminal" }, { "id": "core", "label": "Core" }],
  "nodes":  [{ "id": "hook", "lane": "core", "kind": "step", "label": "SessionStart hook",
               "detail": "Registers the conversation", "component": "entity:…" }],
  "edges":  [{ "id": "e1", "from": "start", "to": "hook", "label": "POST", "role": "main" }],
  "groups": [{ "id": "copy", "label": "Copy of the transcript", "nodes": ["read", "append"] }]
}
```

Rules every type follows:

- **Ids are stable and chosen by the author** (`[a-z0-9][a-z0-9_-]{0,63}`, unique inside the diagram). Comments,
  revisions, drill-down and links to the memory hang from them, so an update keeps ids and changes content.
- **No coordinates.** The author says *what* and *how it connects*; the layout engine decides *where*. (Archify makes
  the author place sequence messages by hand with a `y`; that is the opposite of "agile".)
- **Text is plain text**, length-limited, drawn as text (never HTML), like the conversation reader.
- **Links are internal only**: `component` (a component entity of the same project) and `drilldown` (another diagram of
  the same project). No external URL anywhere in a spec.
- **`deny_unknown_fields` everywhere**, `schema_version` always present.

### Types

Each type is a module with its own schema, layout and drawing behind one interface, as `GraphView` already does for the
relations graph (`GraphScene` / `GraphScene2D`). Adding a type never touches the others.

| Type | For | Phase |
| --- | --- | --- |
| `flow` | processes, decisions, returns, lanes of responsibility, groups | 1 |
| `sequence` | who calls whom, in order (participants, messages, returns, `alt`/`opt`/`loop` fragments) | 1 |
| `architecture` | components, boundaries, what talks to what | 2 |
| `state` | states and transitions | 2 |
| `erd`, `timeline` | tables and keys; dated events | 3, if wanted |

Phase 1 starts with two types on purpose: they exercise the two layout families (graph layout and a deterministic
sequence layout), so the interface is proven before more types are added.

## Storage

- **A diagram is an entity** of a new built-in kind `diagram`: title, summary, status and links come for free (search,
  archive, delete with "Deshacer", the History timeline, the relations graph). Its `content` holds the current spec.
  Adding the kind follows the documented list in `CLAUDE.md` ("To add a kind"): `KIND_TRAITS` (`from_conversation: true`,
  `is_event: true`, `is_open: false`), the catalog seed, `entity_save`'s text, `KINDS`, the four drawings and the two
  colour lines per theme.
- **Size.** `MAX_CONTENT_LEN` is 100,000 characters, which a large spec can exceed. A diagram gets its own cap, the way
  a source does (`MAX_SOURCE_CONTENT_LEN`), configurable: `ELODYNE_MAX_DIAGRAM_BYTES` (proposed default 512 KiB). Lists
  and graphs never carry the content; it is read on request.
- **Revisions.** A table `diagram_revision` (SCHEMAFULL, append-only): `diagram` (entity id), `rev` (1, 2, …), `spec`,
  `created_at`, `created_by` (`agent`, `user`), `note` (one line: what changed). The entity holds the head; every save
  that changes the spec appends a revision. At most `ELODYNE_MAX_DIAGRAM_REVISIONS` (proposed 50) are kept; the oldest go
  first. A save with the same spec as the head adds nothing. Nothing is ever edited in place in the revision table.
- **Layout is not stored in the spec.** It is computed, and cached in the browser keyed by `hash(spec) + layoutVersion`.
  Whether to also persist positions the person pins is an open question (below).

## Memory connections

- **Where it came from**: `came_from` to the conversation or source (a meeting) — the existing relation.
- **Comments and meeting notes pinned to a node or a relation.** A comment is an ordinary entity (note-like kinds that
  already exist: `idea`, `question`, `decision`, `task`) with an `anchor`: `{ diagram, node | edge }`. It keeps its
  `came_from` to the meeting. Open comments show on the diagram as markers; a click opens the same entity modal as
  everywhere else. How the anchor is stored (a field on the entity, or a note on the relation) is to be decided against
  `entity_relation`, which this draft did not read in detail.
- **Removed nodes never delete comments.** If an update removes a node that has comments, the comments stay, are shown
  as "this node no longer exists", and the save's answer to the agent says which ones, so it can move them.
- **Components.** A node may carry `component`. The diagram can then show which nodes point at files that changed since
  the revision (computed from commits, as components already are). This is what a loose diagram cannot do (phase 3).
- **Drill-down.** `drilldown` points to another diagram: overview → module → detail, with a "back" path.

## How Claude reaches it

No new tool. `entity_save` with `kind: diagram` and the spec in `content`; the server validates it. The twelve-tool total
stays, as the architecture rule asks.

- A skill `diagram` (`elodyne-core/skills/diagram/SKILL.md`, compiled in like the others) gives the steps: choose the
  type, read the type's schema and example, write the spec, save, read the answer. Its examples are validated by a test
  against the real schema, as skills' tool names already are.
- **Errors tell how to fix the call**: a list of the first N problems with the JSON path and the allowed values
  ("`nodes[4].lane`: no lane `core2`; lanes are `terminal`, `core`"), never the database's message.
- **The answer to a save says what changed**: nodes and edges added, changed, removed; the comments left without a node.
- The server's `INSTRUCTIONS` text stays under 4,000 characters; the diagram details live in the skill, not there.

## Rendering

- **SVG drawn by our own React code**, styled by the theme's CSS variables like the flat graph (`graph/scene2d.ts`), so
  `dark`, `light` and `jarvis` need no code. Node kinds get `--hw-*` colours per theme, checked by a test like the History widget's.
- **Layout** behind an interface `DiagramLayout`:
  - `flow`: a layered layout with lanes, ports, orthogonal routes and nested groups. The candidate engine is **ELK**
    (`elkjs`), run in a **Web Worker** so a big diagram never freezes the window. It is swappable.
  - `sequence`: our own deterministic layout (rows in order); no engine needed.
  - Output is deterministic for the same spec (a test).
- **Scale without breaking**: caps on nodes and edges; groups that fold; drill-down instead of an endless canvas; the
  viewer is loaded on demand (`React.lazy`), like the graph.
- **Interaction**: pan and zoom, select a node (keyboard too), highlight the path to or from it, search nodes by label,
  open a node's comments, follow a drill-down. Reduced motion respected.
- **Accessible**: every node and relation is reachable by keyboard; a text alternative lists nodes and relations (also
  what a screen reader and the search use).
- **Presentation mode**: full screen, no Elodyne chrome, light theme if asked, ← / → between the project's diagrams,
  Esc to leave. A later step-by-step "tour" of the main path.
- **Export**: SVG and PNG, by hand, from our own drawing (colours resolved to values). Nothing is saved to the project's
  folders; the browser or the system's save dialog decides where it goes.

## Security

| Risk | Answer |
| --- | --- |
| An agent or a paste injects script, HTML or styles | Diagrams are JSON data; every text is drawn as text; no HTML, no `href` to a URL, no inline style in the schema |
| A malformed or huge spec stalls the app | Closed schema (`deny_unknown_fields`), caps on bytes, nodes, edges, text length and nesting depth, all by env var; layout runs in a Worker with a time limit |
| A reference to another project's data | `component` and `drilldown` are checked: they must exist and belong to the same project |
| Data leaves the machine | Never on its own. Export and presentation are manual; there is no upload, publishing or sharing |
| Writing into the project | Never. Exports go where the person's save dialog says |
| Agents getting more power | No new MCP tool; the same `entity_save` rules, same `Access` class, same review inbox for what is saved with a doubt |
| Diagrams show internal names to a client | The person decides when to present or export; a presentation can hide comments |
| Spec migration breaks old diagrams | `schema_version` with a migration per step, each tested on saved fixtures |

## Tests

- Schema: a good and a bad case for every field; each example of the skill validates.
- Server: save, update (revision appended, same spec adds none, cap prunes the oldest), invalid ids, caps, cross-project
  references, removed node with comments, archive and delete.
- Layout: the same spec gives the same output; no overlapping nodes and no crossings on the sample set; a size ceiling.
- Interface: keyboard, selection, the comment markers, presentation mode, the three themes (colours checked as in
  `theme.test.ts`), reduced motion.
- A test is kept only if it fails when its bug is put back (the project's rule).
- Before any commit the four reviews the process asks for: security, stability, scalability, code quality.

## Phases

0. **Spike (no app code).** Three real diagrams (a simple one, a medium one, and "how a conversation reaches the
   memory") drawn with our model plus ELK and, for comparison, with Archify, looked at by the owner. Decides the layout
   engine and shows the real cost. Done: see "Spike results".
1. **Core**: a third-party notices file (ELK's EPL-2.0 text and copyright), kind `diagram`, schema for `flow` and `sequence`, validation, revisions, the widget (list, viewer,
   revisions, source view with validated editing, delete with undo), presentation mode, the skill.
2. **Comments and export**: nodes and relations carry comments from the memory (including meeting notes), SVG and PNG
   export, the `architecture` and `state` types.
3. **Alive**: `component` links with a "changed since" mark, drill-down, a diff between two revisions, a guided tour.
4. **Ink**: free-hand strokes over a diagram for live use, saved against one revision (never moved when the diagram
   changes; a diagram that moved on says "drawn on an earlier version").

Each phase is complete and committable on its own.

## Archify

[`tt-a1i/archify`](https://github.com/tt-a1i/archify) (Apache-2.0) was read as a reference: ten typed diagrams from a
JSON spec, a validate / deliver / browser-check pipeline, deterministic delivery. What this design takes from it: typed
diagrams from data, a schema the agent reads, stable ids, drill-down, a presentation mode, repair loops with precise
errors. What it does not take: the output is a closed HTML page (about 900 KB each) that cannot be edited or connected to
the memory and would have to run inside a sandbox; some types need hand-placed coordinates; it is another project's
release cycle. If code is ever copied, the licence and its NOTICE are kept.

The owner looked at its output and did not like it: the drawings are attractive but the page feels heavy. A light,
quiet look (like the prototype's) is the target for ours. Facts behind "heavy": each diagram is about 900 KB because the
whole viewer travels inside it; colours are fixed per component type and only four presets exist (`classic`,
`signal-flow`, `blueprint`, `editorial`), so it cannot follow Elodyne's themes without editing its template.

## Spike results (phase 0, 2026-12-14)

Same three processes (5, 11 and 22 nodes; the last is "how a conversation reaches the memory", built from the real code)
drawn with Archify 3.3.5 and with a throw-away prototype on `elkjs` 0.12.2. Outputs are in the session's scratch folder,
not in the repository. Judged from screenshots; the owner has not looked at them yet.

| | Archify (architecture, auto layout) | ELK prototype (our own SVG) |
| --- | --- | --- |
| Simple (5 nodes) | Clean, but a plain vertical chain | Clean |
| Medium (11 nodes, branches) | Readable; branches cramped, text small, lanes lost | Readable with real lanes; a few labels sit on lines |
| Complex (22 nodes) | **Refused**: the drawing became 2,739 px wide and arrow text fell to 4.9 px (its floor is 6 px) | Drawn with 4 lanes, but 4,100 px wide: a single left-to-right strip |
| Viewer (route trace, lens, search, export, themes) | Excellent, a clear bar to meet | None yet: all to be built |

What it taught:

1. **ELK has no swimlanes.** Lanes as compound nodes (the obvious way) scatter the lanes and loop the arrows around the
   drawing: unusable. What works is a hybrid: ELK orders the columns (model order by lane), the lane bands are fixed by us,
   and a second ELK pass in interactive mode only routes the arrows. The result has true lanes and orthogonal routes.
   So the layout module is "our lane logic + ELK for order and routes", not "call ELK".
2. **A deep process is wide, in any tool.** Archify's workflow type caps at 6 columns; its architecture type refuses a
   too-wide drawing. A 14-step process does not fit one screen at readable size. The design already has the answer:
   fold groups, drill-down from an overview to a part, and zoom, instead of one giant canvas. The spec should let an author
   split a long process into linked diagrams from the start (`drilldown`).
3. **Details to fix in the prototype**, not blockers: decision diamonds must be sized to their text, labels must avoid
   lines, and some routes cross.
4. **The real gap is the viewer, not the layout.** Archify's interaction (trace a route, focus, search, export) is what
   makes its diagrams useful in a meeting. Phase 1 must budget for it.

### Second spike: component map of a large real project

A .NET solution of the owner's (33 projects without tests, 86 references, read from the `.csproj` files, read only).
Drawn with ELK compound nodes (groups inside the drawing) in three views of the same data.

- **Overview** (6 groups, arrows carry how many references they stand for): clear at a glance.
- **Focus on one project** (it, what depends on it, what it depends on; 17 nodes): very clear and the most useful view.
- **Everything at once** (33 nodes, 86 arrows): unreadable, a tangle of parallel lines. Layout took under half a second,
  so the limit is reading, not computing.

Consequences for the design: the default view of a big graph is the **overview with groups folded**, entering a group
or **focusing a node** shows the detail, and "show everything" is an option, not the first screen. A group-level edge with a
count must be a first-class thing in the layout module. A map like this can be **derived from source** (the references came
from the project files, nothing was invented by a model), so the spec needs an origin per diagram ("generated from X at
commit Y") and a way to regenerate it. Groups were assigned by name in this prototype; a real generator needs its own
rule or a person's choice.

## Open questions for the owner

1. ~~**Layout engine licence.**~~ Resolved in practice, pending legal confirmation: `elkjs` 0.12.2 declares
   `EPL-2.0 OR GPL-3.0-or-later`; we take EPL-2.0 (never the GPL option, which would spread to the whole app). EPL-2.0
   allows commercial and closed use and does not reach Elodyne's own code or the diagrams made with it. It asks for the
   licence notice and text to ship with the app (a third-party notices file, phase 1) and, only if ELK's own files are
   modified and distributed, that those changes be published under EPL-2.0. It is imported as a package, never copied
   into our files. A lawyer should confirm before a commercial release. `dagre` (MIT) stays as the fallback behind the
   `DiagramLayout` interface.
2. **Pinned positions.** May the person drag a node and have that remembered? Recommended: not in phase 1.
3. **Comment anchor storage** (a field on the comment, or on the relation): decided against `entity_relation`.
4. **Defaults**: `ELODYNE_MAX_DIAGRAM_BYTES` 512 KiB, 50 revisions, and the node and edge caps (proposed 300 nodes, 600
   edges per diagram).
5. **Phase 1 types**: `flow` and `sequence`, or `flow` only.
6. **Where the list lives**: a new widget "Diagramas", or a tab of the Projects hub. Recommended: its own widget (the
   desktop of each project), plus the hub's per-project count.

## Not verified yet

This draft rests on reading `catalog.rs` (`KIND_TRAITS`, relations), `entity_store.rs` (content limits) and the project's
conventions. Not read in depth: `entity_relation` (anchor storage), the SurrealDB schema file's migration pattern, the
widget registration for a new type, and ELK's behaviour on the sample diagrams (that is what the spike is for).

## Built so far: the minimal version (2026-12-15)

The first version built is smaller than the phase 1 above, by the owner's decision ("a minimum first, inside a new
widget with the list"):

- Type `flow` only (no `sequence`), with optional lanes. Limits: 100 nodes, 200 edges, 256 KiB (environment variables
  `ELODYNE_MAX_DIAGRAM_*`), lower than the 300/600/512 KiB proposed for the full design.
- A diagram is a built-in entity kind `diagram`; the `diagram_revision` table, comments, ink, export, folding groups
  and component links of the full design are **not** built: an update replaces the previous spec.
- The widget "Diagramas" exists on project desktops only. Claude writes through `entity_save` and the `make-diagram`
  skill; the person reads, zooms, presents full screen and deletes.
- Layout: ELK in a Web Worker, hybrid for lanes as found in the spike. Renderer: our own SVG, themed with CSS variables.

