import { useEffect } from "react";
import { runUpdateCheck } from "./appUpdateFlow";

/** Wait after the app opens before the first check, so startup is not competing with it. */
export const UPDATE_FIRST_CHECK_DELAY_MS = 15_000;
/** Time between checks while the app stays open. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Wait before asking again when the person cannot be asked now (window hidden, another dialog open). */
export const UPDATE_BUSY_RETRY_MS = 60_000;

/**
 * Looks for a newer version of the desktop app when it opens and every few hours, and asks the
 * person before installing (`runUpdateCheck`). Never installs by itself, and never asks while the
 * window is hidden in the tray or another dialog is open. A version the person put off, or whose
 * installation failed, is not offered again until the app is reopened; the menu's "Buscar
 * actualizaciones" offers it again on purpose.
 */
export function useAppUpdate(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const schedule = (delay: number) => {
      if (!stopped) timer = setTimeout(() => void run(), delay);
    };

    async function run(): Promise<void> {
      const result = await runUpdateCheck({ manual: false, isCancelled: () => stopped });
      schedule(result.outcome === "busy" ? UPDATE_BUSY_RETRY_MS : UPDATE_CHECK_INTERVAL_MS);
    }

    schedule(UPDATE_FIRST_CHECK_DELAY_MS);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
}
