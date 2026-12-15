---
name: make-diagram
description: Draw a diagram of how something works (a process, a flow, who does what) and keep it in Elodyne's Diagramas list, or change or replace one. Use when the user asks for a diagram, flow or process map ("hazme un diagrama del flujo de registro", "dibuja cómo funciona el cobro", "actualiza el diagrama de...").
---

# Make a diagram in Elodyne

A diagram is **data, never code**: you write the content of an entity of kind `diagram` as JSON; the
person sees it drawn in the Diagramas widget of the project's desktop. You never give positions,
colours, HTML or styles: Elodyne places everything.

1. **Understand what is being drawn.** Read what you need (the code, the sources in Elodyne) to be
   right; a diagram that is wrong is worse than none. If the process is unclear, ask.
2. **Look for an existing one**: `entity_find kind=diagram` with the key words. If there is one for the
   same thing, update it (`entity_save id=...`) instead of making a second; the new content replaces the
   old one, so send the whole diagram.
3. **Save it** with `entity_save`:
   - `kind=diagram`, `project` = the folder you work in
   - `title`: what it shows, in one line ("Flujo de registro de usuarios")
   - `summary`: one sentence on what it is for
   - `content`: the diagram's JSON **as a string** (below)
   - `session` and `quote` as for any other item, `links`: `affects` → the components it describes,
     `came_from` → the source (meeting, document) it was drawn from
4. **If the save is refused**, the error says where (`nodes[3].lane`, `edges[0].to`...) and what is
   allowed: fix exactly that and save again. Do not shorten the diagram to get round a limit; split it.
5. **Confirm** in one line what you saved and where to see it ("en el widget Diagramas").

## The JSON

```json
{
  "schema_version": 1,
  "type": "flow",
  "lanes": [{ "id": "user", "label": "Persona" }, { "id": "app", "label": "Aplicación" }],
  "nodes": [
    { "id": "start", "lane": "user", "shape": "pill", "label": "Pide crear cuenta" },
    { "id": "check", "lane": "app", "shape": "diamond", "label": "¿Datos válidos?", "detail": "formato y duplicados" },
    { "id": "save", "lane": "app", "shape": "database", "label": "Crea la cuenta" }
  ],
  "edges": [
    { "id": "e1", "from": "start", "to": "check" },
    { "id": "e2", "from": "check", "to": "save", "label": "sí" },
    { "id": "e3", "from": "check", "to": "start", "label": "no", "role": "error" }
  ]
}
```

- `schema_version` is 1 and `type` is `flow`. Nothing else is accepted: no other keys.
- `lanes` (optional, up to 12): who or what is responsible, drawn as horizontal bands. Use them only
  when several actors take part, and then **every node has a `lane`**.
- Node `shape` (default `rounded`): `rounded` an ordinary step, `pill` where something starts or
  ends, `diamond` a decision, `rect` a plain box, `database` something stored, `document` a file or
  page, `cloud` something outside the system.
- Edge `role` (default `normal`): `normal` the usual way on, `branch` an alternative, `async`
  something that happens on the side and is not waited for, `return` a way back to an earlier step,
  `error` what happens when something fails.
- `id`s are lowercase letters, digits, `-` and `_` (up to 64), unique, and **stable**: when you update
  a diagram keep the ids of what did not change.
- Text is plain text only: `label` up to 80 characters, `detail` up to 120, an edge `label` up to 40.
  No markdown, no HTML, no links.
- Write the texts in the language the user speaks to you, with its normal spelling and accents ("sí", "¿Datos
  válidos?"), never stripped of them.
- Size limits: 100 nodes, 200 edges, 256 KiB. In practice aim for 6 to 15 nodes.

## Drawing it well

- One diagram, one question ("how does a user register?"), not the whole system. A big subject is
  several diagrams, each linked to the same components.
- Short labels that say what happens, a verb first ("Valida los datos"); the how goes in `detail`.
- Every decision (`diamond`) has a labelled edge for each way out.
- Show the failure paths that matter with `error` edges, not every possible one.
- Do not draw what you did not verify; if a step is a guess, say it in the answer to the user, not in the
  diagram.
