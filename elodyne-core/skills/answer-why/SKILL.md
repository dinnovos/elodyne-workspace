---
name: answer-why
description: Answer why something in a project is the way it is, who decided or did it, when, and what else was decided around it, using Elodyne's memory and the project's commits. Use for questions like "¿por qué se cambió X?", "¿quién decidió Y?", "¿cuándo se hizo Z?", "qué se acordó sobre la pantalla de login", "who worked on billing".
---

# Answer "why" from Elodyne

1. **Search**: `entity_find` with the 2-4 key words of the question and `project` = the folder
   you work in. Add `kind=decision` when the question is about a choice.
2. **A screen, module or class is named**: `entity_find kind=component` with its name, then
   `entity_get` it with `depth=2` — it shows the decisions that affect it and its recent commits.
3. **Follow the chain**: `entity_get` the best match with `depth=2`. Read:
   - the reason: `fields.rationale` (and `alternatives`)
   - where it came from: `came_from` → the meeting, email or document
   - who: `decided_by`, `assigned_to`, `requested_by`
   - when: `occurred_at`, and the commits on the connected components
4. **Nothing recorded**: `commit_list` with `component`, `person` or `since` shows who changed
   it and when. Say plainly that the reason is not recorded — only the commits are.
5. **Answer** briefly: why, who, when, and the source with its date. Keep what is recorded
   apart from what you infer. If the user then explains the reason, offer to save it.
