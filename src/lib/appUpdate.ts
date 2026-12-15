const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Longest wait for the update server to answer; a hung connection must not stop the checks. */
export const UPDATE_CHECK_TIMEOUT_MS = 30_000;
/** Longest wait for the installer download (it carries the sidecar, so it is large). */
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** A newer version of the app, found on the update server. */
export interface AvailableUpdate {
  version: string;
  /** Downloads it, stops the sidecar and runs the installer; the app ends as the installer starts. */
  install: () => Promise<void>;
  /** Lets go of the handle held in the shell when the person does not install now. */
  dismiss: () => Promise<void>;
}

/** Asks the update server whether a newer version exists; `null` outside the desktop app. */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  if (!IS_TAURI) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: UPDATE_CHECK_TIMEOUT_MS });
  if (!update) return null;

  return {
    version: update.version,
    dismiss: () => update.close(),
    install: async () => {
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        await update.download(undefined, { timeout: UPDATE_DOWNLOAD_TIMEOUT_MS });
      } catch (error) {
        // Nothing was stopped yet: only the handle held in the shell has to go.
        await update.close().catch(() => {});
        throw error;
      }
      try {
        // The installer replaces the sidecar's file, so the sidecar must be gone first.
        await invoke("prepare_for_update");
        await update.install();
      } catch (error) {
        // Without this the app would stay open with no server behind it. `resume_core` does
        // nothing when the sidecar is still up, so it is safe if the failure came before the stop.
        try {
          await invoke("resume_core");
        } catch (resumeError) {
          console.error("resume_core failed", resumeError);
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(`${reason}. El servidor local tampoco pudo reiniciarse: cierra y abre Elodyne.`);
        }
        throw error;
      }
    },
  };
}

/**
 * Whether the person can see the app right now: the window is shown and not minimized. The app
 * lives in the tray, so it can be open with its window hidden. Outside the desktop app (or when
 * the window cannot be asked) it answers true, so nothing is held back for a reason that is not real.
 */
export async function isWindowShown(): Promise<boolean> {
  if (!IS_TAURI) return true;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const window = getCurrentWindow();
    const [visible, minimized] = await Promise.all([window.isVisible(), window.isMinimized()]);
    return visible && !minimized;
  } catch (error) {
    console.warn("could not read the window state", error);
    return true;
  }
}
