/** Whether the folder can be shown in the file explorer: only the desktop app can ask the system for that. */
export function canOpenFolder(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Shows a folder in the system's file explorer. The desktop app only opens an existing local folder, so
 * a path that is gone, is a file or sits on the network is refused with a message for the person.
 */
export async function openFolder(path: string): Promise<void> {
  if (!canOpenFolder()) throw new Error("solo la aplicación de escritorio puede abrir carpetas");
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    await invoke("open_folder", { path });
  } catch (e) {
    throw new Error(typeof e === "string" ? e : "no pude abrir la carpeta");
  }
}
