// The side panel of a terminal: what has come out of the conversation running in it (a tree that
// stays current while Claude saves), the graph of it, the conversation itself, to read, search and
// save its blocks, and the documents used in it. The tabs are the rail's (`PanelRail`, at the widget's edge) and what the
// open tab holds sits under it. The panel owns what the tabs share: the saved items (read once), the
// actions on them, their modal and the way to take one up in the terminal. All text.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bookmark, FileText, FolderTree, MessageSquare, Network, type LucideIcon } from "lucide-react";
import type { Entity } from "../history/api";
import { useConversationItems } from "../conversations/useConversationItems";
import { SavedCards } from "./SavedCards";
import { ConversationReader } from "./ConversationReader";
import { DocumentsTab } from "./DocumentsTab";
import { ExplorerTab, type ExplorerMemory } from "./ExplorerTab";
import type { FileRef } from "./openFiles";
import { EntityModal } from "./EntityModal";
import { ItemToast } from "./ItemToast";
import { RelationsTab, type GraphFocus } from "./RelationsTab";
import { confirmDoubt, DOUBT_NOT_FOUND_NOTE } from "./confirmDoubt";
import { RETAKE_NOT_CONNECTED_NOTE, RETAKE_TYPED_NOTE, type Retake } from "./retake";
import { useItemActions } from "./useItemActions";
import { jumpTargetOf, type JumpTarget } from "./originJump";
import type { TerminalConversation } from "./useTerminalConversation";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";

/** What `useConversationItems` gives. */
export interface SavedItems {
  items: Entity[] | null;
  truncated: boolean;
  error: string | null;
  reload: () => void;
}

export type Tab = "saved" | "conversation" | "graph" | "documents" | "files";

// The rail shows only icons; the label is the tab's accessible name and its tooltip.
export const TABS: { id: Tab; label: string; icon: LucideIcon; needsProject: boolean }[] = [
  { id: "saved", label: "Lo guardado", icon: Bookmark, needsProject: false },
  { id: "conversation", label: "Conversación", icon: MessageSquare, needsProject: true },
  { id: "graph", label: "Relaciones", icon: Network, needsProject: false },
  { id: "documents", label: "Documentos", icon: FileText, needsProject: true },
  { id: "files", label: "Archivos", icon: FolderTree, needsProject: true },
];

/** The tabs a panel offers: the ones that need a project only with one, the files only when a file can be opened. */
export function panelTabs(projectId: string | null, canOpenFiles: boolean): typeof TABS {
  return TABS.filter(t => (projectId || !t.needsProject) && (t.id !== "files" || canOpenFiles));
}

/** Tabs whose content needs the whole height of the panel instead of a list that scrolls. */
const FILLING_TABS: ReadonlySet<Tab> = new Set(["conversation", "graph"]);

export function ConversationPanel({ conversation, projectId, width, retake, saved: shared, onOpenFile, activeFile, explorerMemory, tab, onTab, railId }: {
  conversation: TerminalConversation; projectId: string | null; width: number; retake?: Retake;
  /** Opens a file of the project as a tab over the terminal; without it the files tab is not offered. */
  onOpenFile?: (file: FileRef) => void;
  /** The file on screen over the terminal; the files tab shows where it is. */
  activeFile?: FileRef | null;
  /** What the files tab keeps between visits (the folders left unfolded). */
  explorerMemory?: ExplorerMemory;
  /** The open tab; the rail at the widget's edge holds the tabs, so whoever draws the panel owns this. */
  tab: Tab;
  onTab: (tab: Tab) => void;
  /** The id prefix the rail's tabs use, so the panel is labelled by the open one. */
  railId: string;
  /** The saved items, when the terminal already reads them (it counts them and tells what is new); otherwise read here. */
  saved?: SavedItems;
}) {
  const setTab = onTab;
  /** Goes up each time Ctrl+F asks for the search box of the conversation. */
  const [searchAsked, setSearchAsked] = useState(0);
  /** Where a saved item was said, until the reader takes it. */
  const [jump, setJump] = useState<JumpTarget | null>(null);
  /** The item the graph was asked to show. */
  const [graphFocus, setGraphFocus] = useState<GraphFocus | null>(null);
  const focusNonce = useRef(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const base = railId;

  const own = useConversationItems(shared ? null : conversation.entity_id, true);
  const saved = shared ?? own;
  const actions = useItemActions(saved.items);
  // The conversation is only read from a project's copy of it, and documents are the project's.
  const tabs = panelTabs(projectId, Boolean(onOpenFile));
  const shown = tabs.some(t => t.id === tab) ? tab : tabs[0].id;
  // A jump the reader never took (it was still loading) must not fire when the tab is opened later.
  useEffect(() => { if (shown !== "conversation") setJump(null); }, [shown]);
  const tabId = (id: Tab) => `${base}-tab-${id}`;
  const paneId = `${base}-pane`;

  const visible = useMemo(() => (saved.items ?? []).filter(entity => !actions.isHidden(entity.id)), [saved.items, actions]);
  const opened = visible.find(entity => entity.id === openId) ?? null;

  /** Types the item at the terminal's prompt and says so; true when it got there. */
  const takeUp = useCallback((entity: Entity): boolean => {
    if (!retake) return false;
    const typed = retake.send(entity);
    if (typed) actions.notify(RETAKE_TYPED_NOTE);
    else actions.notify(RETAKE_NOT_CONNECTED_NOTE, true);
    return typed;
  }, [retake, actions]);

  /** Ctrl+F anywhere in the panel searches the conversation, not the page. */
  const onPanelKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!projectId || !(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "f") return;
    e.preventDefault();
    setTab("conversation");
    setSearchAsked(n => n + 1);
  };

  const seeOrigin = (target: JumpTarget) => {
    setJump(target);
    setTab("conversation");
  };
  const seeInGraph = (entity: Entity) => {
    setGraphFocus({ id: entity.id, nonce: ++focusNonce.current });
    setOpenId(null);
    setTab("graph");
  };
  const confirm = (entity: Entity) => {
    if (!projectId) return;
    confirmDoubt(projectId, entity.id).then(
      done => {
        if (done) { actions.notify("Confirmado"); saved.reload(); } else actions.notify(DOUBT_NOT_FOUND_NOTE, true);
      },
      (e: unknown) => actions.notify(e instanceof Error ? e.message : String(e), true),
    );
  };

  const originOfOpened = opened && projectId ? jumpTargetOf(opened) : null;

  return (
    <aside className={`cv-root tw-panel${FILLING_TABS.has(shown) ? " tw-panel-wide" : ""}`} style={{ flexBasis: width }} aria-label="Lo que salió de esta conversación" onKeyDown={onPanelKeyDown}>
      <h3 className="tw-panel-title" title={conversation.title}>{conversation.title}</h3>
      <div className="tb-pane" role="tabpanel" id={paneId} aria-labelledby={tabId(shown)}>
        {shown === "saved" && (
          <SavedCards entityId={conversation.entity_id} saved={saved} actions={actions} retake={retake} takeUp={takeUp}
            onOpen={entity => setOpenId(entity.id)} onSeeGraph={seeInGraph}
            onSeeOrigin={projectId ? seeOrigin : undefined} onConfirm={projectId ? confirm : undefined} />
        )}
        {shown === "conversation" && projectId && (
          <ConversationReader projectId={projectId} conversation={conversation} focusSearch={searchAsked}
            jumpTo={jump} onJumpHandled={() => setJump(null)} saved={visible} onOpenItem={entity => setOpenId(entity.id)} />
        )}
        {shown === "graph" && (
          <RelationsTab conversationId={conversation.entity_id} projectId={projectId} actions={actions} focus={graphFocus} />
        )}
        {shown === "documents" && projectId && <DocumentsTab projectId={projectId} conversationId={conversation.entity_id} retake={retake} />}
        {shown === "files" && projectId && onOpenFile && <ExplorerTab projectId={projectId} onOpen={onOpenFile} active={activeFile} memory={explorerMemory} />}
      </div>
      {actions.toast && <ItemToast toast={actions.toast} dismiss={actions.dismiss} />}
      {opened && (
        <EntityModal
          entity={opened}
          status={actions.statusOf(opened)}
          onStatus={status => {
            actions.setStatus(opened, status);
            if (status !== "active") setOpenId(null);
          }}
          onDelete={() => { actions.remove(opened); setOpenId(null); }}
          onRetake={retake ? () => { takeUp(opened); setOpenId(null); } : undefined}
          onSeeOrigin={originOfOpened ? () => { setOpenId(null); seeOrigin(originOfOpened); } : undefined}
          extraTools={(
            <button type="button" className="em-tool" onClick={() => seeInGraph(opened)} title="Ver en el grafo">
              <Network size={14} aria-hidden="true" /> Grafo
            </button>
          )}
          onClose={() => setOpenId(null)}
        />
      )}
    </aside>
  );
}
