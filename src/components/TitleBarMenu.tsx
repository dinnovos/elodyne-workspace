import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EllipsisVertical, RefreshCw } from "lucide-react";
import { useClickOutside } from "../hooks/useClickOutside";
import { runUpdateCheck } from "../hooks/appUpdateFlow";
import { showToast } from "../hooks/toastStore";

/** Space between the button and the menu under it. */
const MENU_GAP_PX = 6;
/** Width the menu needs, to keep it inside the window when the button sits near the right edge. */
const MENU_WIDTH_PX = 210;

interface MenuAnchor { top: number; left: number }

interface TitleBarMenuProps {
  /** The app's version, to tell the person they are up to date; `null` while it is read. */
  version: string | null;
}

/**
 * The app's own menu, next to its name in the title bar. For now one action: look for a newer
 * version on demand, which the scheduled check cannot do (it only runs a few times a day).
 */
export function TitleBarMenu({ version }: TitleBarMenuProps) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Both count as "inside", so pressing the button again closes the menu instead of reopening it.
  const insideRefs = useRef([buttonRef, menuRef]).current;
  const open = anchor !== null;
  const close = useCallback(() => setAnchor(null), []);
  useClickOutside(insideRefs, close, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAnchor(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  function toggle() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect || open) { setAnchor(null); return; }
    setAnchor({
      top: rect.bottom + MENU_GAP_PX,
      left: Math.max(MENU_GAP_PX, Math.min(rect.left, window.innerWidth - MENU_WIDTH_PX)),
    });
  }

  async function checkNow() {
    close();
    showToast("Buscando actualizaciones…");
    const result = await runUpdateCheck({ manual: true });
    if (result.outcome === "up-to-date") {
      showToast(version ? `Ya tienes la última versión (${version}).` : "Ya tienes la última versión.");
    } else if (result.outcome === "busy") {
      showToast("Hay otro aviso o una actualización en curso. Inténtalo de nuevo en un momento.");
    } else if (result.outcome === "failed") {
      showToast(`No se pudo buscar actualizaciones: ${result.reason}`);
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`app-titlebar-menu-btn${open ? " app-titlebar-menu-btn--active" : ""}`}
        title="Menú de Elodyne"
        aria-label="Menú de Elodyne"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        <EllipsisVertical aria-hidden="true" size={14} />
      </button>

      {open && anchor && createPortal(
        <div
          ref={menuRef}
          className="ct-context-menu app-titlebar-menu"
          role="menu"
          style={{ top: anchor.top, left: anchor.left }}
        >
          <button type="button" role="menuitem" className="ct-menu-item" onClick={() => { void checkNow(); }}>
            <RefreshCw aria-hidden="true" size={14} />
            Buscar actualizaciones
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}
