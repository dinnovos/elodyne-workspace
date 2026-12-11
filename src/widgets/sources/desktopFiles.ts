// Reading a file dropped on the desktop app. Tauri hands over the dropped files' paths, not their bytes, so
// the app's `read_dropped_text` command reads them (only `.md`, `.markdown` and `.txt`, never anything else; see
// src-tauri/src/dropped_text.rs) and the file goes up like one the person had picked.

import { fileName } from "../terminal/attachments";

/** The file at `path` as a `File`, named as on disk; rejects with the reason in words for the person. */
export async function readDroppedFile(path: string): Promise<File> {
  const { invoke } = await import("@tauri-apps/api/core");
  const bytes = await invoke<ArrayBuffer>("read_dropped_text", { path });
  return new File([bytes], fileName(path), { type: "text/plain" });
}
