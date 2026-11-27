const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Opens a web link in the user's browser. The desktop app cannot rely on `window.open`, so it
 * asks the Tauri shell; only http(s) links are opened.
 */
export function openExternal(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  if (!IS_TAURI) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("open_url", { url }))
    .catch((e: unknown) => console.error("open_url failed", e));
}
