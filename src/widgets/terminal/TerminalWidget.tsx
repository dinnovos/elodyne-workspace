import { useRef, useCallback, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopStore, useDesktopProjectId } from "../../canvas/layout/store";
import { resumeFrom, useTerminal } from "./useTerminal";
import { SelectionToolbar } from "./SelectionToolbar";
import { DragGhost } from "./DragGhost";
import { ConversationPanel } from "./ConversationPanel";
import { useTerminalConversation } from "./useTerminalConversation";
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

export function TerminalWidget({ id, config }: WidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const addWidget    = useDesktopStore(s => s.addWidget);
  // On a project desktop the shell opens in the project's folder.
  const projectId    = useDesktopProjectId();

  const onDrop = useCallback(
    (text: string, x: number, y: number) => {
      addWidget("note", [x - NOTE_HALF_W, y + 20], [NOTE_W, NOTE_H], { content: text });
    },
    [addWidget],
  );

  const { status, title, selectedText, selectionAnchor, dragState, clearSelection, reconnect } =
    useTerminal(containerRef, onDrop, id, projectId, resumeFrom(config));
  const conversation = useTerminalConversation(id);
  // Open by default once there is a conversation to show; a choice of the person wins afterwards.
  const [panelChoice, setPanelChoice] = useState<boolean | null>(null);
  const panelOpen = conversation !== null && (panelChoice ?? true);

  return (
    <div className="tw-root">
      {/* Header bar */}
      <div className="tw-header">
        <span className={`tw-status-dot tw-status-dot--${status}`} />
        <span className="tw-status-label">{STATUS_LABEL[status]}</span>
        {title && status === "connected" && (
          <span className="tw-title" title={title}>{title}</span>
        )}
        {conversation && (
          <button
            type="button"
            className="tw-panel-btn"
            aria-pressed={panelOpen}
            title="Lo que ha salido de esta conversación: decisiones, tareas, dudas…"
            onClick={() => setPanelChoice(!panelOpen)}
          >
            Conversación
          </button>
        )}
        {(status === "exited" || status === "error") && (
          <button className="tw-reconnect-btn" onClick={reconnect}>
            Reconectar
          </button>
        )}
      </div>

      <div className="tw-body">
        {/* xterm.js mount point */}
        <div
          className={`tw-terminal${dragState.active ? " tw-terminal--dragging" : ""}`}
          ref={containerRef}
        />
        {panelOpen && conversation && <ConversationPanel conversation={conversation} projectId={projectId} />}
      </div>

      {/* Selection toolbar — appears on text selection */}
      {selectedText && selectionAnchor && !dragState.active && (
        <SelectionToolbar
          text={selectedText}
          anchor={selectionAnchor}
          onDismiss={clearSelection}
        />
      )}

      {/* Drag ghost rendered via portal at cursor position */}
      <DragGhost drag={dragState} />
    </div>
  );
}
