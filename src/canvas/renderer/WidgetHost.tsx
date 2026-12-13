import { useEffect, useLayoutEffect, useRef } from "react";
import { initDrag }   from "../engine/drag";
import { initResize } from "../engine/resize";
import { useDesktopStore } from "../layout/store";
import { registry } from "../registry/registry";
import { sfx } from "../../hooks/sfx";
import { requestClose } from "../../widgets/terminal/closeGuards";
import { getOppositeZone } from "../engine/snap";
import type { WidgetRecord } from "../layout/types";
import "./WidgetHost.css";

const DEFAULT_MIN: [number, number] = [280, 160];

interface Props {
  record:       WidgetRecord;
  startupDelay?: number;
}

export function WidgetHost({ record, startupDelay = 0 }: Props) {
  const hostRef   = useRef<HTMLDivElement>(null);
  const titleRef  = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<HTMLDivElement>(null);
  const {
    removeWidget, setMinimized, setMaximized,
    updatePosition, updateSize, bringToFront, setSnapZone, setSnapAssist,
  } = useDesktopStore();
  const maxZ = useDesktopStore(s => s.maxZ);
  const isActive = record.zIndex === maxZ;

  const def             = registry.get(record.type);
  const WidgetComponent = def?.component;
  const minSize         = def?.minSize ?? DEFAULT_MIN;

  // ── Apply initial position/size on mount (DOM, no re-renders) ────────────
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    el.style.left   = `${Math.round(record.pos[0])}px`;
    el.style.top    = `${Math.round(record.pos[1])}px`;
    el.style.width  = `${Math.round(record.size[0])}px`;
    el.style.height = `${Math.round(record.size[1])}px`;
    el.style.zIndex = String(record.zIndex);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync zIndex when bringToFront fires
  useEffect(() => {
    const el = hostRef.current;
    if (el) el.style.zIndex = String(record.zIndex);
  }, [record.zIndex]);

  // Sync position + size from store → DOM.
  // Skipped while the user is actively dragging or resizing (those engines write
  // the DOM directly to avoid React re-renders, so we must not clobber them).
  // Safe to include record.pos/size because the effect only fires when Zustand
  // actually changes those values — i.e. after drag momentum settles or after
  // an agent command — never during an active gesture.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    if (el.classList.contains("is-dragging") || el.classList.contains("is-resizing")) return;
    el.style.left   = `${Math.round(record.pos[0])}px`;
    el.style.top    = `${Math.round(record.pos[1])}px`;
    el.style.width  = `${Math.round(record.size[0])}px`;
    el.style.height = `${Math.round(record.size[1])}px`;
  }, [record.pos, record.size, record.maximized]);

  // ── Drag — disabled only when maximized ──────────────────────────────────
  useEffect(() => {
    const el    = hostRef.current;
    const title = titleRef.current;
    if (!el || !title || record.maximized) return;

    return initDrag(
      el,
      () => bringToFront(record.id),
      title,
      undefined,
      (pos, snapSize) => {
        updatePosition(record.id, [pos.x, pos.y]);
        if (snapSize) {
          updateSize(record.id, [
            Math.max(snapSize.w, minSize[0]),
            Math.max(snapSize.h, minSize[1]),
          ]);
          // Trigger snap assist only for left/right half-snaps
          const oppositeZone = getOppositeZone(snapSize.zone);
          if (oppositeZone) {
            const others = useDesktopStore.getState().widgets.filter(
              w => w.id !== record.id && !w.minimized,
            );
            if (others.length > 0) {
              setSnapAssist({ zone: oppositeZone, excludeId: record.id });
            }
          }
        }
        sfx.snap();
      },
      () => {
        sfx.grab();
        // Dismiss snap assist when any widget starts dragging
        setSnapAssist(null);
      },
      (zone) => setSnapZone(zone),
    );
  }, [record.id, record.maximized, bringToFront, updatePosition, updateSize, setSnapZone, setSnapAssist]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Resize — SE handle, disabled when minimized or maximized ─────────────
  useEffect(() => {
    const el     = hostRef.current;
    const handle = resizeRef.current;
    if (!el || !handle || record.minimized || record.maximized) return;

    const world = el.parentElement;
    return initResize(
      el,
      handle,
      minSize[0],
      minSize[1],
      () => world?.offsetWidth  ?? window.innerWidth,
      () => world?.offsetHeight ?? window.innerHeight,
      (size) => updateSize(record.id, [size.w, size.h]),
    );
  }, [record.id, record.minimized, record.maximized, minSize, updateSize]);

  // ── Button handlers ───────────────────────────────────────────────────────
  const handleClose    = () => requestClose(record.id, () => { sfx.close(); removeWidget(record.id); });
  const handleMinimize = () => setMinimized(record.id, !record.minimized);
  const handleMaximize = () => {
    if (record.maximized) {
      setMaximized(record.id, false);
      return;
    }
    const world  = hostRef.current?.parentElement;
    const stageW = world?.offsetWidth  ?? window.innerWidth;
    const stageH = world?.offsetHeight ?? window.innerHeight;
    setMaximized(record.id, true, [stageW, stageH]);
  };

  const cls = [
    "ed-widget",
    isActive ? "is-active" : "is-idle",
    record.minimized ? "is-minimized" : "",
    record.maximized ? "is-maximized" : "",
  ].filter(Boolean).join(" ");

  return (
    <div
      ref={hostRef}
      className={cls}
      style={startupDelay > 0 ? { animationDelay: `${startupDelay}ms` } : undefined}
      onPointerDown={() => bringToFront(record.id)}
    >
      {/* ── Titlebar ──────────────────────────────────────────────────── */}
      <div
        ref={titleRef}
        className="ed-widget-titlebar"
        onDoubleClick={handleMaximize}
      >
        <div className="wt-controls" onPointerDown={e => e.stopPropagation()}>
          <button className="wt-btn wt-close" title="Cerrar"     onClick={handleClose}    />
          <button
            className="wt-btn wt-min"
            title={record.minimized ? "Restaurar" : "Minimizar"}
            onClick={handleMinimize}
          />
          <button
            className="wt-btn wt-max"
            title={record.maximized ? "Restaurar" : "Maximizar"}
            onClick={handleMaximize}
          />
        </div>

        <span className="wt-title">{def?.label ?? record.type}</span>

        <div className="wt-controls" aria-hidden>
          <span className="wt-ghost" /><span className="wt-ghost" /><span className="wt-ghost" />
        </div>
      </div>

      {/* ── Content ───────────────────────────────────────────────────── */}
      <div className="ed-widget-content">
        {WidgetComponent
          ? <WidgetComponent id={record.id} config={record.config} />
          : <div className="ed-widget-unknown">Widget "{record.type}" no registrado</div>
        }
      </div>

      {/* ── Resize handle (SE corner) ──────────────────────────────────── */}
      {!record.minimized && !record.maximized && (
        <div ref={resizeRef} className="ed-resize-handle" />
      )}
    </div>
  );
}
