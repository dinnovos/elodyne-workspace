// "Proyectos": every project and its Claude Code conversations, to run several at once from one
// desktop. Continuing a conversation (or starting a new one) opens an ordinary terminal widget on
// the desktop that is showing, bound to that project; the terminal is independent of the project's
// own desktop. A conversation that already has a terminal is not opened twice: the row says where
// it is and goes there.

import { useMemo, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopStore } from "../../canvas/layout/store";
import { useProjects } from "../../lib/hooks/useProjects";
import type { Project } from "../../lib/types/project";
import { timeAgo } from "../history/format";
import { useConversations } from "../conversations/useConversations";
import { useOpenTerminal } from "../conversations/useResume";
import { sessionsInUse, type SessionInUse } from "./sessionsInUse";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";
import "./ProjectsWidget.css";

interface SessionsProps {
  project: Project;
  inUse: Map<string, SessionInUse>;
  activeCanvasId: string;
  onResume: (sessionId: string, fork: boolean) => void;
  onGoTo: (where: SessionInUse) => void;
}

function ProjectSessions({ project, inUse, activeCanvasId, onResume, onGoTo }: SessionsProps) {
  const { items, loading, error, reload } = useConversations(project.id);
  return (
    <div className="pj-sessions">
      {error && (
        <p className="cv-error cv-banner" role="alert">
          No pude leer las conversaciones: {error}{" "}
          <button type="button" className="cv-btn cv-btn-small" onClick={reload}>Reintentar</button>
        </p>
      )}
      {loading && items.length === 0 && <p className="cv-empty">Cargando…</p>}
      {!loading && !error && items.length === 0 && (
        <p className="cv-empty">Este proyecto no tiene conversaciones todavía.</p>
      )}
      <ul className="cv-rows">
        {items.map(conversation => {
          const where = inUse.get(conversation.id);
          const label = conversation.title ?? conversation.first_prompt;
          return (
            <li key={conversation.id} className="cv-row pj-session">
              <span className="cv-title" title={label}>{label}</span>
              <span className="cv-meta">{timeAgo(conversation.last_activity)}</span>
              {where ? (
                <>
                  <span className="pj-inuse">
                    {where.canvasId === activeCanvasId ? "abierta aquí" : `en uso en el escritorio de ${where.canvasLabel}`}
                  </span>
                  <button type="button" className="cv-btn" onClick={() => onGoTo(where)}>
                    Ir al terminal
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="cv-btn cv-btn-primary" onClick={() => onResume(conversation.id, false)}>
                    Retomar
                  </button>
                  <button
                    type="button"
                    className="cv-btn"
                    title="Abre una copia: la conversación original no cambia."
                    onClick={() => onResume(conversation.id, true)}
                  >
                    Como copia
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ProjectsWidget(_props: WidgetProps) {
  const { items: projects, loaded, loading, error, reload } = useProjects();
  const canvases = useDesktopStore(s => s.canvases);
  const activeCanvasId = useDesktopStore(s => s.activeCanvasId);
  const switchCanvas = useDesktopStore(s => s.switchCanvas);
  const openProjectDesktop = useDesktopStore(s => s.openProjectDesktop);
  const bringToFront = useDesktopStore(s => s.bringToFront);
  const setMinimized = useDesktopStore(s => s.setMinimized);
  const openTerminal = useOpenTerminal();
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const inUse = useMemo(() => sessionsInUse(canvases), [canvases]);

  const toggle = (id: string) => setOpenIds(current => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const goTo = (where: SessionInUse) => {
    const canvas = canvases.find(c => c.id === where.canvasId);
    if (canvas?.hidden && canvas.projectId) {
      // A project desktop whose tab was closed: showing it again is what puts its tab back.
      openProjectDesktop(canvas.projectId, canvas.label);
    } else if (where.canvasId !== activeCanvasId) {
      switchCanvas(where.canvasId);
    }
    setMinimized(where.widgetId, false);
    bringToFront(where.widgetId);
  };

  return (
    <div className="cv-root cv-widget">
      <div className="cv-toolbar">
        <h2 className="cv-heading">Proyectos</h2>
        {projects.length > 0 && <span className="cv-count">{projects.length}</span>}
      </div>

      {error && (
        <p className="cv-error cv-banner" role="alert">
          No pude leer los proyectos.{" "}
          <button type="button" className="cv-btn cv-btn-small" onClick={reload}>Reintentar</button>
        </p>
      )}

      <div className="cv-list">
        {loading && !loaded && <p className="cv-empty">Cargando…</p>}
        {loaded && projects.length === 0 && (
          <p className="cv-empty">
            <strong>Todavía no hay proyectos.</strong>
            <br />
            Crea uno desde la lista de proyectos para verlo aquí.
          </p>
        )}
        <ul className="cv-rows">
          {projects.map(project => {
            const isOpen = openIds.has(project.id);
            const panelId = `pj-panel-${project.id}`;
            return (
              <li key={project.id} className={`cv-row${isOpen ? " cv-row--open" : ""}`}>
                <div className="pj-head">
                  <button
                    type="button"
                    className="cv-row-head"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(project.id)}
                  >
                    <span className="cv-chevron" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                    <span className="pj-dot" style={{ background: project.color }} aria-hidden="true" />
                    <span className="cv-title">{project.name}</span>
                  </button>
                  <button
                    type="button"
                    className="cv-btn"
                    title={project.path ? undefined : "Este proyecto no tiene carpeta: el terminal abrirá en la ubicación por defecto."}
                    aria-label={`Nueva sesión en ${project.name}`}
                    onClick={() => openTerminal({ projectId: project.id })}
                  >
                    Nueva sesión
                  </button>
                </div>
                {isOpen && (
                  <div id={panelId}>
                    <ProjectSessions
                      project={project}
                      inUse={inUse}
                      activeCanvasId={activeCanvasId}
                      onResume={(sessionId, fork) => openTerminal({ projectId: project.id, sessionId, fork })}
                      onGoTo={goTo}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
