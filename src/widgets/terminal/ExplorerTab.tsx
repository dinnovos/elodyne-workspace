// "Archivos": the project's folders as a tree, read one folder at a time. A file opens as a tab over the terminal.
// Read only: nothing here changes a file.

import { Fragment, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { asyncDataLoaderFeature, hotkeysCoreFeature, type ItemInstance } from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import { ChevronRight, File, FileText, Folder, FolderOpen, RefreshCw } from "lucide-react";
import { fetchTree } from "./filesApi";
import type { FileRef } from "./openFiles";
import { LOADING_NODE, nodeId, ROOT_ID, TreeSource, type FolderInfo, type TreeNode } from "./treeSource";
import { useProjectRoots } from "./useProjectRoots";
import type { ProjectRoot } from "../../lib/types/project";

/** Pixels each level of the tree moves a row to the right. */
const INDENT_PX = 14;
/** Pixels before the first level, for the chevron's column. */
const BASE_PADDING_PX = 6;

export function ExplorerTab({ projectId, onOpen }: { projectId: string; onOpen: (file: FileRef) => void }) {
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
      {folders.roots !== null && folders.roots.length > 0 && <Tree key={projectId} projectId={projectId} roots={folders.roots} onOpen={onOpen} />}
    </div>
  );
}

function Tree({ projectId, roots, onOpen }: { projectId: string; roots: ProjectRoot[]; onOpen: (file: FileRef) => void }) {
  const [info, setInfo] = useState<Record<string, FolderInfo>>({});
  const source = useMemo(
    () => new TreeSource(roots, (root, path) => fetchTree(projectId, root, path), (id, next) => setInfo(prev => ({ ...prev, [id]: next }))),
    [projectId, roots],
  );
  const first = roots.find(r => r.role === "primary") ?? roots[0];

  const tree = useTree<TreeNode>({
    rootItemId: ROOT_ID,
    getItemName: item => item.getItemData().name,
    isItemFolder: item => item.getItemData().dir,
    createLoadingItemData: () => LOADING_NODE,
    dataLoader: { getItem: id => source.item(id), getChildren: id => source.children(id) },
    initialState: { expandedItems: [nodeId(first.id, "")] },
    indent: INDENT_PX,
    onPrimaryAction: item => {
      const node = item.getItemData();
      if (!node.dir) onOpen({ root: node.root, path: node.path });
    },
    features: [asyncDataLoaderFeature, hotkeysCoreFeature],
  });

  // A folder that starts open is not read by the tree on its own: only opening one by hand does that.
  useEffect(() => {
    for (const id of tree.getState().expandedItems) void tree.loadChildrenIds(id);
  }, [tree]);

  // The library moves and opens with the arrows but gives Enter no job: a file opens and a folder opens or closes.
  const onEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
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

  return (
    <>
      <div className="ft-bar">
        <p className="ft-hint">Archivos del proyecto</p>
        <button type="button" className="ft-refresh" aria-label="Actualizar el árbol de archivos" title="Actualizar" onClick={refresh}>
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>
      <div {...tree.getContainerProps("Archivos del proyecto")} className="ex-tree" onKeyDown={onEnter}>
        {tree.getItems().map(item => {
          const folder = info[item.getId()];
          const open = item.isFolder() && item.isExpanded();
          return (
            <Fragment key={item.getId()}>
              <TreeRow item={item} />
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

function TreeRow({ item }: { item: ItemInstance<TreeNode> }) {
  const node = item.getItemData();
  const dim = !node.dir && !node.viewable;
  const depth = item.getItemMeta().level;
  const Icon = node.dir ? (item.isExpanded() ? FolderOpen : Folder) : node.viewable ? FileText : File;
  return (
    <div {...item.getProps()} className={`ex-row${item.isFocused() ? " ex-row--focus" : ""}${dim ? " ex-row--dim" : ""}`}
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
