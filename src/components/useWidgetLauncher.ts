import { registry }         from "../canvas/registry/registry";
import { useDesktopStore }  from "../canvas/layout/store";
import { desktopKind }      from "../canvas/layout/desktopKind";
import { sfx }              from "../hooks/sfx";

/**
 * What the bottom bar needs to launch widgets on the desktop that is showing: the ones that
 * belong on this kind of desktop, how many of each are open, and the action itself. A
 * singleton that is already open is brought to the front instead of being created again.
 */
export function useWidgetLauncher() {
  const { addWidget, widgets, bringToFront, setMinimized, canvases, activeCanvasId } = useDesktopStore();

  const activeCanvas   = canvases.find(c => c.id === activeCanvasId);
  const backgroundType = activeCanvas?.backgroundWidget?.type;
  const kind           = activeCanvas ? desktopKind(activeCanvas) : "main";
  const offered        = registry.list().filter(def => !def.hidden && def.desktops.includes(kind));

  const openCounts = new Map<string, number>();
  for (const w of widgets) openCounts.set(w.type, (openCounts.get(w.type) ?? 0) + 1);

  function launch(type: string) {
    if (backgroundType === type) return;

    const def = registry.get(type);
    if (!def) return;

    if (def.singleton) {
      const existing = widgets.find(w => w.type === type);
      if (existing) {
        bringToFront(existing.id);
        if (existing.minimized) setMinimized(existing.id, false);
        sfx.open();
        return;
      }
    }

    const [w, h] = def.defaultSize;
    const x = Math.max(60, (window.innerWidth  - w) / 2 + (Math.random() - 0.5) * 120);
    const y = Math.max(60, (window.innerHeight - h) / 2 + (Math.random() - 0.5) * 80);
    const config = def.initConfig?.() ?? {};
    sfx.open();
    addWidget(type, [Math.round(x), Math.round(y)], def.defaultSize, config);
  }

  return { launch, offered, openCounts, backgroundType };
}
