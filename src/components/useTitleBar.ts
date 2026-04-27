import { useEffect, useRef, useState } from "react";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function getTauriWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export function useTitleBar() {
  const [maximized, setMaximized] = useState(false);
  const unlistenRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!IS_TAURI) return;
    let active = true;

    getTauriWindow().then(async win => {
      if (!active) return;
      setMaximized(await win.isMaximized());
      const unlisten = await win.onResized(async () => {
        setMaximized(await win.isMaximized());
      });
      if (active) unlistenRef.current = unlisten;
      else unlisten();
    });

    return () => {
      active = false;
      unlistenRef.current?.();
    };
  }, []);

  return {
    maximized,
    minimize:       () => { void getTauriWindow().then(w => w.minimize()); },
    toggleMaximize: () => { void getTauriWindow().then(w => w.toggleMaximize()); },
    close:          () => { void getTauriWindow().then(w => w.close()); },
  };
}
