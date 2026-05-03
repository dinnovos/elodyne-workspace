# Elodyne Integration

This project is connected to **Elodyne** — an AI workspace running at `localhost:3335`.
You have access to Elodyne tools via MCP for task management and visual feedback.

---

## Session startup — do this first, every session

1. Call `project_list` and find the entry whose `name` or `path` matches this project.
2. Store that `project_id` — use it in every canvas_send_event for this session.
3. Pick a unique `agent_id` for this session (e.g. `cc-PROJECT_NAME-XXXX`).
4. Call `kanban_list_tasks` with `project_id` and `task_status: "todo"` to see what's pending.

---

## Task workflow

| Step | Action |
|------|--------|
| Pick up a task | `kanban_move_task(task_id, task_status: "doing")` |
| Finish a task  | `kanban_move_task(task_id, task_status: "done")` |
| Create a task  | `kanban_create_task(title, project_id, created_by_name: "Claude")` |

---

## Visual feedback — required for every operation > 2 seconds

Mission Control in Elodyne shows what you're doing in real time.
Always keep it updated — the user is watching.

### Starting a long operation
```
canvas_send_event
  event_type: "agent.thinking"
  payload: {
    agent_name:  "Claude",
    agent_id:    "<your agent_id>",
    thinking:    true,
    task:        "<what you are doing>",
    project_id:  "<project_id>",
    task_id:     "<kanban task id, if working on one>"
  }
```

### Reporting progress on a multi-step operation
```
canvas_send_event
  event_type: "agent.progress"
  payload: {
    agent_name:   "Claude",
    agent_id:     "<your agent_id>",
    operation_id: "<unique id for this operation>",
    label:        "<operation description>",
    current:      <steps completed>,
    total:        <total steps>,
    project_id:   "<project_id>",
    task_id:      "<kanban task id, if applicable>"
  }
```
Send `current == total` to mark the operation complete (bar disappears, feed entry added).

### Finishing
```
canvas_send_event
  event_type: "agent.thinking"
  payload: { agent_name: "Claude", agent_id: "<your agent_id>", thinking: false, project_id: "<project_id>" }
```

---

## Rules

- Always include `project_id` in every `canvas_send_event`
- Always include `agent_id` — use the same one throughout the session
- Always send `thinking: false` when you finish a long operation
- Move tasks to `doing` when you start them, `done` when you finish
- If the user says "haz las tareas pendientes" — call `kanban_list_tasks` first
