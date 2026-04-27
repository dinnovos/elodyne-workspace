import { registry } from "../canvas/registry/registry";
import { useDesktopStore } from "../canvas/layout/store";
import { sfx } from "../hooks/sfx";

export function useDock(onAdded: () => void) {
  const { addWidget } = useDesktopStore();

  function addWidgetByType(type: string) {
    const def = registry.get(type);
    if (!def) return;
    const [w, h] = def.defaultSize;
    const x = Math.max(60, (window.innerWidth  - w) / 2 + (Math.random() - 0.5) * 120);
    const y = Math.max(60, (window.innerHeight - h) / 2 + (Math.random() - 0.5) * 80);
    const config = def.initConfig?.() ?? {};
    sfx.open();
    addWidget(type, [Math.round(x), Math.round(y)], def.defaultSize, config);
    onAdded();
  }

  return { addWidgetByType, widgets: registry.list() };
}
