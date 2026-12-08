// The card that follows the pointer while a saved item is dragged toward the terminal. The hook
// moves it directly (see `useEntityDrag`); this only draws it and says whether letting go would work.

import { createPortal } from "react-dom";
import { kindColor, kindLabel } from "../history/format";
import { KindIcon } from "./kindIcons";
import type { EntityDragState } from "./useEntityDrag";

export function EntityDragGhost({ drag, ghostRef }: { drag: EntityDragState | null; ghostRef: (element: HTMLElement | null) => void }) {
  if (!drag) return null;
  return createPortal(
    <div ref={ghostRef} className={`cv-root rt-ghost${drag.over ? " rt-ghost-over" : ""}`} aria-hidden="true"
      style={{ color: kindColor(drag.entity.kind) }}>
      <KindIcon kind={drag.entity.kind} />
      <span className="rt-ghost-kind">{kindLabel(drag.entity.kind, drag.entity.subtype)}</span>
      <span className="rt-ghost-title">{drag.entity.title}</span>
    </div>,
    document.body,
  );
}
