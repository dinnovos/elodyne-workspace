// "Archivos": the project's folders as a tree, read one folder at a time. A file opens as a tab over the terminal.
// Nothing here edits a file: the only writes are a file dropped on a documents folder (copied in as a source) and a
// documents folder added to the project, both through the same rules as the Sources widget.

import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { asyncDataLoaderFeature, hotkeysCoreFeature, type ItemInstance } from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import { ChevronRight, File, FileText, Folder, FolderOpen, RefreshCw, Search, X } from "lucide-react";
import { AddFolder } from "./AddFolder";
import { fetchTree } from "./filesApi";
import { RootDrop } from "./RootDrop";
import type { FileRef } from "./openFiles";
import { idDepth, LOADING_NODE, nodeId, ROOT_ID, TreeSource, type FolderInfo, type TreeNode } from "./treeSource";
import { SEARCH_MAX_CHARS, useNameSearch, type NameSearch, type RootHit } from "./useNameSearch";
import { useProjectRoots } from "./useProjectRoots";
import type { ProjectRoot } from "../../lib/types/project";

/** Pixels each level of the tree moves a row to the right. */
const INDENT_PX = 14;
/** Pixels before the first level, for the chevron's column. */
const BASE_PADDING_PX = 6;
/** Folders walked down at most when looking for a file's row. */
const MAX_REVEAL_DEPTH = 64;

/** What the explorer remembers about its session, and the file on screen to reveal. */
export interface ExplorerMemory {
  /** What the memory belongs to (the session): another one starts the tree again. */
  scope: string;
  /** Unfolded folders as the person left them; `undefined` the first time (the primary folder opens). */
  expanded?: readonly string[];
  onExpandedChange: (ids: string[]) => void;
}

interface ExplorerProps {
  projectId: string;
  onOpen: (file: FileRef) => void;
  memory?: ExplorerMemory;
  /** The file shown over the terminal, revealed in the tree. */
  active?: FileRef | null;
}

export function ExplorerTab({ projectId, onOpen, memory, active }: ExplorerProps) {
  const folders = useProjectRoots(projectId);
  return (
    <div className="ft-root">
      {folders.error && (
        <p className="cv-error" role="alert">
          No pude leer las carpetas del proyecto: {folders.error}{" "}
          <button type="button" className="ft-retry" onClick={folders.reload}>Reintentar</button>
        </p>
      )}
      {!folders.error && folders.roots === null && <p className="ft-empty" role="status">Leyendo las carpetas…</p>}
      {folders.roots !== null && folders.roots.length === 0 && <p className="ft-empty">Este proyecto no tiene carpetas.</p>}
      {folders.roots !== null && folders.roots.length > 0 && <Tree key={`${projectId}|${memory?.scope ?? ""}`} projectId={projectId} roots={folders.roots} onFoldersChanged={folders.reload} onOpen={onOpen} memory={memory} active={active ?? null} />}
    </div>
  );
}

function Tree({ projectId, roots, onFoldersChanged, onOpen, memory, active }: { projectId: string; roots: ProjectRoot[]; onFoldersChanged: () => void; onOpen: (file: FileRef) => void; memory?: ExplorerMemory; active: FileRef | null }) {
  const [info, setInfo] = useState<Record<string, FolderInfo>>({});
  const source = useMemo(
    () => new TreeSource(roots, (root, path) => fetchTree(projectId, root, path), (id, next) => setInfo(prev => ({ ...prev, [id]: next }))),
    [projectId, roots],
  );
  const first = roots.find(r => r.role === "primary") ?? roots[0];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onChange = useRef(memory?.onExpandedChange);
  onChange.current = memory?.onExpandedChange;
  const [revealed, setRevealed] = useState(0);

  const tree = useTree<TreeNode>({
    rootItemId: ROOT_ID,
    getItemName: item => item.getItemData().name,
    isItemFolder: item => item.getItemData().dir,
    createLoadingItemData: () => LOADING_NODE,
    dataLoader: { getItem: id => source.item(id), getChildren: id => source.children(id) },
    initialState: { expandedItems: memory?.expanded ? [...memory.expanded] : [nodeId(first.id, "")] },
    setExpandedItems: updater => {
      const next = typeof updater === "function" ? updater(tree.getState().expandedItems) : updater;
      onChange.current?.(next);
    },
    indent: INDENT_PX,
    onPrimaryAction: item => {
      const node = item.getItemData();
      if (!node.dir) onOpen({ root: node.root, path: node.path });
    },
    features: [asyncDataLoaderFeature, hotkeysCoreFeature],
  });

  // Folders that start open are not read by the tree on its own. They are read parents first, and one that no
  // longer exists (or whose parent is gone) is dropped from the list instead of staying as an error row. When a read
  // failed for another reason (the server is restarting) nothing is dropped: the list is the person's, not the failure's.
  const ready = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let alive = true;
    ready.current = (async () => {
      try {
        const ids = [...tree.getState().expandedItems].sort((a, b) => idDepth(a) - idDepth(b));
        const gone: string[] = [];
        let unsure = false;
        for (const id of ids) {
          if (!alive) return;
          if (!source.knows(id)) { gone.push(id); continue; }
          await tree.loadChildrenIds(id);
          if (source.isGone(id)) gone.push(id);
          else if (source.failedToRead(id)) unsure = true;
        }
        if (alive && gone.length > 0 && !unsure) {
          setInfo(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !gone.includes(id))));
          tree.applySubStateUpdate("expandedItems", open => open.filter(id => !gone.includes(id)));
        }
      } catch (e) {
        console.warn("could not restore the unfolded folders", e);
      }
    })();
    return () => { alive = false; };
  }, [tree, source]);

  // Unfolds the folders above a path so its row exists; the id of the row, or null when it is not in the tree.
  const revealPath = async (rootId: string, path: string, isAlive: () => boolean): Promise<string | null> => {
    let current = nodeId(rootId, "");
    if (path === "") return source.knows(current) ? current : null;
    for (let guard = 0; isAlive() && source.knows(current) && guard <= MAX_REVEAL_DEPTH; guard++) {
      // The tree only knows an item is a folder once its data is in.
      await tree.loadItemData(current);
      const folder = tree.getItemInstance(current);
      if (!folder.isExpanded()) folder.expand();
      const ids = await tree.loadChildrenIds(current);
      // A folder merged with the ones inside it ("a/b") is the path itself once read.
      if (source.item(current).path === path) return current;
      const next = ids.find(id => {
        const node = source.item(id);
        return node.root === rootId && (node.path === path || (node.dir && path.startsWith(`${node.path}/`)));
      });
      if (!next) return null;
      if (source.item(next).path === path) return next;
      current = next;
    }
    return null;
  };

  // Show where the file on screen is: unfold the folders above it, then bring its row into view.
  const activeKey = active ? nodeId(active.root, active.path) : null;
  const [pointed, setPointed] = useState<string | null>(null);
  useEffect(() => {
    setPointed(null);
    if (!active) return undefined;
    let alive = true;
    void (async () => {
      await ready.current;
      if (await revealPath(active.root, active.path, () => alive) && alive) setRevealed(n => n + 1);
    })();
    return () => { alive = false; };
  }, [activeKey, tree, source]); // eslint-disable-line react-hooks/exhaustive-deps

  // A hit of the name search: a file opens, a folder is shown in the tree.
  const [text, setText] = useState("");
  const search = useNameSearch(projectId, roots, text);
  const pick = (hit: RootHit) => {
    if (hit.kind === "file") {
      onOpen({ root: hit.root, path: hit.path });
      return;
    }
    setText("");
    void (async () => {
      const id = await revealPath(hit.root, hit.path, () => true);
      if (id) { setPointed(id); setRevealed(n => n + 1); }
    })();
  };

  useEffect(() => {
    if (revealed > 0) containerRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [revealed]);

  // The library moves and opens with the arrows but gives Enter no job: a file opens and a folder opens or closes.
  const onEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter on a button inside the tree (Reintentar, Cerrar) is that button's, not the tree's.
    if (e.key !== "Enter" || (e.target as HTMLElement).closest("button, input") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const item = tree.getFocusedItem();
    if (!item.isFolder()) item.primaryAction();
    else if (item.isExpanded()) item.collapse();
    else item.expand();
  };

  const reread = (id: string) => { void tree.getItemInstance(id).invalidateChildrenIds(); };
  const refresh = () => {
    setInfo({});
    for (const id of tree.getState().expandedItems) reread(id);
  };

  const rootOf = useMemo(() => new Map(roots.map(r => [nodeId(r.id, ""), r])), [roots]);
  const containerProps = tree.getContainerProps("Archivos del proyecto");

  return (
    <>
      <div className="ft-search">
        <Search size={13} className="ft-search-icon" aria-hidden="true" />
        <input
          type="text"
          className="ft-search-input"
          value={text}
          placeholder="Buscar por nombre…"
          aria-label="Buscar archivos por nombre"
          autoComplete="off"
          spellCheck={false}
          maxLength={SEARCH_MAX_CHARS}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Escape" && text !== "") { e.stopPropagation(); setText(""); } }}
        />
        {text !== "" && (
          <button type="button" className="ft-refresh" aria-label="Borrar la búsqueda" title="Borrar la búsqueda" onClick={() => setText("")}>
            <X size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      {!search.idle && <SearchList search={search} onPick={pick} />}
      <div className="ft-bar" hidden={!search.idle}>
        <p className="ft-hint">Archivos del proyecto</p>
        <AddFolder projectId={projectId} onAdded={onFoldersChanged} />
        <button type="button" className="ft-refresh" aria-label="Actualizar el árbol de archivos" title="Actualizar" onClick={refresh}>
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>
      <div {...containerProps} ref={(el: HTMLDivElement | null) => { containerProps.ref?.(el); containerRef.current = el; }} className="ex-tree" onKeyDown={onEnter} hidden={!search.idle}>
        {tree.getItems().map(item => {
          const folder = info[item.getId()];
          const open = item.isFolder() && item.isExpanded();
          return (
            <Fragment key={item.getId()}>
              {rootOf.get(item.getId()) ? (
                <RootDrop projectId={projectId} root={rootOf.get(item.getId()) as ProjectRoot} onSaved={() => reread(item.getId())}>
                  <TreeRow item={item} active={item.getId() === (pointed ?? activeKey)} />
                </RootDrop>
              ) : (
                <TreeRow item={item} active={item.getId() === (pointed ?? activeKey)} />
              )}
              {open && item.isLoading() && !folder && <Note depth={item.getItemMeta().level + 1}>Leyendo…</Note>}
              {open && folder?.error && (
                <Note depth={item.getItemMeta().level + 1} problem>
                  No pude leer esta carpeta.{" "}
                  <button type="button" className="ft-retry" onClick={() => reread(item.getId())}>Reintentar</button>
                </Note>
              )}
              {open && folder?.empty && !folder.error && <Note depth={item.getItemMeta().level + 1}>Carpeta vacía</Note>}
              {open && folder?.truncated && <Note depth={item.getItemMeta().level + 1}>Hay más elementos de los que se muestran.</Note>}
            </Fragment>
          );
        })}
      </div>
    </>
  );
}

function TreeRow({ item, active }: { item: ItemInstance<TreeNode>; active: boolean }) {
  const node = item.getItemData();
  const dim = !node.dir && !node.viewable;
  const depth = item.getItemMeta().level;
  const Icon = node.dir ? (item.isExpanded() ? FolderOpen : Folder) : node.viewable ? FileText : File;
  return (
    <div {...item.getProps()} className={`ex-row${item.isFocused() ? " ex-row--focus" : ""}${dim ? " ex-row--dim" : ""}${active ? " ex-row--active" : ""}`} data-active={active ? "true" : undefined}
      style={{ paddingLeft: BASE_PADDING_PX + depth * INDENT_PX }} title={node.path || node.name}>
      <span className={`ex-chevron${node.dir ? "" : " ex-chevron--none"}${item.isExpanded() ? " ex-chevron--open" : ""}`} aria-hidden="true">
        {node.dir && <ChevronRight size={12} />}
      </span>
      <Icon size={14} className="ex-icon" aria-hidden="true" />
      <span className="ex-name">{node.name}</span>
    </div>
  );
}

function Note({ depth, problem, children }: { depth: number; problem?: boolean; children: React.ReactNode }) {
  return (
    <p role="none" className={`ex-note${problem ? " ex-note--problem" : ""}`} style={{ paddingLeft: BASE_PADDING_PX + depth * INDENT_PX + 14 }}>
      {children}
    </p>
  );
}

function SearchList({ search, onPick }: { search: NameSearch; onPick: (hit: RootHit) => void }) {
  if (search.error) return <p className="cv-error" role="alert">No pude buscar: {search.error}</p>;
  if (search.loading && search.hits.length === 0) return <p className="ft-empty" role="status">Buscando…</p>;
  if (search.hits.length === 0) return <p className="ft-empty" role="status">No hay archivos ni carpetas con ese nombre.</p>;
  return (
    <>
      <ul className="ex-hits" aria-label="Resultados de la búsqueda">
        {search.hits.map(hit => {
          const Icon = hit.kind === "dir" ? Folder : hit.viewable ? FileText : File;
          return (
            <li key={`${hit.root}|${hit.path}`}>
              <button type="button" className={`ex-hit${hit.kind === "file" && !hit.viewable ? " ex-row--dim" : ""}`} onClick={() => onPick(hit)} title={hit.path}>
                <Icon size={14} className="ex-icon" aria-hidden="true" />
                <span className="ex-name">{hit.name}</span>
                <span className="ex-hit-path">{hit.rootLabel}/{hit.path}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {search.truncated && <p className="ft-empty" role="status">Hay más resultados de los que se muestran: escribe más del nombre.</p>}
    </>
  );
}
