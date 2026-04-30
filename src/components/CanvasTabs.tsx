import { useState, useRef, useCallback } from "react";
import { createPortal }     from "react-dom";
import { useDesktopStore }  from "../canvas/layout/store";
import { registry }         from "../canvas/registry/registry";
import { useClickOutside }  from "../hooks/useClickOutside";
import "./CanvasTabs.css";

interface ContextMenu {
  canvasId: string;
  x: number;
  y: number;
  mode: "main" | "bg-picker";
}

// Opens the menu anchored to a point, always above it (tabs live at the bottom).
function menuPos(clientX: number, clientY: number) {
  return {
    bottom: window.innerHeight - clientY + 6,
    left:   Math.min(clientX, window.innerWidth - 190),
  };
}

export function CanvasTabs() {
  const canvases       = useDesktopStore(s => s.canvases);
  const activeCanvasId = useDesktopStore(s => s.activeCanvasId);
  const { switchCanvas, addCanvas, removeCanvas, renameCanvas, setBackgroundWidget } = useDesktopStore();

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

              {canvases.length > 1 && (
                <span
                  className="ct-close"
                  role="button"
                  title="Cerrar canvas"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); removeCanvas(canvas.id); }}
                >
                  ×
                </span>
              )}
            </button>
          );
        })}

        <button className="ct-add" title="Nuevo canvas" onClick={() => addCanvas()}>
          +
        </button>
      </div>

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
              {canvases.length > 1 && (
                <>
                  <div className="ct-menu-divider" />
                  <button
                    className="ct-menu-item ct-menu-item--danger"
                    onClick={() => { removeCanvas(ctx.canvasId); setCtx(null); }}
                  >
                    Eliminar canvas
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <div className="ct-bg-picker-title">Widget de fondo</div>
              {(() => {
                const activeBg = canvases.find(c => c.id === ctx.canvasId)?.backgroundWidget?.type;
                return (
                  <>
                    <button
                      className={`ct-menu-item${!activeBg ? " ct-menu-item--active" : ""}`}
                      onClick={() => { setBackgroundWidget(ctx.canvasId, null); setCtx(null); }}
                    >
                      Sin fondo
                    </button>
                    {widgetDefs.map(def => (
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
