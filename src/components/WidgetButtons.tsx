import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal }       from "react-dom";
import { useClickOutside }    from "../hooks/useClickOutside";
import { useWidgetLauncher }  from "./useWidgetLauncher";
import { visibleButtons }     from "./widgetBarFit";
import "./WidgetButtons.css";

/** Gap kept between the "⋯" button and the menu it opens upward. */
const MENU_GAP_PX = 8;
/** Room the overflow menu needs to the right of its anchor before it opens to the left. */
const MENU_WIDTH_PX = 190;

/** Tooltip of a launcher button: the widget's name and what a click will do. */
export function buttonTitle(label: string, open: number, singleton: boolean, isBackground: boolean): string {
  if (isBackground) return `${label} · ya es el widget de fondo en este escritorio`;
  if (open === 0) return label;
  if (singleton) return `${label} · abierto, un clic va a él`;
  return `${label} · ${open} abierto${open === 1 ? "" : "s"}, un clic abre otro`;
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

interface MenuAnchor { bottom: number; left: number }

/**
 * One button per widget that belongs on the desktop that is showing, so a widget is one click
 * away. Icons only: the name is the tooltip. What does not fit goes behind "⋯".
 */
export function WidgetButtons() {
  const { launch, offered, openCounts, backgroundType } = useWidgetLauncher();
  const viewportWidth = useViewportWidth();
  const shown  = visibleButtons(offered.length, viewportWidth);
  const direct = offered.slice(0, shown);
  const hidden = offered.slice(shown);

  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Both count as "inside", so pressing "⋯" again closes the menu instead of reopening it.
  const insideRefs = useRef([moreRef, menuRef]).current;
  const menuOpen = anchor !== null && hidden.length > 0;
  const closeMenu = useCallback(() => setAnchor(null), []);
  useClickOutside(insideRefs, closeMenu, menuOpen);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAnchor(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  function toggleMenu() {
    const rect = moreRef.current?.getBoundingClientRect();
    if (!rect || menuOpen) { setAnchor(null); return; }
    setAnchor({
      bottom: window.innerHeight - rect.top + MENU_GAP_PX,
      left: Math.max(MENU_GAP_PX, Math.min(rect.left, window.innerWidth - MENU_WIDTH_PX)),
    });
  }

  if (offered.length === 0) return null;

  return (
    <div className="wb" role="toolbar" aria-label="Widgets">
      {direct.map(def => {
        const open = openCounts.get(def.type) ?? 0;
        const isBackground = backgroundType === def.type;
        return (
          <button
            key={def.type}
            type="button"
            className={`quickbar-btn wb-btn${open > 0 ? " wb-btn--open" : ""}`}
            title={buttonTitle(def.label, open, !!def.singleton, isBackground)}
            aria-label={def.label}
            disabled={isBackground}
            onClick={() => launch(def.type)}
          >
            <span className="wb-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: def.icon }} />
          </button>
        );
      })}

      {hidden.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          className={`quickbar-btn wb-btn wb-more${menuOpen ? " quickbar-btn--active" : ""}`}
          title="Más widgets"
          aria-label="Más widgets"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={toggleMenu}
        >
          <span aria-hidden="true">⋯</span>
        </button>
      )}

      {menuOpen && anchor && createPortal(
        <div ref={menuRef} className="ct-context-menu" role="menu" style={{ bottom: anchor.bottom, left: anchor.left }}>
          {hidden.map(def => {
            const open = openCounts.get(def.type) ?? 0;
            const isBackground = backgroundType === def.type;
            return (
              <button
                key={def.type}
                type="button"
                role="menuitem"
                className="ct-menu-item"
                title={buttonTitle(def.label, open, !!def.singleton, isBackground)}
                disabled={isBackground}
                onClick={() => { launch(def.type); closeMenu(); }}
              >
                <span className="wb-menu-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: def.icon }} />
                {def.label}
                {open > 0 && <span className="wb-menu-open" aria-label="abierto" />}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
