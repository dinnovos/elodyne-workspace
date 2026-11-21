# Phase 2 — The living project map

> Status: **approved** (2026-11-21) — steps 1 (git reader + Actividad timeline), 2 (goals) and 3 (Claude keeps the map) implemented; 4 (Panorama: summary, timeline and filtered node view) and 5 (Home widget) implemented.
> Builds on phase 1 (folders, modules, people, decisions, one desktop per project).

## 1. The problem

On a real project the knowledge is scattered: code changed by several people, documents in
many formats, what each person discussed with their own Claude, and what each one keeps in
their head. Nobody has the full map. Typical symptoms:

- two people build the same thing without knowing it;
- a status table written by hand goes stale within days;
- catching up after a few days away means reading commits, chats and documents one by one;
- with several projects at once, it is hard to know which one needs attention today.

Elodyne must **bring order to that chaos without asking anyone to change how they work** —
the colleague who never opens Elodyne included. Elodyne adapts to the project; the project
does not adapt to Elodyne.

## 2. The idea in one paragraph

Every project has **one living map**: goals, tasks, decisions, people, code changes,
documents and problems found, all connected. The map **builds itself**: commits from anyone
enter it automatically, and in every session Claude adds what it discovers and connects it
where it belongs. The project's **Panorama** shows that map in two ways — **a timeline**
(what happened, when) and **a node view** (how things connect) — under a short summary of
where the project stands and what needs attention.

## 3. Principles

1. **Collect without asking.** Sources are what already exists: git history, the project's
   documents, Claude sessions. Nobody else has to install or maintain anything.
2. **Claude understands, Elodyne remembers and shows.** Claude Code reads, interprets and
   classifies (it is the user's own subscription — Elodyne needs no AI of its own). Elodyne
   stores, connects, computes status and displays.
3. **The order comes from Elodyne, not from the project.** If the project has a written plan,
   Claude uses it. If it doesn't, Claude proposes one from what it finds and the user corrects
   it. No document format is imposed.
4. **Never interfere.** Elodyne reads the project; it does not modify it. At most it
   *suggests* (e.g. "this status table looks out of date").
5. **No silent guesses.** When Claude is unsure where something belongs, it goes to a
   *"to review"* inbox instead of being filed wrongly.

## 4. What the user sees — the Panorama

The center of each project's desktop (the Kanban and the graph remain, as complements).

**Summary (top).** Where the project stands (goals and their status), alerts, what changed
since the user's last visit, and what is next for the user.

**Timeline view — "what happened, when".**

```text
20-oct  Ignacio publishes the plan (v3)
26-oct  Tasks handed over to Nahiara
19-nov  Jorge finishes the weighted score (PR #335)
20-nov  Nahiara drops her own weighted score: it already existed   ⚠
20-nov  Nahiara closes items 1-5 of phase 3
```

**Node view — "how it connects".**

```text
Phase 3 ──► Item 6 weighted score ──► Jorge
                  │                     │
                  └── decision "use last GPS position"
                                        └── files touched
```

Both views are **filtered** — by goal, module, person or period — so the map never becomes
an unreadable tangle.

**Home (several projects).** One card per project with its signals: new work by others,
goals at risk, the user's own work that stalled. It answers "which project needs me today?".

**Alerts worth having from day one:** two people working on the same goal or the same files;
a goal with no activity for a long time; a hand-written status that contradicts git.

## 5. How the map grows

**Automatically, without Claude — git.** Every commit, branch and merge becomes a timeline
event, linked to its author (people are matched by git email) and to the modules whose paths
it touches. Read-only.

**In every Claude session.** Claude gets the tools and the instructions to keep the map up to
date as part of normal work:

- something exists that nobody had recorded → add it, connected to its goal and module;
- a decision is made in conversation → record it with its reason, who made it and what it
  affects;
- a problem or a pending item appears → add it, linked to what it blocks;
- a commit's meaning is unclear ("Phase 3, items 1 and 2") → link it to the right goal.

**Guards against noise:** Claude searches before adding (no duplicates); unsure items go to
the *to review* inbox, resolved by the user in one click; every entry keeps where it came
from (commit, session, document) so it can be checked.

## 6. What changes in the model

Kept as is: people, modules, decisions, links, folders, project desktops.

New:

| Concept | What it is |
|---|---|
| **Goal** | Something the project must achieve, possibly nested (phase → item). Status computed from linked work, overridable by the user. Has an owner (person) |
| **Activity event** | A dated fact from git (commit, merge, branch) or from a session. Links to person, modules, goals |
| **Review item** | Something Claude added without being sure where it belongs |

Goals are knowledge nodes like everything else (graph-first). Activity events are
high-volume and append-only, so they get their own table, linked to nodes. **Review items
live in their own small table too** (`review_item`), not in the graph: they are workflow
state, not knowledge — as nodes they would show up in the graph and in searches as noise.
Accepting one creates the real nodes and links; the entries Claude records keep their
provenance (`created_by`, `created_by_name`, `agent_context`) on the node itself.

## 7. Delivery plan

1. **Git reader** — import commits, merges and branches (read-only) as activity events,
   linked to people and modules. Incremental: only what is new since the last import.
2. **Goals** — the model, MCP tools for Claude to create and link them (from a written plan
   or proposed from scratch), computed status.
3. **Claude keeps the map** — session instructions plus "add and connect" tools, the *to
   review* inbox, provenance on every entry.
4. **Panorama** — summary, timeline view, filtered node view.
5. **Home** — the multi-project view with its signals.

Each step is usable on its own: after step 1 the timeline already shows what everyone did.

## 8. Open questions

1. **Remote branches.** Seeing a colleague's work before it reaches the main branch needs
   `git fetch`, which updates references inside `.git` (never the working files). Automatic,
   or a manual "refresh" button? Proposal: manual button.
2. **Pull requests** (GitHub via `gh`): a merged PR is a natural "delivered" signal. Include
   from step 1, or later? Proposal: later, git first.
3. **Writing back.** Should Elodyne ever update the project's own documents (e.g. a status
   table)? Proposal: never by default; it suggests, the user or Claude applies.
4. **Graph rendering at scale.** The current graph widget is fine for filtered views; if real
   maps get large, revisit the renderer (Sigma.js was already evaluated as an option).

Resolved: (1) manual "refresh" button for `git fetch`; (2) pull requests later, git first;
(3) Elodyne never writes back by default, it only suggests; (4) keep the current renderer and
revisit only if real maps outgrow it.
