const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Whether a native folder picker is available (desktop app only, not the browser). */
export const CAN_PICK_FOLDER = IS_TAURI;

/** Opens the native folder picker; `null` when cancelled or outside the desktop app. */
export async function pickFolder(): Promise<string | null> {
  if (!IS_TAURI) return null;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const result = await open({ directory: true, multiple: false });
    return typeof result === "string" ? result : null;
  } catch {
    return null;
  }
}
