import { useState } from "react";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
async function pickFolder(): Promise<string | null> {
  if (!IS_TAURI) return window.prompt("Ruta del directorio:");
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, multiple: false });
  return typeof selected === "string" ? selected : null;
}
import type { WorkspacePath } from "../types";

interface Props {
  paths: WorkspacePath[];
  onCreate: (data: { path: string; description?: string }) => Promise<void>;
  onUpdate: (id: string, data: { path: string; description?: string }) => Promise<void>;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => Promise<void>;
}

interface FormState {
  path: string;
  description: string;
}

const BLANK: FormState = { path: "", description: "" };

export function WorkspaceTab({ paths, onCreate, onUpdate, onToggle, onDelete }: Props) {
  const [form, setForm] = useState<FormState>(BLANK);
  const [editId, setEditId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function pickDirectory() {
    const selected = await pickFolder();
    if (selected?.trim()) {
      setForm(f => ({ ...f, path: selected.trim() }));
    }
  }

  function startEdit(wp: WorkspacePath) {
    setEditId(wp.id);
    setForm({ path: wp.path, description: wp.description ?? "" });
    setFormError(null);
  }

  function cancelForm() {
    setEditId(null);
    setForm(BLANK);
    setFormError(null);
  }

  async function handleSubmit() {
    if (!form.path.trim()) {
      setFormError("La ruta es requerida.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const payload = {
        path: form.path.trim(),
        description: form.description.trim() || undefined,
      };
      if (editId) {
        await onUpdate(editId, payload);
      } else {
        await onCreate(payload);
      }
      cancelForm();
    } catch (e) {
      setFormError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(wp: WorkspacePath) {
    if (!confirm(`¿Eliminar "${wp.path}"?`)) return;
    try {
      await onDelete(wp.id);
    } catch (e) {
      alert(String(e));
    }
  }

  return (
    <div className="settings-section">
      <p className="settings-section-hint">
        Directorios del sistema autorizados para las tools de archivos. Cada ruta
        actúa como sandbox — el agente no puede acceder fuera de los directorios
        habilitados.
      </p>

      <ul className="settings-mcp-list">
        {paths.map(wp => (
          <li
            key={wp.id}
            className={`settings-mcp-row ${!wp.enabled ? "settings-mcp-row--disabled" : ""}`}
          >
            <div className="settings-mcp-info">
              <span className="settings-mcp-name settings-workspace-path">{wp.path}</span>
              {wp.description && (
                <span className="settings-mcp-url">{wp.description}</span>
              )}
            </div>
            <div className="settings-mcp-actions">
              <button
                className={`settings-toggle-btn ${wp.enabled ? "settings-toggle-btn--on" : ""}`}
                onClick={() => onToggle(wp.id, !wp.enabled)}
              >
                {wp.enabled ? "ON" : "OFF"}
              </button>
              <button
                className="settings-icon-btn"
                title="Editar"
                onClick={() => startEdit(wp)}
              >
                ✎
              </button>
              <button
                className="settings-icon-btn settings-icon-btn--danger"
                title="Eliminar"
                onClick={() => void handleDelete(wp)}
              >
                ✕
              </button>
            </div>
          </li>
        ))}
        {paths.length === 0 && (
          <li className="settings-empty">
            Sin rutas configuradas. Agrega al menos una para habilitar las tools de archivos.
          </li>
        )}
      </ul>

      <div className="settings-mcp-form">
        <h4 className="settings-form-title">
          {editId ? "Editar ruta" : "Agregar ruta de trabajo"}
        </h4>

        <div className="settings-group">
          <label className="settings-label">Ruta del directorio</label>
          <div className="settings-path-row">
            <input
              className="settings-input settings-input--path"
              value={form.path}
              onChange={e => setForm(f => ({ ...f, path: e.target.value }))}
              onKeyDown={e => { if (e.key === "Enter") void handleSubmit(); }}
              placeholder="D:\proyectos\mi-proyecto"
            />
            <button
              type="button"
              className="settings-browse-btn"
              onClick={() => void pickDirectory()}
              title="Explorar directorio"
            >
              📁
            </button>
          </div>
        </div>

        <div className="settings-group">
          <label className="settings-label">
            Descripción
            <span className="settings-hint">(opcional)</span>
          </label>
          <input
            className="settings-input"
            value={form.description}
            onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            onKeyDown={e => { if (e.key === "Enter") void handleSubmit(); }}
            placeholder="Proyecto principal de la aplicación"
          />
        </div>

        {formError && <p className="settings-form-error">{formError}</p>}

        <div className="settings-form-actions">
          <button
            className="settings-save-btn"
            onClick={() => void handleSubmit()}
            disabled={busy}
          >
            {busy ? "Guardando…" : editId ? "Actualizar" : "Agregar"}
          </button>
          {editId && (
            <button className="settings-cancel-btn" onClick={cancelForm}>
              Cancelar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
