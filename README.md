# Elodyne

**A personal workspace controlled by AI.**

Elodyne is a desktop app where your tools — chat, tasks, memory, kanban, knowledge graph —
live as floating widgets on a canvas. What makes it different: the canvas is not just for
the user. Any AI agent connected via MCP can see it, organize it, and control it completely.

---

## The idea

Most AI tools live in a separate chat box. You describe your context, the agent responds,
and you manually act on the result. Elodyne eliminates that gap.

The agent lives **inside the same space as the user** — it sees what widgets are open, knows
your personal memory, and can act directly on the interface. You can ask it to open a widget,
rearrange the canvas, change the theme, or search your knowledge graph, and it happens in
front of you, in real time.

**For the user:** an augmented desktop — everything in one place, no context switching,
with an agent that is always up to date with what you are working on.

**For the agent:** a two-layer environment:
- A **persistent memory** (knowledge graph) to store and retrieve information across sessions
- A **controllable canvas** to open widgets, organize the interface, and react visually

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│  Desktop app (Tauri + React)                         │
│                                                      │
│  ┌────────┐  ┌──────────┐  ┌───────┐  ┌─────────┐  │
│  │  Chat  │  │ Knowledge│  │ Tasks │  │  ...    │  │
│  └────────┘  └──────────┘  └───────┘  └─────────┘  │
│                    floating widget canvas            │
└──────────────────────┬──────────────────────────────┘
                       │ WebSocket (canvas control)
                       │
┌──────────────────────▼──────────────────────────────┐
│  elodyne-core  (Rust + Axum — port 3335)             │
│                                                      │
│  Knowledge graph API  ←──── SurrealDB                │
│  Canvas WebSocket relay                              │
│  MCP SSE endpoint  ◄──────── Claude Code / agents   │
└─────────────────────────────────────────────────────┘
```

**elodyne-core** is the single backend sidecar. It serves the knowledge graph REST API,
relays canvas control commands to the desktop, and exposes everything to external agents
via the MCP protocol.

---

## MCP tools

Connect any MCP-compatible agent (Claude Code, etc.) to `http://localhost:3335` and it gets
access to:

| Tool | Description |
|------|-------------|
| `knowledge_search` | Search personal knowledge graph by text |
| `knowledge_read` | Read a node by id or title |
| `knowledge_save` | Save a note or analysis |
| `knowledge_update` | Update title, content, or tags |
| `knowledge_link` | Create a link between two nodes |
| `knowledge_delete` | Archive a node |
| `knowledge_list` | List nodes with filters |
| `knowledge_edges` | Get all links of a node |
| `knowledge_unlink` | Delete a specific link |
| `canvas_get_state` | Read current canvas state |
| `canvas_set_layout` | Set desired layout declaratively |
| `canvas_send_event` | Send real-time events (chat.inject, etc.) |

---

## Stack

| Layer | Technology |
|-------|------------|
| Desktop shell | Tauri 2 |
| Frontend | React 18 + Vite 5 |
| State | Zustand |
| Backend | Rust + Axum 0.8 |
| Database | SurrealDB 2 (embedded) |
| Agent protocol | MCP over SSE |
| Canvas protocol | WebSocket (declarative layout) |

---

## Running locally

```bash
# Terminal 1 — backend sidecar
cd D:/proyectos/dinnovos/elodyne
cargo run -p elodyne-core

# Terminal 2 — frontend
cd D:/proyectos/dinnovos/elodyne
npm run dev
# → http://localhost:5180
```

Connect Claude Code to the MCP:
```bash
claude mcp add elodyne --transport sse http://localhost:3335/api/v1/mcp/sse
```

---

## Project structure

```
crates/elodyne-memory/   — SurrealDB knowledge store and graph types
elodyne-core/            — Axum HTTP binary (port 3335)
src/                     — React + Vite frontend
src-tauri/               — Tauri shell (sidecar launcher, tray icon, local DB)
```
