import { createPortal } from "react-dom";
import type { DragState } from "./useTerminal";

interface Props {
  drag: DragState;
}

// First line of text, capped at 48 chars
function preview(text: string): string {
  const first = text.split("\n")[0].trim();
  return first.length > 48 ? first.slice(0, 48) + "…" : first;
}

export function DragGhost({ drag }: Props) {
  if (!drag.active) return null;

  const style: React.CSSProperties = {
    position:      "fixed",
    left:          drag.x + 16,
    top:           drag.y - 12,
    pointerEvents: "none",
    zIndex:        99999,
  };

  return createPortal(
    <>
      {/* Fullscreen cursor override while dragging */}
      <div className="drag-ghost-cursor-lock" />

      {/* Ghost card following the cursor */}
      <div className="drag-ghost-card" style={style}>
        <span className="drag-ghost-icon">📌</span>
        <span className="drag-ghost-text">{preview(drag.text)}</span>
      </div>
    </>,
    document.body,
  );
}
