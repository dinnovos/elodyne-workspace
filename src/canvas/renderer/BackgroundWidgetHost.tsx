import { useDesktopStore } from "../layout/store";
import { registry }         from "../registry/registry";
import "./BackgroundWidgetHost.css";

export function BackgroundWidgetHost() {
  const canvases       = useDesktopStore(s => s.canvases);
  const activeCanvasId = useDesktopStore(s => s.activeCanvasId);

  const active = canvases.find(c => c.id === activeCanvasId);
  const bg     = active?.backgroundWidget;

  if (!bg) return null;

  const def = registry.get(bg.type);
  if (!def) return null;

  const Component = def.component;

  return (
    <div className="ed-bg-widget-host">
      {/* key forces remount when switching canvases, so widget state resets cleanly */}
      <Component
        key={activeCanvasId}
        id={`bg-${activeCanvasId}`}
        config={bg.config}
        backgroundMode
      />
    </div>
  );
}
