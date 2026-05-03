import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiGet, apiPost } from "../../lib/api/client";
import { useDesktopStore } from "../../canvas/layout/store";
import type { SelectionAnchor } from "./useTerminal";

interface Props {
  text: string;
  anchor: SelectionAnchor;
  onDismiss: () => void;
}

type Action = "knowledge" | "task" | null;

interface QuickFormProps {
  label: string;
  defaultTitle: string;
  onConfirm: (title: string) => Promise<void>;
  onCancel: () => void;
}

// Conservative estimates for overflow clamping without needing to measure the
// element first (avoids the visibility:hidden flicker pattern).
const TOOLBAR_MIN_W  = 240;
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
  const halfW = TOOLBAR_MIN_W / 2;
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

export function SelectionToolbar({ text, anchor, onDismiss }: Props) {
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

  // ── Knowledge action ───────────────────────────────────────────────────────
  const saveKnowledge = async (title: string) => {
    try {
      await apiPost("/api/v1/knowledge/nodes", { title, content: text });
      showToast("Guardado en Knowledge ✓");
    } catch (e) {
      console.error("knowledge save failed", e);
      showToast("Error al guardar");
    }
  };

  // ── Kanban action ──────────────────────────────────────────────────────────
  const saveTask = async (title: string) => {
    try {
      const res = await apiGet<{ groups: Array<{ id: string }> }>("/api/v1/task-groups");
      const groups = res?.groups;
      if (!Array.isArray(groups)) throw new Error("respuesta inesperada del servidor");

      const groupId = groups.length > 0
        ? groups[0].id
        : (await apiPost<{ id: string }>("/api/v1/task-groups", { title: "Tareas" })).id;

      await apiPost(`/api/v1/task-groups/${groupId}/tasks`, { title, description: text });
      showToast("Tarea creada en Kanban ✓");
    } catch (e) {
      console.error("task create failed", e);
      showToast("Error al crear tarea: " + (e instanceof Error ? e.message : String(e)));
    }
  };

  // Default title: first non-empty line, capped at 60 chars
  const defaultTitle = text.split("\n").find(l => l.trim()) ?? text.slice(0, 60);

  const style = computeStyle(anchor.x, anchor.y);

  // Render via portal to document.body so that position:fixed is relative to
  // the viewport, not the canvas world layer (which has a CSS transform for
  // pan/zoom and would otherwise shift all fixed-positioned children).
  return createPortal(
    <div ref={rootRef} className="sel-toolbar-root" style={style}>
      {toast ? (
        <div className="sel-toolbar-toast">{toast}</div>
      ) : action === "knowledge" ? (
        <QuickForm
          label="Título para Knowledge"
          defaultTitle={defaultTitle.slice(0, 60)}
          onConfirm={saveKnowledge}
          onCancel={() => setAction(null)}
        />
      ) : action === "task" ? (
        <QuickForm
          label="Título de la tarea"
          defaultTitle={defaultTitle.slice(0, 60)}
          onConfirm={saveTask}
          onCancel={() => setAction(null)}
        />
      ) : (
        <div className="sel-toolbar-buttons">
          <button className="sel-toolbar-btn" onClick={handleNote} title="Crear nota en el canvas">
            <span>📌</span> Nota
          </button>
          <button className="sel-toolbar-btn" onClick={() => setAction("knowledge")} title="Guardar en Knowledge">
            <span>🧠</span> Knowledge
          </button>
          <button className="sel-toolbar-btn" onClick={() => setAction("task")} title="Crear tarea en Kanban">
            <span>✅</span> Tarea
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
