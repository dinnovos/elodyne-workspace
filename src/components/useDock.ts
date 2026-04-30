import { registry }         from "../canvas/registry/registry";
import { useDesktopStore }  from "../canvas/layout/store";
import { sfx }              from "../hooks/sfx";

const SINGLETON_TYPES = new Set([
  "chat", "knowledge", "kanban", "sessions", "settings",
]);

export function useDock(onAdded: () => void) {
  const { addWidget, widgets, bringToFront, setMinimized, canvases, activeCanvasId } = useDesktopStore();

  const activeCanvas   = canvases.find(c => c.id === activeCanvasId);
  const backgroundType = activeCanvas?.backgroundWidget?.type;

  const openTypes = new Set(widgets.map(w => w.type));

  function addWidgetByType(type: string) {
    if (backgroundType === type) return;

    const def = registry.get(type);
    if (!def) return;

    if (SINGLETON_TYPES.has(type)) {
      const existing = widgets.find(w => w.type === type);
      if (existing) {
        bringToFront(existing.id);
        if (existing.minimized) setMinimized(existing.id, false);
        sfx.open();
        onAdded();
        return;
      }
    }

    const [w, h] = def.defaultSize;
    const x = Math.max(60, (window.innerWidth  - w) / 2 + (Math.random() - 0.5) * 120);
    const y = Math.max(60, (window.innerHeight - h) / 2 + (Math.random() - 0.5) * 80);
    const config = def.initConfig?.() ?? {};
    sfx.open();
    addWidget(type, [Math.round(x), Math.round(y)], def.defaultSize, config);
    onAdded();
  }

  return { addWidgetByType, openTypes, widgets: registry.list(), backgroundType };
}
