import { checkForUpdate, isWindowShown } from "../lib/appUpdate";
import type { AvailableUpdate } from "../lib/appUpdate";
import { confirm, isConfirmOpen } from "./useConfirm";
import { showToast } from "./toastStore";

/**
 * What a check came to:
 * - `offered`: a newer version was found and the person is being asked about it.
 * - `up-to-date`: there is nothing to ask (no newer version, or one the person already put off).
 * - `busy`: the person cannot be asked right now (window hidden, another dialog open, an
 *   installation running); worth trying again soon.
 * - `failed`: the update server could not be asked.
 */
export type UpdateCheckResult =
  | { outcome: "offered" | "up-to-date" | "busy" }
  | { outcome: "failed"; reason: string };

export interface UpdateCheckOptions {
  /** The person asked for this check (the menu): a version put off before is offered again. */
  manual: boolean;
  /** Lets the scheduler say it was stopped while the check was in flight. */
  isCancelled?: () => boolean;
}

// What the scheduled checks and the menu share. Module-level on purpose: they must agree on
// what was put off and on whether an installation is running, wherever each one is mounted.
const putOff = new Set<string>();
let installing = false;

/** Forgets what was put off and any installation in progress. For tests. */
export function resetUpdateFlow(): void {
  putOff.clear();
  installing = false;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The window is asked first (only for the scheduled check: the person who clicked the menu is
// looking at it): nothing is awaited after the dialog checks, so no one can open another dialog
// between the check and `confirm`, which would replace it.
async function canAsk(manual: boolean): Promise<boolean> {
  if (!manual && !(await isWindowShown())) return false;
  return !installing && !isConfirmOpen();
}

async function install(update: AvailableUpdate): Promise<void> {
  installing = true;
  showToast("Descargando la actualización…");
  try {
    await update.install();
  } catch (error) {
    console.error("update install failed", error);
    putOff.add(update.version);
    showToast(`No se pudo instalar la actualización: ${errorText(error)}`);
    await update.dismiss().catch(() => {});
  } finally {
    installing = false;
  }
}

/**
 * Looks for a newer version and, when there is one, asks the person with the update dialog.
 * Never installs by itself and never throws. Whoever still holds the update when this ends lets
 * go of it; the dialog takes it over when it is shown.
 */
export async function runUpdateCheck({ manual, isCancelled = () => false }: UpdateCheckOptions): Promise<UpdateCheckResult> {
  let held: AvailableUpdate | null = null;
  try {
    if (!(await canAsk(manual))) return { outcome: "busy" };
    held = await checkForUpdate();
    if (!held) return { outcome: "up-to-date" };
    if (isCancelled()) return { outcome: "busy" };
    if (!manual && putOff.has(held.version)) return { outcome: "up-to-date" };
    if (!(await canAsk(manual))) return { outcome: "busy" };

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
        putOff.add(found.version);
        void found.dismiss().catch(() => {});
      },
    });
    return { outcome: "offered" };
  } catch (error) {
    console.warn("update check failed", error);
    return { outcome: "failed", reason: errorText(error) };
  } finally {
    await held?.dismiss().catch(() => {});
  }
}
