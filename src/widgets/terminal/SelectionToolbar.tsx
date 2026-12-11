import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiPost } from "../../lib/api/client";
import { useDesktopStore } from "../../canvas/layout/store";
import { StickyNote } from "lucide-react";
import { ICON_PX, KindIcon } from "./kindIcons";
import { SAVE_KINDS, SAVE_LABEL, type SaveKind } from "./transcriptApi";
import type { SelectionAnchor } from "./useTerminal";
import "../semantic-colors.css";

interface Props {
  text: string;
  anchor: SelectionAnchor;
  /** The project of the terminal the text came from (not the desktop's: a terminal opened from "Proyectos" has its own). */
  projectId: string | null;
  /** The Claude Code conversation running in this terminal, when it is known: what is saved is tied to it. */
  session?: string | null;
  /** The message of that conversation the selection starts in, when it is known: it is kept so the item can go back to it. */
  seq?: number | null;
  onDismiss: () => void;
}

type Action = SaveKind | null;

interface QuickFormProps {
  label: string;
  defaultTitle: string;
  onConfirm: (title: string) => Promise<void>;
  onCancel: () => void;
}

// Conservative estimates for overflow clamping without needing to measure the
// element first (avoids the visibility:hidden flicker pattern).
const TOOLBAR_MIN_W  = 700;
const TOOLBAR_MAX_H  = 44;
const EDGE_MARGIN    = 8;
const GAP_ABOVE      = 6; // px gap between toolbar bottom edge and mouseup point

function computeStyle(anchorX: number, anchorY: number): React.CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = anchorX;
  let top  = anchorY - GAP_ABOVE;
  let transformY = "-100%"; // default: render above anchor

  // Flip below the anchor if the toolbar would exceed the top edge
  if (top - TOOLBAR_MAX_H < EDGE_MARGIN) {
    top        = anchorY + GAP_ABOVE;
    transformY = "0%";
  }

  // Clamp horizontally so the toolbar stays inside the viewport
  // A window narrower than the toolbar wraps its buttons (see .sel-toolbar-buttons), so it is never wider than the window.
  const halfW = Math.min(TOOLBAR_MIN_W, vw - 2 * EDGE_MARGIN) / 2;
  if (left - halfW < EDGE_MARGIN)      left = halfW + EDGE_MARGIN;
  if (left + halfW > vw - EDGE_MARGIN) left = vw - EDGE_MARGIN - halfW;

  // Safety clamp: don't let it go off the bottom
  if (top > vh - EDGE_MARGIN) top = vh - EDGE_MARGIN;

  return {
    position:  "fixed",
    left,
    top,
    transform: `translate(-50%, ${transformY})`,
    zIndex:    9999,
  };
}

function QuickForm({ label, defaultTitle, onConfirm, onCancel }: QuickFormProps) {
  const [title, setTitle]   = useState(defaultTitle);
  const [saving, setSaving] = useState(false);
  const inputRef            = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleConfirm = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await onConfirm(title.trim());
    } finally {
      setSaving(false);
    }
  };

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter")  void handleConfirm();
    if (e.key === "Escape") onCancel();
  };

  return (
    <div className="sel-toolbar-form">
      <div className="sel-toolbar-form-label">{label}</div>
      <input
        ref={inputRef}
        className="sel-toolbar-form-input"
        value={title}
        onChange={e => setTitle(e.target.value)}
        onKeyDown={handleKey}
        disabled={saving}
      />
      <div className="sel-toolbar-form-actions">
        <button
          className="sel-toolbar-form-btn sel-toolbar-form-btn--cancel"
          onClick={onCancel}
          disabled={saving}
        >
          Cancelar
        </button>
        <button
          className="sel-toolbar-form-btn sel-toolbar-form-btn--confirm"
          onClick={() => void handleConfirm()}
          disabled={saving || !title.trim()}
        >
          {saving ? "…" : "Guardar"}
        </button>
      </div>
    </div>
  );
}

export function SelectionToolbar({ text, anchor, projectId, session, seq, onDismiss }: Props) {
  const [action, setAction]     = useState<Action>(null);
  const [toast, setToast]       = useState<string | null>(null);
  const rootRef                 = useRef<HTMLDivElement>(null);
  const toastTimerRef           = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addWidget               = useDesktopStore(s => s.addWidget);

  // M3 — cancel toast timer on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Dismiss on outside click
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => document.removeEventListener("pointerdown", onPointerDown, { capture: true });
  }, [onDismiss]);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
      onDismiss();
    }, 1800);
  };

  // ── Note action ────────────────────────────────────────────────────────────
  const handleNote = () => {
    addWidget("note", [anchor.x - 140, anchor.y + 20], [280, 200], { content: text });
    onDismiss();
  };

  // ── Save in the project memory, as the kind the person picked ────────────────────────────────────
  const save = async (kind: SaveKind, title: string) => {
    try {
      await apiPost("/api/v1/entities", {
        kind, title, content: text,
        ...(projectId ? { project_id: projectId } : {}),
        // A conversation belongs to a project: without one the save stays loose.
        ...(projectId && session ? { session } : {}),
        ...(projectId && session && seq != null ? { seq } : {}),
      });
      showToast(`Guardado como ${SAVE_LABEL[kind].toLowerCase()} ✓`);
    } catch (e) {
      console.error("saving the selection failed", e);
      showToast("Error al guardar");
    }
  };

  // Default title: first non-empty line, capped at 60 chars
  const defaultTitle = text.split("\n").find(l => l.trim()) ?? text.slice(0, 60);

  const style = computeStyle(anchor.x, anchor.y);

  // Render via portal to document.body so that position:fixed is relative to
  // the viewport, not the canvas world layer (which has a CSS transform for
  // pan/zoom and would otherwise shift all fixed-positioned children).
  return createPortal(
    <div ref={rootRef} className="cv-root sel-toolbar-root" style={style}>
      {toast ? (
        <div className="sel-toolbar-toast">{toast}</div>
      ) : action ? (
        <QuickForm
          label={`Título de ${SAVE_LABEL[action].toLowerCase()}`}
          defaultTitle={defaultTitle.slice(0, 60)}
          onConfirm={title => save(action, title)}
          onCancel={() => setAction(null)}
        />
      ) : (
        <div className="sel-toolbar-buttons">
          <button className="sel-toolbar-btn" onClick={handleNote} title="Crear nota en el canvas">
            <StickyNote size={ICON_PX} aria-hidden="true" /> Nota
          </button>
          <span className="sel-toolbar-sep" aria-hidden="true" />
          {SAVE_KINDS.map(kind => (
            <button
              key={kind} className="sel-toolbar-btn" onClick={() => setAction(kind)}
              title={`Guardar como ${SAVE_LABEL[kind].toLowerCase()} en Elodyne`}
            >
              <KindIcon kind={kind} /> {SAVE_LABEL[kind]}
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}
