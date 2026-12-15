# File explorer and code editor — plan

Replaces the "Archivos" tab of the Agente widget (phase 3 of `agent-widget-plan.md`, done) with a project file
explorer, and opens files in Monaco next to the terminal. Phase 4 of that plan (safe save) is the write side of this one.

## Goal

The right panel's "Archivos" tab shows the project's folders as a tree. A click on a file opens it as a tab beside
"Terminal" (the tabs already exist: `FileTabs`, `openFiles.ts`). Markdown, text, pictures and PDF keep their viewer;
code and text open in Monaco. The person can edit and save a file by hand; nothing else ever writes.

## Decisions already taken (with the owner)

- The "Archivos" tab becomes the explorer; the editor lives in the wide centre tabs, never inside the narrow side panel.
- Monaco (`monaco-editor`) for editing, loaded on demand (`React.lazy`), no TypeScript worker, themed from Elodyne's variables.
- Edit and save by hand (the rule "Elodyne never writes into the repo" already allows it, see `CLAUDE.md` "Folders (roots)").
- The Creado / Editado / Leído marks and the "touched files" list are removed, not kept as badges.
- The tree is built on a tree library, not by hand (option B), once the library passes the checks below.

## What "complete" means (checklist taken from VS Code's explorer and Orca's)

| Behaviour | Where it lands |
| --- | --- |
| Lazy tree: children are read when a folder opens | Step 2 |
| Folders first, then names in natural order (`a2` before `a10`), case-insensitive | Step 1 (server sorts) |
| Compact folders: a chain of single-child folders is one row (`src/Albi.Application/Services`) | Step 3 |
| Hidden: `.git`, `node_modules`, `target`, `dist`, `bin`, `obj` and similar generated folders | Step 1 |
| Full keyboard use and ARIA tree roles; type a name to jump | Step 3 (library) |
| Name filter inside the tree | Step 3 |
| Reveal the open file's place in the tree when its tab is activated | Step 3 |
| Files the viewer cannot show are listed, dimmed (one class, no extra states) | Step 3 |
| Themes dark, light, jarvis; reduced motion | Step 3 |
| Virtualised rows | Later, only if a real folder is slow (the per-folder cap bounds it) |
| Live disk watching | Later: a refresh button now; the per-folder cache already allows re-reading one folder |
| `.gitignore` respected, git status colours | Later |
| Rename, delete, move, new file, drag to move | **Never**: Elodyne does not create, delete or rename project files |

## Library choice

Checked on the npm registry and GitHub on 2026-12-14 (not yet tried in this app):

| | `@headless-tree/core` + `/react` 1.8.1 | `react-arborist` 5.3.0 | `react-complex-tree` 2.6.4 |
| --- | --- | --- | --- |
| Licence | MIT | MIT | MIT |
| Weekly downloads | ~975 k | ~806 k | ~71 k |
| Last release / push | 2026-11-24 | 2026-12-07 / 2026-12-14 | 2026-08-24 |
| Unpacked size | 0.54 MB + 0.04 MB | 0.82 MB, plus `redux`, `react-window`, peer `@dnd-kit/core` | 1.3 MB |
| Rendering | Headless: we draw every row with our own markup and CSS | Draws rows itself, themeable by render props | Draws rows itself |
| Async children | Yes (`async-data-loader`) | Children given up front or by its own API | Yes |
| ARIA | `role="tree"`, `treeitem`, `aria-level`, `aria-setsize`, `aria-posinset`, `aria-expanded` | Own | Own |
| Search, hotkeys, selection | Yes (features) | Search by term | Yes |
| Built for editing the tree | Optional features (drag, rename), off unless asked | Centred on rename, create, delete and drag | Optional |
| Virtualisation | Recipe with a virtualiser; none forced | Built in (`react-window`) | None |

**Pick: `@headless-tree`.** It is headless, so the rows follow Elodyne's themes and a11y rules instead of fighting a
look; it has no dependency of its own to audit and does not drag in a drag-and-drop library; the features we do not
want (rename, drag) stay off. `react-arborist` is built around editing the tree, which this app must not do, and pulls
`redux`, `react-window` and `@dnd-kit` for it.

**Risks to put to the owner before installing:**

- One maintainer (a bus-factor risk shared by `react-complex-tree`). Mitigation: it is MIT, small, and used by many
  projects; we use only the core, async loader, hotkeys and search features, so replacing it means rewriting one
  component.
- Its keyboard and screen-reader behaviour is read from its source and docs, not yet seen working in Tauri's webview
  on Windows. **Step 0 checks this with a throw-away spike before the dependency is committed.**
- The package's "unpacked size" is not what ships; the real cost is measured in step 0 (`vite build`, before and after).

## Server (step 1)

`GET /api/v1/projects/{id}/tree?root=<folder id>&path=<folder inside it, empty for the root>` in
`routes/files.rs`, logic in `project_files.rs`.

- Answers `{ "entries": [{ "name", "kind": "dir" | "file", "size", "viewable" }], "truncated": bool }`: the direct
  children only, sorted. Never an absolute path of the machine.
- Same rules as the read: the request names a folder by id and a path inside it; `clean_relative` and `resolve`
  refuse `..`, absolute, drive, network, device names and NTFS streams before anything is opened; the real folder,
  links followed, must be inside the root.
- An entry that is a link or a Windows junction pointing outside the root is left out. A name that is not valid
  UTF-8 is left out.
- Hidden folders: those whose name starts with a dot, plus one named constant list (`TREE_HIDDEN_DIRS`), at every depth.
- At most `ELODYNE_MAX_TREE_ENTRIES` entries per folder (default 2,000); past it `truncated` is true.
- `viewable` is "the viewer can show it" (`type_of`); `editable` (`.md`, `.markdown`, `.txt` today) is told too, so
  the tab can offer Editar without a second request.
- Read only; no MCP tool or hook reaches it (the test that fixes the tool list stays).
- Errors say what to do and never carry the OS's own text.

## Interface (steps 2 and 3)

- `FilesTab` is rewritten as the explorer: one top-level node per project folder (the primary one and the documents
  folders, labelled), each lazy.
- A small data layer (`useTreeData`) owns the per-folder cache (`folder → entries`), the loading and error state of
  each folder, and discards answers that arrive after the person moved on (a generation counter). It is the only
  place that talks to the endpoint.
- The row component draws icon, name, the dimmed state and the focus ring from theme variables only; no hex values.
- A file opens through the existing `openFile`; one the viewer cannot show says why (`problemOfStatus` wording).
- Compact folders: when a folder holds only one entry and it is a folder, its row joins the chain; the chain is
  followed at most `COMPACT_CHAIN_LIMIT` levels so a deep path cannot fire unbounded requests.
- Reveal: activating a file's tab opens the folders on its path, loading each, then scrolls its row into view.
- Name search: a box above the tree searches the disk, not only the folders already read: `GET …/tree/search?root=&q=`
  walks one project folder breadth first with the tree's own rules (nothing hidden, no link out of the folder) and answers
  with at most 100 files and folders whose name contains the text, names that start with it first (budgets: 5,000
  folders, 100,000 entries, 16 levels, 3 s; `truncated` when cut). The hits replace the tree; a file opens, a folder is
  shown in the tree.
- Remembered per session: the unfolded folders live in the session's config (`expanded`), are read parents first when
  the tab opens, and a folder the server says is gone is dropped (a failure that may pass drops nothing).
- Add folder and drop: a button adds a documents folder (the system's picker in the desktop app, a typed path in a
  browser) and a file dropped on a documents folder's row is copied in as a source of kind `document`; the code folder
  refuses drops because Elodyne does not write there.
- The panel's tabs live in a rail at the widget's right edge (`PanelRail`), together with the memory search and the
  paperclip, so the panel can fold and stay reachable.

### Empty, loading and failure states (each with words, one action and an accessible name)

| Where | State | What the person sees |
| --- | --- | --- |
| Tab | Project without folders | "Este proyecto no tiene carpetas" |
| Folder | Reading | A placeholder row, then the entries |
| Folder | Failed | "No pude leer esta carpeta" and "Reintentar" on that row only |
| Folder | Empty | "Carpeta vacía" |
| Folder | Over the cap | "Hay más de N elementos: se muestran los primeros N" |
| Folder | Gone since it was listed | "La carpeta ya no está"; the refresh button re-reads |
| Search | No match | "No hay archivos ni carpetas con ese nombre." (the box has its own clear button) |

## Removal of the touched-files feature (done with step 2)

Server: `GET …/conversations/{session}/touched-files` and its route, `touched`, `change_of`, `locate`,
`is_absolute_text` and their tests in `project_files.rs`. Interface: `useTouchedFiles.ts`, `fetchTouchedFiles`,
`TouchedFile` and `FileChange` in `filesApi.ts`, `FilesTab`'s old body and test, and the wiring in
`ConversationPanel.tsx` and `TerminalWidget.tsx`. Docs: the lines of `CLAUDE.md` and `agent-widget-plan.md` that
describe the tab as "what the conversation touched". A test fails if the endpoint comes back.

## Monaco (step 5)

- `monaco-editor`, loaded by `React.lazy` the first time a code file opens; Markdown, text, pictures and PDF never load it.
- Vite worker setup written explicitly; only the editor worker and the languages Elodyne offers; no TypeScript or
  JSON language workers (their cost is large and they add nothing for reading).
- Checked in a **release build** (Tauri's CSP and the custom protocol), not only in `vite dev`.
- Read only first: language by extension, line numbers, search, folding, theme from the app's variables (dark, light,
  jarvis), switching theme repaints without reload.
- Files the server cannot read as text (not UTF-8, over the cap) show the existing reason instead of Monaco.
- The bundle cost is measured (`vite build` before and after) and written down here.

## Safe save and edit (step 6)

Phase 4 of `agent-widget-plan.md`, on top of the `PUT` already in `routes/files.rs`: Ver / Editar, Ctrl+S, the `base`
hash, the amber banner "Claude cambió este archivo", the dirty dot, closing a dirty tab asks first. Extending
the editable types past `.md`, `.markdown` and `.txt` (to `.cs`, `.rs`, `.tsx`…) is a separate decision of the owner:
it widens what the app may write, so `CLAUDE.md`'s list and the server's `NotEditable` rule change in the same commit.

## Steps (each its own commit; every one leaves the app working and its tests passing)

0. **Spike and dependency gate.** A throw-away page with `@headless-tree` in the real Tauri webview on Windows:
   keyboard, screen-reader roles, an async folder, focus and the three themes. Measure the bundle. The owner
   approves or rejects the dependency with the numbers. Nothing is committed if rejected (fall back to option A).
1. **Server: the tree endpoint**, with its tests.
2. **Interface: the data layer and a plain tree** that opens files (behind the same tab; the old list is still there
   until step 4).
3. **Interface: the complete explorer**: compact folders, filter, reveal, dimmed types, keyboard, states, themes.
4. **Removal** of the touched-files feature (server, interface, docs). The tab is the explorer only.
5. **Monaco, read only.**
6. **Safe save and edit** (phase 4 of the agent plan).
7. Later, each its own decision: live watching, `.gitignore`, git decorations, virtualised rows, more editable types.

## Tests

- **Server (security first):** the tree refuses `..`, absolute, drive, network, device and stream paths (400); an
  unknown folder id is 404; a path that is a file is refused; a link or junction leaving the root is not listed and
  one staying inside is; hidden folders are absent at any depth; the cap sets `truncated`; the order is folders first
  and natural; an unreadable folder answers an error without the OS's text; no entry carries an absolute path.
- **Interface:** every state of the table above renders its text and action; keyboard (arrows, Left and Right,
  Home, End, Enter, type-ahead); a late answer for another folder is ignored; compact chains stop at the limit;
  reveal opens the path; the filter finds and clears; a file opens as a tab and a dimmed one explains itself;
  switching theme repaints; the touched-files feature is gone. A test is kept only if it fails when its bug is put back.
- **By hand, in the desktop app (the owner):** a big real project (albi), the three themes, a screen reader pass on
  the tree, close with Salir and reopen.

## Acceptance

As in `agent-widget-plan.md`: tests pass and are worth keeping; it matches the sketch in every theme and every
empty state; the owner has seen it run in the desktop app. No browser is installed here, so the visual check is the owner's.

## Decisions of 2026-12-14 (owner)

- Step 0, the spike of `@headless-tree`, is approved. The dependency itself is approved only after its numbers are seen.
- Every folder whose name starts with a dot (`.vscode`, `.claude`, `.github`…) is hidden, besides the named list
  (`TREE_HIDDEN_DIRS`). Files that start with a dot are still listed.
- No effort on files the viewer cannot open: they are listed like any other and get one dimming class, nothing more
  (no explanation text, no special state). Monaco opens them in step 5.
- The tree remembers what is unfolded per session (the Agente widget's session, `config.sessions`), kept with the
  widget's layout like the open file tabs would be; a folder that is gone is dropped silently when read.

## Spike result (step 0, 2026-12-14)

Done in a throw-away project outside the repo (Vite 5, React 18); the repo's `package.json` is untouched.

- **Weight:** the same page with and without a tree (`useTree` with the async loader, selection, hotkeys and search
  features) builds to 142.42 kB → 165.16 kB, so **+22.7 kB raw, +6.7 kB gzip**. It has no runtime dependency of its own.
- **Behaviour (jsdom, 1 test):** `role="tree"` with its label, `treeitem` with `aria-level` and `aria-expanded`; Right
  opens a folder whose children load asynchronously; Down, Left (to the parent, then fold) and End move the focus
  as expected.
- **Catch found:** while a folder's item data loads, `getItemData()` is `null`; the config needs
  `createLoadingItemData` (a placeholder) or `getItemName` throws. Our data layer must always provide it.
- **Not checked:** the real Tauri webview on Windows, screen readers, and the three themes. That pass is the
  owner's, on the first interface commit (step 2).

## Monaco result (step 5, 2026-12-14)

- **Version:** `monaco-editor` 0.58, whose layout differs from older guides: no `editor.all` and no `basic-languages/<id>/`
  folders; languages are `languages/definitions/<id>/register.js` (a registration with a lazy tokenizer chunk) and the
  package map only exposes `.js` files (its icon-font CSS is imported by path).
- **Weight (`vite build`, measured):** the editor is one lazy chunk, `CodeViewer`: 3,158 kB (818 kB gzip) of JavaScript,
  131 kB of CSS and a 316 kB editor worker, about 3.6 MB raw and 1 MB compressed, read only the first time a source file
  opens. Each language is a further 2–10 kB chunk read when a file of it opens. The app's main chunk holds no Monaco.
- **Server:** it now serves source files from a fixed list (`CODE_EXTENSIONS`, `CODE_NAMES`), never what could hold a
  secret; they are shown only: the save still takes `.md`, `.markdown` and `.txt`.
- **Not checked here:** the editor in the real webview (the owner's pass), the **release build** under Tauri (the worker
  is loaded as a separate file; `csp` is `null` today, so nothing blocks it), and a very large file's behaviour.

## Open questions

- Is `@headless-tree` approved given the numbers above? (If yes, step 1 starts and the dependency is added with step 2.)
