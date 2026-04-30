import { useEffect, useRef, useState } from "react";
import { CanvasRoot } from "./canvas/renderer/CanvasRoot";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { Splash } from "./components/Splash";
import { useDesktopStore } from "./canvas/layout/store";
import { loadLayout } from "./canvas/layout/persistence";
import { registry } from "./canvas/registry/registry";

import "./widgets/index";

async function revealWindow() {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().show();
  } catch {
    // browser dev mode or show() failed
  }
}

export default function App() {
  const { loadLayout: applyLayout, addWidget } = useDesktopStore();
  const [ready, setReady] = useState(false);
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    loadLayout()
      .then(layout => {
        if (!layout) {
          addWidget("chat", [120, 80], [400, 540]);
          return;
        }
        if (layout.canvases) {
          // v1.1 multi-canvas: validate widget types in every canvas
          const validatedCanvases = layout.canvases.map(c => ({
            ...c,
            widgets: c.widgets.filter(w => registry.get(w.type) !== undefined),
          }));
          applyLayout({ ...layout, canvases: validatedCanvases });
        } else if (layout.widgets) {
          // v1.0 legacy single-canvas: store.loadLayout migrates automatically
          const validWidgets = layout.widgets.filter(w => registry.get(w.type) !== undefined);
          applyLayout({ ...layout, widgets: validWidgets });
        } else {
          // Layout exists but has no usable data — start fresh
          addWidget("chat", [120, 80], [400, 540]);
        }
      })
      .catch(() => {
        addWidget("chat", [120, 80], [400, 540]);
      })
      .finally(() => setReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return;
    revealWindow();
  }, [ready]);

  return (
    <>
      <Splash visible={!ready} />
      <CanvasRoot />
      <ConfirmDialog />
    </>
  );
}
