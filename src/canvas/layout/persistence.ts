import type { DesktopLayout } from "./types";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const LS_KEY = "elodyne:layout";

export async function saveLayout(layout: DesktopLayout): Promise<void> {
  if (IS_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("save_layout", { layout: JSON.stringify(layout) });
  } else {
    localStorage.setItem(LS_KEY, JSON.stringify(layout));
  }
}

export async function clearLayout(): Promise<void> {
  if (IS_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("save_layout", { layout: "" }).catch(() => {});
  } else {
    localStorage.removeItem(LS_KEY);
  }
}

export async function loadLayout(): Promise<DesktopLayout | null> {
  try {
    if (IS_TAURI) {
      const { invoke } = await import("@tauri-apps/api/core");
      const raw = await invoke<string | null>("load_layout");
      if (!raw) return null;
      return JSON.parse(raw) as DesktopLayout;
    } else {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as DesktopLayout;
    }
  } catch {
    return null;
  }
}
