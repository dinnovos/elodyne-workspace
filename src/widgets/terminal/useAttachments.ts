// Gives a terminal its three ways of attaching files for Claude: paste an image (a screenshot), drop
// files from the explorer (desktop app), and a button that opens the file picker (desktop app). All
// three end the same way: the paths are typed at the prompt, never sent; the person presses Enter.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { attachmentLine, fileName, isImage, uploadAttachment, MAX_ATTACHMENTS_AT_ONCE } from "./attachments";
import { registerDropTarget } from "./dropTarget";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** How long a notice stays before it goes away by itself. */
export const NOTICE_MS = 6000;

export interface Notice {
  tone: "info" | "error";
  text: string;
}

export interface Attachments {
  notice: Notice | null;
  dismissNotice: () => void;
  /** The file picker exists (desktop app only). */
  canPick: boolean;
  pickFiles: () => Promise<void>;
  /** Marks the terminal element while files are dragged over it. */
  rootRef: RefObject<HTMLDivElement>;
}

export function useAttachments(
  terminalKey: string,
  containerRef: RefObject<HTMLElement | null>,
  typeText: (text: string) => boolean,
  connected: boolean,
): Attachments {
  const rootRef = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typeRef = useRef(typeText);
  typeRef.current = typeText;
  const connectedRef = useRef(connected);
  connectedRef.current = connected;

  const mounted = useRef(true);
  // An error stays until it is closed or replaced; only the "done" notice goes away by itself.
  const show = useCallback((next: Notice | null) => {
    if (!mounted.current) return;
    if (timer.current) clearTimeout(timer.current);
    setNotice(next);
    if (next?.tone === "info") timer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  // `kept`: the paths are of images Elodyne saved itself, so renaming a file is not the remedy.
  const attachPaths = useCallback((paths: string[], kept = false) => {
    const line = attachmentLine(paths);
    if (line.typed === 0) {
      show({
        tone: "error",
        text: line.refused.length > 0 && kept
          ? "La carpeta de adjuntos de Elodyne tiene en su ruta caracteres que una terminal interpretaría (como $ o %). Define ELODYNE_ATTACHMENTS_DIR con otra ruta."
          : line.refused.length > 0
          ? `No se puede adjuntar «${fileName(line.refused[0])}»: su ruta tiene caracteres que una terminal interpretaría (como $, %, ! o comillas). Cámbiale el nombre.`
          : "No hay nada que adjuntar.",
      });
      return;
    }
    if (!typeRef.current(line.text)) {
      show({ tone: "error", text: "La terminal no está conectada: no se pudo escribir el adjunto." });
      return;
    }
    const skipped = line.refused.length + (line.tooMany ? 1 : 0);
    show({
      tone: "info",
      text: skipped > 0
        ? `Adjunté ${line.typed}; el resto no se pudo (máximo ${MAX_ATTACHMENTS_AT_ONCE} a la vez, y sin caracteres especiales). Pulsa Enter para enviarlo.`
        : "Adjunto escrito en la terminal. Pulsa Enter para enviarlo.",
    });
  }, [show]);

  // Pasted images. Text wins: a copied cell that also carries a picture must paste as text.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onPaste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (!data || data.types.includes("text/plain")) return;
      const images = Array.from(data.files).filter(isImage);
      if (images.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      // Nothing is kept while there is no shell to point it at.
      if (!connectedRef.current) {
        show({ tone: "error", text: "La terminal no está conectada: no se pudo escribir el adjunto." });
        return;
      }
      void (async () => {
        const paths: string[] = [];
        let failure: string | null = null;
        try {
          for (const image of images.slice(0, MAX_ATTACHMENTS_AT_ONCE)) {
            paths.push(await uploadAttachment(terminalKey, image));
          }
        } catch (e) {
          failure = e instanceof Error ? e.message : "No se pudo guardar la imagen.";
        }
        // The images that were kept are still typed; the notice then names what went wrong.
        if (paths.length > 0) attachPaths(paths, true);
        if (failure) show({ tone: "error", text: failure });
      })();
    };
    container.addEventListener("paste", onPaste, true);
    return () => container.removeEventListener("paste", onPaste, true);
  }, [containerRef, terminalKey, attachPaths, show]);

  // Files dropped from the explorer (real paths, nothing is uploaded).
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return registerDropTarget(terminalKey, root, attachPaths);
  }, [terminalKey, attachPaths]);

  const pickFiles = useCallback(async () => {
    if (!IS_TAURI) return;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const chosen = await open({ multiple: true, title: "Adjuntar archivos" });
      if (!chosen) return;
      attachPaths(Array.isArray(chosen) ? chosen : [chosen]);
    } catch (e) {
      console.error("file picker failed", e);
      show({ tone: "error", text: "No se pudo abrir el selector de archivos." });
    }
  }, [attachPaths, show]);

  return { notice, dismissNotice: () => show(null), canPick: IS_TAURI, pickFiles, rootRef };
}
