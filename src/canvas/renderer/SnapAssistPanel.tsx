import { useEffect } from "react";
import { useDesktopStore } from "../layout/store";
import { computeSnapRect, WORLD_TOP } from "../engine/snap";
import { registry } from "../registry/registry";
import "./SnapAssistPanel.css";

/**
 * Snap Assist — appears after a left/right snap to let the user pick a widget
 * for the opposite half. Mirrors the Windows 11 Snap Assist UX.
 *
 * Dismissed by: clicking a card, clicking the backdrop, pressing Escape, or
 * starting a new drag (handled in WidgetHost).
 */
export function SnapAssistPanel() {
  const snapAssist   = useDesktopStore(s => s.snapAssist);
  const widgets      = useDesktopStore(s => s.widgets);
  const setSnapAssist   = useDesktopStore(s => s.setSnapAssist);
  const updatePosition  = useDesktopStore(s => s.updatePosition);
  const updateSize      = useDesktopStore(s => s.updateSize);
  const bringToFront    = useDesktopStore(s => s.bringToFront);

  // Dismiss on Escape
  useEffect(() => {
    if (!snapAssist) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSnapAssist(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [snapAssist, setSnapAssist]);

  if (!snapAssist) return null;

  const { zone, excludeId } = snapAssist;

  // Candidates: visible, non-excluded widgets
  const candidates = widgets.filter(w => w.id !== excludeId && !w.minimized);
  if (candidates.length === 0) return null;

  const worldH = window.innerHeight - WORLD_TOP;
  const { pos, size } = computeSnapRect(zone, window.innerWidth, worldH);

  const handleSelect = (widgetId: string) => {
    const rect = computeSnapRect(zone, window.innerWidth, window.innerHeight - WORLD_TOP);
    const def  = registry.get(widgets.find(w => w.id === widgetId)?.type ?? "");
    const minSize = def?.minSize ?? [280, 160];
    updatePosition(widgetId, rect.pos);
    updateSize(widgetId, [
      Math.max(rect.size[0], minSize[0]),
      Math.max(rect.size[1], minSize[1]),
    ]);
    bringToFront(widgetId);
    setSnapAssist(null);
  };

  return (
    <>
      {/* Transparent backdrop — click outside dismisses */}
      <div
        className="snap-assist-backdrop"
        onPointerDown={() => setSnapAssist(null)}
      />

      {/* Panel positioned at the opposite snap zone rect */}
      <div
        className="snap-assist-panel"
        style={{
          left:   pos[0],
          top:    pos[1],
          width:  size[0],
          height: size[1],
        }}
        onPointerDown={e => e.stopPropagation()}
      >
        <span className="snap-assist-hint">Elige una ventana</span>

        <div className="snap-assist-grid">
          {candidates.map((w, i) => {
            const def = registry.get(w.type);
            return (
              <button
                key={w.id}
                className="snap-assist-card"
                style={{ animationDelay: `${i * 40}ms` }}
                onClick={() => handleSelect(w.id)}
              >
                <span
                  className="snap-assist-card-icon"
                  dangerouslySetInnerHTML={{ __html: def?.icon ?? "▣" }}
                />
                <span className="snap-assist-card-label">{def?.label ?? w.type}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
