# Agente widget — plan

Status: proposed, nothing built yet. Sketch (Spanish UI, dark theme only): the "Elodyne — widget Agente: boceto"
artifact in the owner's Claude account; it is not versioned with the code. Its four boards are named below as
**Main**, **Detalle**, **Archivos** and **Paneles**.

## Goal

Make the **Agente** widget (type `terminal`, the shell plus the conversation panel) the place where a project's
Claude Code work is run and followed: several sessions side by side, the files they touched, and the person's
corrections, without leaving the widget. Nothing that waits for the person should go unnoticed.

The plain **Terminal** widget (type `shell`) is not part of this plan and does not change.

## Decisions already taken

- **Several live sessions per widget.** Each session has its own server shell (its own key); switching in the list
  does not stop the one being left. One session is on screen at a time; for two side by side, open two widgets.
- **Sessions list on the left**, collapsed or widened by dragging its edge. The right panel gets the same
  behaviour. Dragging below the minimum, a double click on the edge or the panel's button folds it. Widths and
  folded state are remembered. The terminal never gets narrower than about 360 px: panels fold first.
- **Renaming a session** keeps the name in the widget's own config (`sessions[].name`), never written into Claude
  Code's files, which stay read only. Emptying it brings back Claude's own title. Known limit, accepted: the name
  goes with the widget, so closing the widget loses it (the conversation keeps Claude's title).
- **Files next to the terminal** as tabs: Markdown, images and PDF. The panel gets an "Archivos" tab listing what the
  session read, edited or created, built from the actions the conversation copy already keeps.
- **The one write rule.** Elodyne never writes into a project's files on its own. It writes only when the person
  saves by hand in an editor: an existing text file inside the project's folders, manual save only, refused when the
  file changed on disk since it was opened, written whole or not at all, never autosaved, never for an agent. The
  list of editable types starts at `.md`, `.markdown`, `.txt` and only grows. (Recorded in `CLAUDE.md`.)
- **Comments for Claude.** Select text in a file, write a comment, collect several, send them as one pointer typed
  at the prompt. Enter is never pressed (same mechanism as `retake.ts`).
- **Left out on purpose:** worktrees, orchestration, an embedded browser, remote hosts, a code editor and a diff
  viewer (the code editor is the later step the save mechanism is built for).

## How a phase is accepted

A phase is done only when all three hold:

1. **Its tests pass**, and each test is worth keeping: it fails when its bug is put back (checked by reintroducing
   the bug, as `CLAUDE.md` asks). `npx tsc -b` and `npm test` are clean; `cargo test` for the crates touched.
2. **It matches the sketch, in every theme and in every empty state.** The owner compares the real widget with the
   boards named in the phase, in dark, light and jarvis, and with the empty and failure states of "Themes and empty
   states" above. Every control has an accessible name and a visible focus.
3. **The owner has seen it run** in the desktop app (the app and any orphan `elodyne-core.exe` closed first).
   No browser is installed here, so the visual check is the owner's.

## Themes and empty states (required in every phase)

The sketch drew only the dark theme and only the "full" cases. Neither is optional in the real widget, so **a phase
does not start until its boards for both exist in the sketch**, and it is not accepted without them.

**Themes (dark, light, jarvis).**

- Every colour comes from the theme's variables; none is hardcoded in a widget source. The state colours (working,
  waiting, resting; created, edited, read; the kinds' colours) get their own variables with a set per theme, like the
  History widget's `--hw-*`, instead of the hex values the sketch used.
- Text never uses `--color-white`, `--warning`, `--success` or `--accent-bright`. A test checks every new colour
  pair against its real background at 4.5:1 for text (3:1 for large text and icons), the way `theme.test.ts` does.
- Colour is never the only signal: the dot's state is also in the row's text ("Trabajando", "Espera tu respuesta")
  and its accessible name.
- Switching theme while the widget is open repaints it at once, including the terminal's own palette, the Markdown
  viewer and the editor, with no reload. A test switches the theme and checks the variables the widget reads.
- The pulse of a working session and every fold or drag animation stop with `prefers-reduced-motion`.

**Empty, loading and failure states (each one has words, one action and an accessible name).**

| Where | State | What the person sees |
| --- | --- | --- |
| Sessions list | Project with no sessions | "Todavía no hay sesiones" and a "Nueva sesión" button |
| Sessions list | Search with no match | "Ninguna sesión coincide con «…»" and "Limpiar búsqueda" |
| Sessions list | Reading it | A few placeholder rows, then the list; an error reads "No pude leer las sesiones" with "Reintentar" |
| Sessions list | Limit of live sessions reached | "Ya tienes N sesiones abiertas: cierra una para abrir otra"; the button stays disabled with that reason |
| Session | Its shell ended or the server dropped it | The row rests; the terminal says "Finalizado" or "Error de conexión" with "Reconectar" (as today) |
| Session | Widget with no project (main desktop) | The list holds only sessions opened from "Proyectos"; with none, an invitation to open one there |
| Files tab | The session touched nothing | "Esta sesión todavía no ha tocado archivos" |
| Files tab | A touched file no longer exists or is outside the folders | The row stays, greyed, "El archivo ya no está"; clicking explains it instead of failing |
| Viewer | File too big, unsupported type, unreadable | A message naming the reason and "Abrir en el explorador" when the desktop app can |
| Viewer | Empty file | "Archivo vacío" (and Editar still works) |
| Editor | Saving failed (permissions, disk full) | The text stays in the editor, the tab stays dirty, a message says why; nothing is lost |
| Editor | The file changed on disk | The amber banner of the sketch; nothing is written |
| Editor | The file was deleted while open | "El archivo ya no existe"; "Guardar" is disabled |
| Comments | None yet | "Selecciona texto en el archivo para dejar un comentario" |
| Comments | Sending without an open shell | "Enviar" disabled, "La terminal no está conectada" |
| Panels | A saved width no longer fits the widget | It is clamped, never hides the terminal |
| Saved / Archivos tabs | Loading and error | Same wording and "Reintentar" as the History and Conversations widgets |

Each row is a test that renders that state and checks its text, its action and that nothing is thrown.

## Phases

- [ ] **1. Several sessions in one widget.** Per-session shell keys; the sessions list with live state; the amber
  "waits for you" count from what the conversation left open; new, resume, resume as a copy; rename; pin; closing
  a session ends only its shell. The close guard asks about every live session. A named constant limits live
  sessions per widget.
  - *Matches the sketch (Main, Detalle):* the list has "Nueva sesión" (with its Ctrl N hint) and a search box; two
    groups, "EN CURSO" and "ANTERIORES"; a row is a state dot, the name, one line of context and, at most, an amber
    count. The dot is blue and slow-pulsing while working (still with reduced motion), amber when it waits, a hollow
    grey ring at rest. The selected row has the blue tint. Hover or focus shows rename, resume as a copy and "más";
    renaming is inline with "Enter guarda · Esc cancela" (double click, F2 or the pencil); a name the person gave
    shows a small pencil. The header shows the session's name and the folder with its branch; the shell's path
    (`cmd.exe`) and "Conectado" move to a thin bar at the bottom. The footer says how many sessions the project has.
  - *Tests:* ending a widget ends every one of its shells and no other widget's; switching keeps the left shell
    alive; the limit refuses a new session and says why; the close guard counts every live session; the alias is
    saved and cleared (empty restores Claude's title) and Claude Code's files are never opened for writing; the
    amber count equals what is open; a session list row renders each state; rename keyboard flow (F2, Enter, Esc);
    a layout saved before this change (one shell per widget) still opens as one session.
- [ ] **2. Resizable and foldable panels.** `usePanelWidth` generalised to both sides; fold by dragging below the
  minimum, by double click on the edge and by the button; remembered per side; automatic folding in a small widget;
  the terminal refits when either width changes.
  - *Matches the sketch (Paneles):* the four moments of the edge: a thin line at rest, the blue edge on hover with
    the side-to-side cursor, the width shown while dragging ("264 px"), and an amber edge with "Suelta para plegar"
    below the minimum. Folded, the list is a 52 px strip of state dots (amber ones keep warning) with the "+" button;
    the right panel is hidden and comes back with the "Guardado" button, which keeps its count. A small widget folds
    both panels before the terminal drops under about 360 px.
  - *Tests:* width clamps to its minimum and maximum; below the minimum it folds, and restoring brings back the last
    width; both sides remembered separately and a corrupt saved value is ignored; arrow keys on the focused edge;
    the terminal's size is recomputed after a drag, a fold and a restore; the small-widget rule.
- [x] **3. Files as tabs, read only.** A server read endpoint for `.md`, images and PDF inside the project's folders
  only (canonical path inside a root, no link leaving it, size cap); the Markdown viewer; the "Archivos" tab fed
  from the conversation copy.
  - *Matches the sketch (Archivos):* tabs above the centre — "Terminal" first, then each open file with its icon and
    name, the open one raised; the terminal stays alive behind its tab. The "Archivos" tab of the right panel lists
    "QUÉ TOCÓ ESTA SESIÓN": a label (Creado green, Editado amber, Leído grey), then the path in monospace; a row
    opens its file. Markdown shows headings, lists, task boxes and code as in the sketch; text is never HTML.
  - *Tests (security first):* a path outside every root, with `..`, with a link leaving the root, a device name,
    a network path, an unknown type and a file over the cap are all refused; a file inside a root is served; the
    request carries a file id or relative path, never trusts an absolute one; the list of touched files comes from the
    copy and marks create/edit/read correctly; the viewer never renders raw HTML from a file.
- [ ] **4. Safe save and Edit.** The write endpoint with the rules above (hash of what was opened, atomic write);
  Ver/Editar, Ctrl+S, and the "Claude changed this file" notice. Update the comment in `project_roots.rs` and the
  security section of `CLAUDE.md` when it lands.
  - *Matches the sketch (Archivos):* a "Ver | Editar" switch and a "Guardar  Ctrl S" button that is dim until there
    is something to save; an amber dot on the tab and "Cambios sin guardar" in the bottom bar while dirty; in edit
    mode, line numbers and a monospace editor; when the file changed on disk, an amber banner "Claude cambió este
    archivo hace N min. No se guardará encima de lo suyo." with "Ver sus cambios" and "Conservar la mía".
  - *Tests:* saving writes exactly the text and nothing else, atomically (an interrupted write leaves the old
    file); a changed hash refuses and writes nothing; a new, renamed, deleted or non-editable file is refused;
    a path outside the roots is refused; no autosave (nothing is written without Ctrl+S or the button); closing a
    tab with unsaved changes asks first; an agent-facing surface (MCP, hooks) has no way to reach the write.
- [ ] **5. Comments for Claude.** Selection in the viewer, the list of comments, "Enviar a Claude".
  - *Matches the sketch (Archivos):* selecting text marks it and opens "Comentario para Claude" with Cancelar and
    "Añadir comentario"; the right panel lists "COMENTARIOS PARA CLAUDE · N" with file and line; the button
    "Enviar los N a Claude" types into the prompt, and "Se escribe en el prompt de la terminal. Tú pulsas Enter."
    is true.
  - *Tests:* the typed text is cut down like `retakePrompt` (no `$`, backticks or quotes from the file's text can run
    at a bare shell prompt); Enter is never sent; sending needs an open socket; comments survive switching tabs and
    are cleared once sent.
- [ ] **6. Later, each its own decision:** a jump palette across sessions, files and memory (not Ctrl+K inside the
  terminal: shells use it); desktop notifications when something waits (needs a Tauri plugin, a new dependency);
  a code editor over the same save. The explorer that replaces the "Archivos" tab, and the Monaco editor, are
  planned in `file-explorer-plan.md`.

## Open questions

- Maximum live sessions per widget (suggested: start low, such as 6).
- Whether a pinned session stays pinned across projects or only in its own.
- What "resting" means for a session whose shell is alive but idle for a while.
- Whether opening a file tab remembers the open tabs per session or per widget.
