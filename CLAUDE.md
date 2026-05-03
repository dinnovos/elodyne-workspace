# Elodyne Integration — Claude Code

This project is connected to **Elodyne** (AI workspace at `http://localhost:3335`).
Tools are available via MCP. The session-start hook injects project context automatically.

---

## Project
- **Name**: Test Elodyne QA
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

## Session startup

1. `project_id` is `8d34f470-ec42-4177-9094-86ae122fa7ba` — use it in kanban and canvas calls.
2. Pick a unique `agent_id` for this session (e.g. `claude-test-elodyne-qa-XXXX`).
3. Call `kanban_next_task` with `project_id: "8d34f470-ec42-4177-9094-86ae122fa7ba"` to pick up pending work.

---

## Task workflow

| Step | Action |
|------|--------|
| Pick up | `kanban_move_task(id, task_status: "doing")` |
| Finish   | `kanban_move_task(id, task_status: "done")` |
| Create   | `kanban_create_task(title, project_id, created_by_name: "Claude")` |
| Search knowledge | `knowledge_search(query)` |
| Save workflow | `knowledge_save(title, content, node_type: "workflow")` |

---

## Visual feedback

For any operation > 2 seconds:
```
canvas_send_event
event_type: "agent.thinking"
payload: { agent_name: "Claude Code", thinking: true, project_id: "8d34f470-ec42-4177-9094-86ae122fa7ba" }
```
Send `thinking: false` when done.