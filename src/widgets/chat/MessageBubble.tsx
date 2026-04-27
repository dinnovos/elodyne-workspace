import { useState, useCallback } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message } from "./types";
import { createNode } from "../knowledge/api";
import type { NodeType } from "../knowledge/types";
import { showToast } from "../../hooks/toastStore";
import { useDesktopStore } from "../../canvas/layout/store";
import "./MessageBubble.css";

const NODE_TYPES: { value: NodeType; label: string }[] = [
  { value: "atomic",   label: "Átomo"         },
  { value: "concept",  label: "Concepto"       },
  { value: "research", label: "Investigación"  },
  { value: "project",  label: "Proyecto"       },
  { value: "moc",      label: "Mapa"           },
];

function suggestTitle(content: string): string {
  const clean = content.replace(/#{1,6}\s+/, "").replace(/[*`_]/g, "").trim();
  const first = clean.split("\n")[0].trim();
  if (first.length <= 65) return first;
  const cut = first.slice(0, 65);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 30 ? cut.slice(0, lastSpace) : cut) + "…";
}

interface Props {
  msg: Message;
}

export function MessageBubble({ msg }: Props) {
  const [formOpen,    setFormOpen]    = useState(false);
  const [title,       setTitle]       = useState("");
  const [nodeType,    setNodeType]    = useState<NodeType>("atomic");
  const [isSaving,    setIsSaving]    = useState(false);
  const [savedNodeId, setSavedNodeId] = useState<string | null>(null);

  const openForm = useCallback(() => {
    setTitle(suggestTitle(msg.content));
    setNodeType("atomic");
    setFormOpen(true);
  }, [msg.content]);

  const handleSave = useCallback(async () => {
    if (!title.trim()) return;
    setIsSaving(true);
    try {
      const node = await createNode({
        title:     title.trim(),
        content:   msg.content,
        node_type: nodeType,
        status:    "active",
      });
      setSavedNodeId(node.id);
      setFormOpen(false);
      showToast(`✓ Nodo creado · "${node.title}"`);
      window.dispatchEvent(new CustomEvent("kg:node-created", { detail: { id: node.id } }));
    } catch (err) {
      console.error("[MessageBubble] createNode:", err);
      showToast("Error al crear el nodo en Knowledge");
    } finally {
      setIsSaving(false);
    }
  }, [title, nodeType, msg.content]);

  const handleOpenNode = useCallback(() => {
    if (!savedNodeId) return;

    // Backup for when KG widget isn't mounted yet: store pending ID.
    try { sessionStorage.setItem("kg:pending-open", savedNodeId); } catch { /* ignore */ }

    // Find the KG widget on canvas and bring it to front.
    const { widgets, bringToFront, setMinimized } = useDesktopStore.getState();
    const kgWidget = widgets.find(w => w.type === "knowledge");
    if (kgWidget) {
      if (kgWidget.minimized) setMinimized(kgWidget.id, false);
      bringToFront(kgWidget.id);
    }

    // Dispatch navigation event — KG widget listener handles it if mounted.
    window.dispatchEvent(new CustomEvent("kg:open-node", { detail: { id: savedNodeId } }));
  }, [savedNodeId]);

  // ── User message — no actions
  if (msg.role === "user") {
    return <div className="chat-bubble">{msg.content}</div>;
  }

  // ── Assistant message
  return (
    <div className={`msg-wrap${formOpen ? " msg-wrap--form-open" : ""}`}>
      <div className="chat-assistant-body">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
      </div>

      <div className="msg-actions">
        {savedNodeId ? (
          <button className="msg-kg-badge" onClick={handleOpenNode} title="Ver en Knowledge">
            ✓ en KG ↗
          </button>
        ) : (
          <button
            className={`msg-kg-btn${formOpen ? " msg-kg-btn--open" : ""}`}
            onClick={formOpen ? () => setFormOpen(false) : openForm}
            title={formOpen ? "Cerrar" : "Guardar en Knowledge"}
          >
            🔖
          </button>
        )}
      </div>

      {formOpen && (
        <div className="msg-kg-form">
          <div className="msg-kg-form-label">💾 Guardar en Knowledge</div>
          <input
            className="msg-kg-input"
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder="Título del nodo…"
            autoFocus
            onKeyDown={e => {
              if (e.key === "Enter")  { e.preventDefault(); void handleSave(); }
              if (e.key === "Escape") setFormOpen(false);
            }}
          />
          <div className="msg-kg-form-row">
            <select
              className="msg-kg-select"
              value={nodeType}
              onChange={e => setNodeType(e.target.value as NodeType)}
            >
              {NODE_TYPES.map(t => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
            <div className="msg-kg-form-btns">
              <button className="msg-kg-cancel" onClick={() => setFormOpen(false)}>
                Cancelar
              </button>
              <button
                className="msg-kg-save"
                onClick={() => void handleSave()}
                disabled={!title.trim() || isSaving}
              >
                {isSaving ? <span className="msg-kg-spinner" /> : "Crear nodo →"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
