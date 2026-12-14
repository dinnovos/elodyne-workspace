import { useEffect, useRef, useCallback, useMemo, useState } from "react";
import { PANEL_MIN_PX, usePanelWidth } from "./usePanelWidth";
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
import { ConversationPanel } from "./ConversationPanel";
import { useConversationItems } from "../conversations/useConversationItems";
import { registerCloseGuard } from "./closeGuards";
import { SessionsRail } from "./SessionsRail";
import { UNTITLED_SESSION, type SessionReport } from "./SessionRow";
import { useConversations } from "../conversations/useConversations";
import { addSession, readSessions, removeSession, renameSession, selectSession, MAX_LIVE_SESSIONS } from "./sessionModel";
import { closingNoteOfSessions } from "./sessionsClosing";
import { endTerminalSession } from "./sessions";
import { useSessionStatus } from "./useSessionStatus";
import { savedNotice, summarize } from "./savedSummary";
import { useNewSaved } from "./useNewSaved";
import { useTerminalConversation } from "./useTerminalConversation";
import { useAttachments } from "./useAttachments";
import { registerTerminalTyper } from "./terminalTypers";
import { TERMINAL_KEY_ATTRIBUTE } from "./dropTarget";
import { Paperclip, Search } from "lucide-react";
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
  // Open by default once there is a conversation to show; a choice of the person wins afterwards.
  const [panelChoice, setPanelChoice] = useState<boolean | null>(null);
  const panelOpen = conversation !== null && (panelChoice ?? true);
  const resizer = usePanelWidth(bodyRef);
  const [pickerOpen, setPickerOpen] = useState(false);
  // What the conversation left is read here, once: the panel shows it, the button counts it, the notice tells
  // what is new while the panel is closed, and closing the terminal says what it leaves open.
  const saved = useConversationItems(conversation?.entity_id ?? null, true);
  const summary = useMemo(() => summarize(saved.items ?? [], e => e.status), [saved.items]);
  const news = useNewSaved(saved.items, conversation?.entity_id ?? null);
  // Read once here: the list shows the earlier conversations and the header the branch of this one.
  const conversations = useConversations(plain ? null : projectId);
  const branch = conversation ? conversations.items.find(c => c.id === conversation.session_id)?.git_branch ?? null : null;
  const sessionName = activeSession.name ?? conversation?.title ?? UNTITLED_SESSION;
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

  const change = useCallback((patch: Record<string, unknown>) => { setSessionNotice(null); updateConfig(id, patch); }, [id, updateConfig]);
  const openSession = useCallback((resumeWith?: { id: string; fork: boolean }) => {
    const added = addSession(id, config, resumeWith ? { resume: resumeWith } : {});
    if (added.ok) change(added.patch);
    else setSessionNotice(`Máximo ${MAX_LIVE_SESSIONS} sesiones en un widget: cierra una para abrir otra.`);
  }, [id, config, change]);
  const closeSession = useCallback((key: string) => {
    const removed = removeSession(id, config, key);
    if (!removed.ok) return;
    change(removed.patch);
    endTerminalSession(key);
  }, [id, config, change]);

  return (
    <div className="tw-root" ref={attachments.rootRef} {...{ [TERMINAL_KEY_ATTRIBUTE]: sessionKey }}>
      {/* Header bar */}
      <div className="tw-header">
        {!plain && <span className="tw-session-name" title={sessionName}>{sessionName}</span>}
        {projectFolder && <FolderPath path={projectFolder} className="fp--header" />}
        {branch && <span className="tw-branch" title="Rama de git de la conversación">{branch}</span>}
        <span className="tw-spacer" />
        {conversation && (
          <button
            type="button"
            className="tw-panel-btn"
            aria-pressed={panelOpen}
            title="Lo que ha salido de esta conversación: decisiones, tareas, dudas…"
            onClick={() => setPanelChoice(!panelOpen)}
          >
            Conversación
            {summary.open > 0 && <span className="tw-panel-count" aria-label={`${summary.open} abiertos`}>{summary.open}</span>}
          </button>
        )}
        {projectId && !plain && (
          <button
            type="button"
            className="tw-clip-btn"
            aria-label="Buscar en la memoria del proyecto"
            aria-expanded={pickerOpen}
            title="Buscar en la memoria y señalárselo a Claude: escribe un puntero en la terminal"
            disabled={status !== "connected"}
            onClick={() => setPickerOpen(open => !open)}
          >
            <Search size={14} aria-hidden="true" />
          </button>
        )}
        {attachments.canPick && (
          <button
            type="button"
            className="tw-clip-btn"
            aria-label="Adjuntar archivos…"
            title="Adjuntar archivos: escribe su ruta en la terminal para que Claude los lea"
            disabled={status !== "connected"}
            onClick={() => void attachments.pickFiles()}
          >
            <Paperclip size={14} aria-hidden="true" />
          </button>
        )}
      </div>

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
          <button type="button" className="tw-notice-open" onClick={() => { setPanelChoice(true); news.dismiss(); }}>Ver</button>
          <button type="button" aria-label="Cerrar aviso" onClick={news.dismiss}>×</button>
        </div>
      )}

      {sessionNotice && (
        <div className="tw-notice tw-notice--error" role="alert">
          <span>{sessionNotice}</span>
          <button type="button" aria-label="Cerrar aviso" onClick={() => setSessionNotice(null)}>×</button>
        </div>
      )}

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
          />
        )}
        {/* xterm.js mount point */}
        <div
          className={`tw-terminal${dragState.active ? " tw-terminal--dragging" : ""}${entityDrag.drag ? " tw-terminal--retake" : ""}${entityDrag.drag?.over ? " tw-terminal--retake-over" : ""}`}
          ref={containerRef}
        />
        {panelOpen && conversation && (
          <>
            <div
              className={`tw-resizer${resizer.dragging ? " tw-resizer--active" : ""}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Ancho del panel de la conversación"
              aria-valuemin={PANEL_MIN_PX}
              aria-valuemax={resizer.max}
              aria-valuenow={resizer.width}
              tabIndex={0}
              {...resizer.separatorProps}
            />
            <ConversationPanel conversation={conversation} projectId={projectId} width={resizer.width} retake={retake} saved={saved} />
          </>
        )}
      </div>

      <div className="tw-statusbar">
        <span className={`tw-status-dot tw-status-dot--${status}`} aria-hidden="true" />
        <span className="tw-status-label" role="status">{STATUS_LABEL[status]}</span>
        {title && status === "connected" && <span className="tw-title" title={title}>{title}</span>}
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
