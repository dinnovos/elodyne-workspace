import { useEffect, useRef } from "react";
import { checkForUpdate, isWindowShown } from "../lib/appUpdate";
import type { AvailableUpdate } from "../lib/appUpdate";
import { confirm, isConfirmOpen } from "./useConfirm";
import { showToast } from "./toastStore";

/** Wait after the app opens before the first check, so startup is not competing with it. */
export const UPDATE_FIRST_CHECK_DELAY_MS = 15_000;
/** Time between checks while the app stays open. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Wait before asking again when the person cannot be asked now (window hidden, another dialog open). */
export const UPDATE_BUSY_RETRY_MS = 60_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Looks for a newer version of the desktop app when it opens and every few hours, and asks the
 * person before installing. Never installs by itself, and never asks while the window is hidden
 * in the tray or another dialog is open. A version the person put off, or whose installation
 * failed, is not offered again until the app is reopened.
 */
export function useAppUpdate(enabled: boolean): void {
  // Kept across `enabled` changes (the server can drop and come back): a version put off stays put off.
  const putOff = useRef(new Set<string>());
  const installing = useRef(false);

  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const schedule = (delay: number) => {
      if (!stopped) timer = setTimeout(() => void run(), delay);
    };

    // The window is asked first: nothing is awaited after the dialog checks, so no one can open
    // another dialog between the check and `confirm`, which would replace it.
    const canAsk = async () => (await isWindowShown()) && !installing.current && !isConfirmOpen();

    async function install(update: AvailableUpdate): Promise<void> {
      installing.current = true;
      showToast("Descargando la actualización…");
      try {
        await update.install();
      } catch (error) {
        console.error("update install failed", error);
        putOff.current.add(update.version);
        showToast(`No se pudo instalar la actualización: ${errorText(error)}`);
        await update.dismiss().catch(() => {});
      } finally {
        installing.current = false;
      }
    }

    async function run(): Promise<void> {
      let nextDelay = UPDATE_CHECK_INTERVAL_MS;
      // Whoever still holds the update when this ends lets go of it; the dialog takes it over.
      let held: AvailableUpdate | null = null;
      try {
        if (!(await canAsk())) {
          nextDelay = UPDATE_BUSY_RETRY_MS;
          return;
        }
        held = await checkForUpdate();
        if (!held || stopped || putOff.current.has(held.version)) return;
        if (!(await canAsk())) {
          nextDelay = UPDATE_BUSY_RETRY_MS;
          return;
        }
        const found = held;
        held = null;
        confirm({
          title: "Actualización disponible",
          message:
            `Hay una versión nueva de Elodyne (${found.version}). Al actualizar se cerrarán las ` +
            "terminales abiertas y la aplicación se reiniciará.",
          confirmLabel: "Actualizar",
          cancelLabel: "Más tarde",
          onConfirm: () => { void install(found); },
          onCancel: () => {
            putOff.current.add(found.version);
            void found.dismiss().catch(() => {});
          },
        });
      } catch (error) {
        console.warn("update check failed", error);
      } finally {
        await held?.dismiss().catch(() => {});
        schedule(nextDelay);
      }
    }

    schedule(UPDATE_FIRST_CHECK_DELAY_MS);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
}
