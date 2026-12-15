import { useState, useRef, useCallback, useEffect } from "react";
import { createPortal }     from "react-dom";
import { useDesktopStore }  from "../canvas/layout/store";
import { registry }         from "../canvas/registry/registry";
import { MAIN_CANVAS_ID, desktopKind } from "../canvas/layout/desktopKind";
import { useClickOutside }  from "../hooks/useClickOutside";
import { useProjects }      from "../lib/hooks/useProjects";
import { NewProjectDialog } from "./NewProjectDialog";
import "./CanvasTabs.css";

interface ContextMenu {
  canvasId: string;
  x: number;
  y: number;
  mode: "main" | "bg-picker";
}

/** Anchor of the "+" menu (new free desktop / open a project's desktop). */
interface AddMenu {
  x: number;
  y: number;
}

// Opens the menu anchored to a point, always above it (tabs live at the bottom).
function menuPos(clientX: number, clientY: number) {
  return {
    bottom: window.innerHeight - clientY + 6,
    left:   Math.min(clientX, window.innerWidth - 190),
  };
}

export function CanvasTabs() {
  const allCanvases    = useDesktopStore(s => s.canvases);
  const activeCanvasId = useDesktopStore(s => s.activeCanvasId);
  const {
    switchCanvas, addCanvas, closeCanvas, renameCanvas, setBackgroundWidget,
    openProjectDesktop, syncProjectDesktops,
  } = useDesktopStore();
  const { items: projects, loaded: projectsLoaded, create: createProject, reload: reloadProjects } = useProjects();
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  // Closed project desktops keep their layout but leave the tab bar.
  const canvases = allCanvases.filter(c => !c.hidden);
  const projectColor = (projectId?: string) =>
    projectId ? projects.find(p => p.id === projectId)?.color : undefined;

  // Deleted projects take their desktop with them; renamed ones rename it.
  useEffect(() => {
    if (projectsLoaded) syncProjectDesktops(projects);
  }, [projects, projectsLoaded, syncProjectDesktops]);

  const [addMenu, setAddMenu] = useState<AddMenu | null>(null);
  const addMenuRef    = useRef<HTMLDivElement>(null);
  const closeAddMenu  = useCallback(() => setAddMenu(null), []);
  useClickOutside(addMenuRef, closeAddMenu, addMenu !== null);

  const [ctx,       setCtx]       = useState<ContextMenu | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");

  const ctxRef    = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setCtx(null), []);
  useClickOutside(ctxRef, closeMenu, ctx !== null);

  const widgetDefs = registry.list();

  const openMenu = useCallback((e: React.MouseEvent, canvasId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setCtx({ canvasId, x: e.clientX, y: e.clientY, mode: "main" });
  }, []);

  const startEdit = useCallback((canvasId: string, currentLabel: string) => {
    setCtx(null);
    setEditingId(canvasId);
    setEditValue(currentLabel);
  }, []);

  const commitEdit = useCallback(() => {
    if (editingId && editValue.trim()) renameCanvas(editingId, editValue.trim());
    setEditingId(null);
    setEditValue("");
  }, [editingId, editValue, renameCanvas]);

  const pos = ctx ? menuPos(ctx.x, ctx.y) : { bottom: 0, left: 0 };

  return (
    <>
      <div className="canvas-tabs">
        {canvases.map(canvas => {
          const bgLabel = canvas.backgroundWidget
            ? (registry.get(canvas.backgroundWidget.type)?.label ?? canvas.backgroundWidget.type)
            : null;
          const isActive = canvas.id === activeCanvasId;

          return (
            <button
              key={canvas.id}
              className={`ct-tab${isActive ? " ct-tab--active" : ""}`}
              onClick={() => switchCanvas(canvas.id)}
              onContextMenu={e => openMenu(e, canvas.id)}
              onDoubleClick={e => { e.stopPropagation(); startEdit(canvas.id, canvas.label); }}
            >
              {canvas.projectId && (
                <span
                  className="ct-project-dot"
                  style={{ background: projectColor(canvas.projectId) ?? "var(--accent)" }}
                  title="Escritorio de proyecto"
                />
              )}
              {bgLabel && <span className="ct-bg-dot" title={`Fondo: ${bgLabel}`} />}

              {editingId === canvas.id ? (
                <input
                  autoFocus
                  className="ct-label-input"
                  value={editValue}
                  onChange={e => setEditValue(e.target.value)}
                  onBlur={commitEdit}
                  onKeyDown={e => {
                    if (e.key === "Enter")  commitEdit();
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  onClick={e => e.stopPropagation()}
                />
              ) : (
                <span className="ct-label">{canvas.label}</span>
              )}

              {/* ⋯ menu button — primary trigger, visible on hover */}
              <span
                className="ct-menu-btn"
                role="button"
                title="Opciones del canvas"
                onClick={e => openMenu(e, canvas.id)}
              >
                ···
              </span>

              {canvases.length > 1 && canvas.id !== MAIN_CANVAS_ID && (
                <span
                  className="ct-close"
                  role="button"
                  title={canvas.projectId ? "Cerrar (se conserva su disposición)" : "Cerrar escritorio"}
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); closeCanvas(canvas.id); }}
                >
                  ×
                </span>
              )}
            </button>
          );
        })}

        <button
          className="ct-add"
          title="Nuevo escritorio o abrir un proyecto"
          // The list is read again every time the menu opens: the first read at start-up can fail while the
          // server is still starting, and would leave "Abrir proyecto" empty until the app restarts.
          onClick={e => { e.stopPropagation(); void reloadProjects(); setAddMenu({ x: e.clientX, y: e.clientY }); }}
        >
          +
        </button>
      </div>

      {addMenu && createPortal(
        <div ref={addMenuRef} className="ct-context-menu ct-add-menu" style={menuPos(addMenu.x, addMenu.y)}>
          <button className="ct-menu-item" onClick={() => { setNewProjectOpen(true); setAddMenu(null); }}>
            Nuevo proyecto…
          </button>
          <button className="ct-menu-item" onClick={() => { addCanvas(); setAddMenu(null); }}>
            Nuevo escritorio libre
          </button>
          {projects.length > 0 && (
            <>
              <div className="ct-menu-divider" />
              <div className="ct-bg-picker-title">Abrir proyecto</div>
              <div className="ct-project-list">
                {[...projects].sort((a, b) => a.name.localeCompare(b.name)).map(p => {
                  const open = canvases.some(c => c.projectId === p.id);
                  return (
                    <button
                      key={p.id}
                      className="ct-menu-item"
                      onClick={() => { openProjectDesktop(p.id, p.name); setAddMenu(null); }}
                    >
                      <span className="ct-project-dot" style={{ background: p.color }} />
                      <span className="ct-project-name">{p.name}</span>
                      {open && <span className="ct-project-open" title="Ya abierto">●</span>}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>,
        document.body,
      )}

      {newProjectOpen && (
        <NewProjectDialog
          onCreate={createProject}
          // Created through this component's own project list, so the new desktop is never
          // mistaken for the desktop of a deleted project.
          onCreated={project => openProjectDesktop(project.id, project.name)}
          onClose={() => setNewProjectOpen(false)}
        />
      )}

      {ctx && createPortal(
        <div
          ref={ctxRef}
          className="ct-context-menu"
          style={pos}
        >
          {ctx.mode === "main" ? (
            <>
              <button
                className="ct-menu-item"
                onClick={() => {
                  const canvas = canvases.find(c => c.id === ctx.canvasId);
                  if (canvas) startEdit(canvas.id, canvas.label);
                }}
              >
                Renombrar
              </button>
              <button
                className="ct-menu-item"
                onClick={() => setCtx(c => c ? { ...c, mode: "bg-picker" } : null)}
              >
                Cambiar fondo →
              </button>
              {canvases.length > 1 && ctx.canvasId !== MAIN_CANVAS_ID && (() => {
                const isProject = !!canvases.find(c => c.id === ctx.canvasId)?.projectId;
                return (
                  <>
                    <div className="ct-menu-divider" />
                    <button
                      className={`ct-menu-item${isProject ? "" : " ct-menu-item--danger"}`}
                      onClick={() => { closeCanvas(ctx.canvasId); setCtx(null); }}
                    >
                      {isProject ? "Cerrar escritorio" : "Eliminar escritorio"}
                    </button>
                  </>
                );
              })()}
            </>
          ) : (
            <>
              <div className="ct-bg-picker-title">Widget de fondo</div>
              {(() => {
                const target = canvases.find(c => c.id === ctx.canvasId);
                const activeBg = target?.backgroundWidget?.type;
                // Only what belongs on this kind of desktop, plus the one already set (so it can be seen and removed).
                const kind = target ? desktopKind(target) : "main";
                const backgroundChoices = widgetDefs.filter(
                  def => def.desktops.includes(kind) || def.type === activeBg,
                );
                return (
                  <>
                    <button
                      className={`ct-menu-item${!activeBg ? " ct-menu-item--active" : ""}`}
                      onClick={() => { setBackgroundWidget(ctx.canvasId, null); setCtx(null); }}
                    >
                      Sin fondo
                    </button>
                    {backgroundChoices.map(def => (
                      <button
                        key={def.type}
                        className={`ct-menu-item${activeBg === def.type ? " ct-menu-item--active" : ""}`}
                        onClick={() => {
                          setBackgroundWidget(ctx.canvasId, def.type, def.initConfig?.() ?? {});
                          setCtx(null);
                        }}
                      >
                        <span
                          className="ct-menu-icon"
                          dangerouslySetInnerHTML={{ __html: def.icon }}
                        />
                        {def.label}
                      </button>
                    ))}
                  </>
                );
              })()}
            </>
          )}
        </div>,
        document.body
      )}
    </>
  );
}
