// The side panel of a terminal: what has come out of the conversation running in it (a tree that
// stays current while Claude saves), the graph of it, the conversation itself, to read, search and
// save its blocks, and the documents used in it. The strip of tabs runs across the panel and what the
// open tab holds sits under it. The panel owns what the tabs share: the saved items (read once), the
// actions on them, their modal and the way to take one up in the terminal. All text.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Network } from "lucide-react";
import type { Entity } from "../history/api";
import { useConversationItems } from "../conversations/useConversationItems";
import { summarize } from "./savedSummary";
import { SavedCards } from "./SavedCards";
import { ConversationReader } from "./ConversationReader";
import { DocumentsTab } from "./DocumentsTab";
import { FilesTab } from "./FilesTab";
import type { TouchedFile } from "./filesApi";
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

type Tab = "saved" | "conversation" | "graph" | "documents" | "files";

const TABS: { id: Tab; label: string; needsProject: boolean }[] = [
  { id: "saved", label: "Lo guardado", needsProject: false },
  { id: "conversation", label: "Conversación", needsProject: true },
  { id: "graph", label: "Relaciones", needsProject: false },
  { id: "documents", label: "Documentos", needsProject: true },
  { id: "files", label: "Archivos", needsProject: true },
];

/** Tabs whose content needs the whole height of the panel instead of a list that scrolls. */
const FILLING_TABS: ReadonlySet<Tab> = new Set(["conversation", "graph"]);

export function ConversationPanel({ conversation, projectId, width, retake, saved: shared, onOpenFile }: {
  conversation: TerminalConversation; projectId: string | null; width: number; retake?: Retake;
  /** Opens a file the conversation touched as a tab over the terminal; without it the files tab is not offered. */
  onOpenFile?: (file: TouchedFile) => void;
  /** The saved items, when the terminal already reads them (it counts them and tells what is new); otherwise read here. */
  saved?: SavedItems;
}) {
  const [tab, setTab] = useState<Tab>("saved");
  /** Goes up each time Ctrl+F asks for the search box of the conversation. */
  const [searchAsked, setSearchAsked] = useState(0);
  /** Where a saved item was said, until the reader takes it. */
  const [jump, setJump] = useState<JumpTarget | null>(null);
  /** The item the graph was asked to show. */
  const [graphFocus, setGraphFocus] = useState<GraphFocus | null>(null);
  const focusNonce = useRef(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const base = useId();
  const strip = useRef<HTMLDivElement>(null);

  const own = useConversationItems(shared ? null : conversation.entity_id, true);
  const saved = shared ?? own;
  const actions = useItemActions(saved.items);
  // The conversation is only read from a project's copy of it, and documents are the project's.
  const tabs = TABS.filter(t => (projectId || !t.needsProject) && (t.id !== "files" || onOpenFile));
  const shown = tabs.some(t => t.id === tab) ? tab : tabs[0].id;
  // A jump the reader never took (it was still loading) must not fire when the tab is opened later.
  useEffect(() => { if (shown !== "conversation") setJump(null); }, [shown]);
  // The strip scrolls when the panel is narrow: the open tab is brought into view and an edge that hides
  // more tabs fades, so nothing looks cut off by accident.
  const [moreRight, setMoreRight] = useState(false);
  const checkOverflow = useCallback(() => {
    const el = strip.current;
    if (el) setMoreRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
  }, []);
  useEffect(() => {
    const el = strip.current;
    el?.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    checkOverflow();
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(checkOverflow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown, width, tabs.length, checkOverflow]);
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

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex(t => t.id === shown);
    const to = e.key === "ArrowRight" ? (at + 1) % tabs.length
      : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    setTab(tabs[to].id);
    strip.current?.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus();
  };

  const summary = useMemo(() => summarize(visible, actions.statusOf), [visible, actions]);
  const originOfOpened = opened && projectId ? jumpTargetOf(opened) : null;

  return (
    <aside className={`cv-root tw-panel${FILLING_TABS.has(shown) ? " tw-panel-wide" : ""}`} style={{ flexBasis: width }} aria-label="Lo que salió de esta conversación" onKeyDown={onPanelKeyDown}>
      <h3 className="tw-panel-title" title={conversation.title}>{conversation.title}</h3>
      <div className={`tb-tabs${moreRight ? " tb-tabs--more" : ""}`} role="tablist" ref={strip} onKeyDown={onKeyDown} onScroll={checkOverflow}>
        {tabs.map(t => (
          <button key={t.id} type="button" role="tab" id={tabId(t.id)} className="tb-tab" aria-selected={shown === t.id}
            aria-controls={paneId} tabIndex={shown === t.id ? 0 : -1} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === "saved" && summary.open > 0 && (
              <span className="tb-count" aria-label={`${summary.open} abiertos`}>{summary.open}</span>
            )}
            {t.id === "saved" && summary.doubts > 0 && (
              <span className="tb-doubt" role="img" aria-label={`${summary.doubts} sin confirmar`} title={`${summary.doubts} sin confirmar`}>?</span>
            )}
          </button>
        ))}
      </div>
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
        {shown === "files" && projectId && onOpenFile && <FilesTab projectId={projectId} session={conversation.session_id} onOpen={onOpenFile} />}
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
