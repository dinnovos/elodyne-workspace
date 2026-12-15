import { useEffect, useId, useRef, useCallback, useMemo, useState } from "react";
import { usePanels } from "./usePanels";
import { PanelEdgeHandle } from "./PanelEdgeHandle";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopStore, useDesktopProjectId } from "../../canvas/layout/store";
import { FolderPath } from "../../components/FolderPath";
import { projectFrom, resumeFrom, useTerminal } from "./useTerminal";
import { useProjectFolder } from "./useProjectFolder";
import { SelectionToolbar } from "./SelectionToolbar";
import { DragGhost } from "./DragGhost";
import { EntityDragGhost } from "./EntityDragGhost";
import { useEntityDrag } from "./useEntityDrag";
import { mentionPrompt, readPrompt, retakePrompt, type Retake } from "./retake";
import { MemoryPicker } from "./MemoryPicker";
import { ConversationPanel, panelTabs, type Tab } from "./ConversationPanel";
import { PanelRail } from "./PanelRail";
import { FileTabs } from "./FileTabs";
import { FileViewer } from "./FileViewer";
import { closeFile, fileKey, MAX_OPEN_FILES, openFile, TERMINAL_TAB, type FileRef } from "./openFiles";
import { useConversationItems } from "./useConversationItems";
import { registerCloseGuard } from "./closeGuards";
import { SessionsRail } from "./SessionsRail";
import { type SessionReport } from "./SessionRow";
import { useConversations } from "./useConversations";
import { addSession, readSessions, removeSession, renameSession, selectSession, setSessionExpanded, MAX_LIVE_SESSIONS } from "./sessionModel";
import { closingNoteOfSessions } from "./sessionsClosing";
import { endTerminalSession } from "./sessions";
import { useSessionStatus } from "./useSessionStatus";
import { savedNotice, summarize } from "./savedSummary";
import { useNewSaved } from "./useNewSaved";
import { useTerminalConversation } from "./useTerminalConversation";
import { useAttachments } from "./useAttachments";
import { registerTerminalTyper } from "./terminalTypers";
import { TERMINAL_KEY_ATTRIBUTE } from "./dropTarget";
import "./TerminalWidget.css";

const STATUS_LABEL: Record<string, string> = {
  connecting: "Conectando…",
  connected:  "Conectado",
  exited:     "Finalizado",
  error:      "Error de conexión",
};

// Half the default note width so the note appears centered on the drop point
const NOTE_HALF_W = 140;
const NOTE_W      = 280;
const NOTE_H      = 200;

interface TerminalWidgetProps extends WidgetProps {
  /**
   * Only the shell: no conversation panel, no memory search, no notices about what was saved and
   * nothing asked on close. The "Terminal" widget; the "Agente" widget leaves it off.
   */
  plain?: boolean;
}

export function TerminalWidget({ id, config, plain = false }: TerminalWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const bodyRef      = useRef<HTMLDivElement>(null);
  const addWidget    = useDesktopStore(s => s.addWidget);
  const updateConfig = useDesktopStore(s => s.updateConfig);
  // On a project desktop the shell opens in the project's folder; a terminal opened from the
  // "Proyectos" widget carries its own project, whatever desktop it sits on.
  const desktopProjectId = useDesktopProjectId();
  const projectId    = projectFrom(config) ?? desktopProjectId;

  const onDrop = useCallback(
    (text: string, x: number, y: number) => {
      addWidget("note", [x - NOTE_HALF_W, y + 20], [NOTE_W, NOTE_H], { content: text });
    },
    [addWidget],
  );

  // An Agente widget holds several shells, one on screen at a time; each lives on the server under
  // its own key. The plain Terminal has the one under the widget's id.
  const view = useMemo(() => readSessions(id, config), [id, config]);
  const configRef = useRef(config);
  configRef.current = config;
  const activeSession = view.sessions.find(s => s.key === view.active) ?? view.sessions[0];
  const sessionKey = plain ? id : activeSession.key;
  // A widget opened to continue a conversation keeps it in the config's top-level keys, for its first shell.
  const resume = plain || sessionKey === id ? (activeSession.resume ?? resumeFrom(config)) : (activeSession.resume ?? null);

  const { status, title, selectedText, selectionAnchor, dragState, clearSelection, reconnect, typeText } =
    useTerminal(containerRef, onDrop, sessionKey, projectId, resume);
  // A saved item dragged from the side panel onto the terminal, or typed there by a button.
  const entityDrag = useEntityDrag(containerRef);
  const retake = useMemo<Retake>(
    () => ({
      send: entity => typeText(retakePrompt(entity)),
      sendDocument: entity => typeText(readPrompt(entity)),
      beginDrag: entityDrag.begin,
    }),
    [typeText, entityDrag.begin],
  );
  // Other widgets (History) can type at this prompt while it is on screen.
  useEffect(() => (plain ? undefined : registerTerminalTyper(id, typeText)), [id, typeText, plain]);
  const projectFolder = useProjectFolder(projectId);
  const attachments = useAttachments(sessionKey, containerRef, typeText, status === "connected");
  const conversation = useTerminalConversation(sessionKey, !plain);
  // Both side panels: the sessions list (Agente only) and the conversation panel (once there is one).
  const panels = usePanels(bodyRef, { left: !plain, right: conversation !== null });
  const panelOpen = conversation !== null && panels.layout.right.open;
  const openPanel = () => { if (panels.right.folded) panels.right.toggle(); };
  const [pickerOpen, setPickerOpen] = useState(false);
  // The rail at the right edge holds the panel's tabs, so the panel can fold and still be reached.
  const railId = useId();
  const [tab, setTab] = useState<Tab>("saved");
  // Files open as tabs over the terminal; the shell keeps running behind its own tab.
  const [openFiles, setOpenFiles] = useState<FileRef[]>([]);
  const [centre, setCentre] = useState<string>(TERMINAL_TAB);
  const shownFile = openFiles.find(f => fileKey(f) === centre) ?? null;
  // What the conversation left is read here, once: the panel shows it, the button counts it, the notice tells
  // what is new while the panel is closed, and closing the terminal says what it leaves open.
  const saved = useConversationItems(conversation?.entity_id ?? null, true);
  const summary = useMemo(() => summarize(saved.items ?? [], e => e.status), [saved.items]);
  const news = useNewSaved(saved.items, conversation?.entity_id ?? null);
  // Read once here: the list shows the earlier conversations and the header the branch of this one.
  const conversations = useConversations(plain ? null : projectId);
  const branch = conversation ? conversations.items.find(c => c.id === conversation.session_id)?.git_branch ?? null : null;
  const keys = useMemo(() => view.sessions.map(s => s.key), [view.sessions]);
  const statuses = useSessionStatus(keys, !plain);
  const [reports, setReports] = useState<Record<string, SessionReport>>({});
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  // Closing the widget ends every shell it holds, so it asks about all of them.
  useEffect(() => {
    if (plain) return undefined;
    return registerCloseGuard(id, () => {
      const running = keys.filter(k => statuses[k]?.alive || (k === sessionKey && status === "connected")).length;
      const summaries = keys.flatMap(k => (reports[k] ? [reports[k].summary] : []));
      return closingNoteOfSessions(summaries.length > 0 ? summaries : [summary], running);
    });
  }, [id, plain, keys, statuses, reports, sessionKey, status, summary]);

  // The explorer's unfolded folders belong to the session on screen, and the tree starts again from them.
  const explorerMemory = useMemo(
    () => (plain ? undefined : {
      scope: sessionKey,
      expanded: activeSession.expanded,
      onExpandedChange: (ids: string[]) => {
        const patch = setSessionExpanded(id, configRef.current, sessionKey, ids);
        if (patch) updateConfig(id, patch);
      },
    }),
    [plain, activeSession.expanded, id, sessionKey, updateConfig],
  );
  const railTabs = useMemo(() => (conversation ? panelTabs(projectId, true) : []), [conversation, projectId]);
  // Only the Agente has the rail; the plain Terminal is just the shell.
  const showRail = !plain && (railTabs.length > 0 || Boolean(projectId) || attachments.canPick);
  // A click on a tab opens the panel on it, switches to it, or folds the panel when it was the open one.
  const selectTab = (next: Tab) => {
    if (panelOpen && tab === next) {
      panels.right.toggle();
      return;
    }
    setTab(next);
    openPanel();
  };
  const change = useCallback((patch: Record<string, unknown>) => { setSessionNotice(null); updateConfig(id, patch); }, [id, updateConfig]);
  const openSession = useCallback((resumeWith?: { id: string; fork: boolean }) => {
    const added = addSession(id, config, resumeWith ? { resume: resumeWith } : {});
    if (added.ok) change(added.patch);
    else setSessionNotice(`Máximo ${MAX_LIVE_SESSIONS} sesiones en un widget: cierra una para abrir otra.`);
  }, [id, config, change]);
  const showFile = useCallback((file: FileRef) => {
    const opened = openFile(openFiles, file);
    if (!opened.ok) { setSessionNotice(`Máximo ${MAX_OPEN_FILES} archivos abiertos: cierra uno para abrir otro.`); return; }
    setSessionNotice(null);
    setOpenFiles(opened.open);
    setCentre(fileKey(file));
  }, [openFiles]);
  const closeFileTab = useCallback((key: string) => {
    const closed = closeFile(openFiles, key, centre);
    setOpenFiles(closed.open);
    setCentre(closed.active);
  }, [openFiles, centre]);
  const closeSession = useCallback((key: string) => {
    const removed = removeSession(id, config, key);
    if (!removed.ok) return;
    change(removed.patch);
    endTerminalSession(key);
  }, [id, config, change]);

  return (
    <div className="tw-root" ref={attachments.rootRef} {...{ [TERMINAL_KEY_ATTRIBUTE]: sessionKey }}>
      {/* The plain Terminal keeps its own header; the Agente shows the folder and branch in the status bar. */}
      {plain && (
        <div className="tw-header">
          {projectFolder && <FolderPath path={projectFolder} className="fp--header" />}
          <span className="tw-spacer" />
        </div>
      )}

      {attachments.notice && (
        <div
          className={`tw-notice tw-notice--${attachments.notice.tone}`}
          role={attachments.notice.tone === "error" ? "alert" : "status"}
        >
          <span>{attachments.notice.text}</span>
          <button type="button" aria-label="Cerrar aviso" onClick={attachments.dismissNotice}>×</button>
        </div>
      )}

      {pickerOpen && projectId && (
        <MemoryPicker
          projectId={projectId}
          onPick={entity => typeText(mentionPrompt(entity))}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {!panelOpen && news.fresh.length > 0 && (
        <div className="tw-notice tw-notice--info" role="status">
          <span>{savedNotice(news.fresh)}</span>
          <button type="button" className="tw-notice-open" onClick={() => { openPanel(); news.dismiss(); }}>Ver</button>
          <button type="button" aria-label="Cerrar aviso" onClick={news.dismiss}>×</button>
        </div>
      )}

      {sessionNotice && (
        <div className="tw-notice tw-notice--error" role="alert">
          <span>{sessionNotice}</span>
          <button type="button" aria-label="Cerrar aviso" onClick={() => setSessionNotice(null)}>×</button>
        </div>
      )}

      <div className="tw-main">
      <div className="tw-body" ref={bodyRef}>
        {!plain && (
          <SessionsRail
            sessions={view.sessions}
            active={view.active}
            projectId={projectId}
            conversations={conversations}
            connection={status}
            statuses={statuses}
            onSelect={key => { const patch = selectSession(id, config, key); if (patch) change(patch); }}
            onNew={() => openSession()}
            onResume={(conversationId, fork) => openSession({ id: conversationId, fork })}
            onRename={(key, name) => { const patch = renameSession(id, config, key, name); if (patch) change(patch); }}
            onClose={closeSession}
            onReports={setReports}
            mode={panels.layout.left.mode === "strip" ? "strip" : "open"}
            width={panels.layout.left.width}
            onToggleFold={panels.left.toggle}
          />
        )}
        {!plain && <PanelEdgeHandle edge={panels.left} label="Ancho de la lista de sesiones" />}
        <div className="tw-centre">
          {openFiles.length > 0 && <FileTabs files={openFiles} active={shownFile ? centre : TERMINAL_TAB} onSelect={setCentre} onClose={closeFileTab} />}
          {/* xterm.js mount point: hidden, never unmounted, while a file is on screen */}
          <div
            className={`tw-terminal${shownFile ? " tw-terminal--behind" : ""}${dragState.active ? " tw-terminal--dragging" : ""}${entityDrag.drag ? " tw-terminal--retake" : ""}${entityDrag.drag?.over ? " tw-terminal--retake-over" : ""}`}
            ref={containerRef}
          />
          {shownFile && projectId && <FileViewer projectId={projectId} file={shownFile} />}
        </div>
        {panelOpen && conversation && (
          <>
            <PanelEdgeHandle edge={panels.right} label="Ancho del panel de la conversación" />
            <ConversationPanel conversation={conversation} projectId={projectId} width={panels.layout.right.width} retake={retake} saved={saved} onOpenFile={showFile} activeFile={shownFile} explorerMemory={explorerMemory} tab={tab} onTab={setTab} railId={railId} />
          </>
        )}
      </div>
      {showRail && (
        <PanelRail
          id={railId}
          tabs={railTabs}
          active={tab}
          panelOpen={panelOpen}
          blocked={!panels.right.folded && !panels.layout.right.open}
          counts={{ open: summary.open, doubts: summary.doubts }}
          onTab={selectTab}
          search={projectId && !plain ? { open: pickerOpen, disabled: status !== "connected", onClick: () => setPickerOpen(open => !open) } : undefined}
          attach={attachments.canPick ? { disabled: status !== "connected", onClick: () => void attachments.pickFiles() } : undefined}
        />
      )}
      </div>

      <div className="tw-statusbar">
        <span className={`tw-status-dot tw-status-dot--${status}`} aria-hidden="true" />
        <span className="tw-status-label" role="status">{STATUS_LABEL[status]}</span>
        {title && status === "connected" && <span className="tw-title" title={title}>{title}</span>}
        {!plain && projectFolder && <FolderPath path={projectFolder} className="fp--status" />}
        {!plain && branch && <span className="tw-branch" title="Rama de git de la conversación">{branch}</span>}
        {(status === "exited" || status === "error") && (
          <button className="tw-reconnect-btn" onClick={reconnect}>Reconectar</button>
        )}
      </div>

      {/* Selection toolbar — appears on text selection */}
      {selectedText && selectionAnchor && !dragState.active && (
        <SelectionToolbar
          text={selectedText}
          anchor={selectionAnchor}
          projectId={projectId}
          session={conversation?.session_id ?? null}
          onDismiss={clearSelection}
        />
      )}

      {/* Drag ghost rendered via portal at cursor position */}
      <DragGhost drag={dragState} />
      <EntityDragGhost drag={entityDrag.drag} ghostRef={entityDrag.ghostRef} />
    </div>
  );
}
