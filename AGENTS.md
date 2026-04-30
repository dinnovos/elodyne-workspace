# Agent Instructions — Test Elodyne QA

Connected to **Elodyne** (AI workspace at `http://localhost:3335`).
MCP tools available via SSE at `http://localhost:3335/api/v1/mcp/sse`.

---

## Project
- **project_id**: `8d34f470-ec42-4177-9094-86ae122fa7ba`
- **Stack**: Rust + Axum + SurrealDB + React + Vite + Tauri

---

## Conventions

- Use cargo check before commit
- No unwrap() in library code
- All routes return impl IntoResponse

---

## Gotchas

- SurrealDB SCHEMAFULL ignora campos sin DEFINE FIELD

---

## Tools

- `knowledge_search` — search project knowledge and workflows
- `kanban_next_task` — get next pending task
- `kanban_move_task` — update task status
- `learning_save` — persist new conventions discovered this session
- `canvas_send_event` — send visual feedback to the workspace