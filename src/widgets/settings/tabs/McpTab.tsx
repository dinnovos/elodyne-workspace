import { useState } from "react";
import type { McpServer } from "../types";

interface Props {
  servers: McpServer[];
  onCreate: (data: { name: string; url: string; auth_env?: string; risk_level?: number }) => Promise<void>;
  onUpdate: (id: string, data: { name: string; url: string; auth_env?: string; risk_level?: number }) => Promise<void>;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => Promise<void>;
}

interface FormState {
  name: string;
  url: string;
  auth_env: string;
  risk_level: number;
}

const BLANK: FormState = { name: "", url: "", auth_env: "", risk_level: 1 };

export function McpTab({ servers, onCreate, onUpdate, onToggle, onDelete }: Props) {
  const [form, setForm] = useState<FormState>(BLANK);
  const [editId, setEditId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function startEdit(server: McpServer) {
    setEditId(server.id);
    setForm({
      name: server.name,
      url: server.url,
      auth_env: server.auth_env ?? "",
      risk_level: server.risk_level,
    });
    setFormError(null);
  }

  function cancelForm() {
    setEditId(null);
    setForm(BLANK);
    setFormError(null);
  }

  async function handleSubmit() {
    if (!form.name.trim() || !form.url.trim()) {
      setFormError("Nombre y URL son requeridos.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const payload = {
        name: form.name.trim(),
        url: form.url.trim(),
        auth_env: form.auth_env.trim() || undefined,
        risk_level: form.risk_level,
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

  async function handleDelete(id: string) {
    if (!confirm("¿Eliminar este servidor MCP?")) return;
    try {
      await onDelete(id);
    } catch (e) {
      alert(String(e));
    }
  }

  return (
    <div className="settings-section">
      <ul className="settings-mcp-list">
        {servers.map(server => (
          <li key={server.id} className={`settings-mcp-row ${!server.enabled ? "settings-mcp-row--disabled" : ""}`}>
            <div className="settings-mcp-info">
              <span className="settings-mcp-name">{server.name}</span>
              <span className="settings-mcp-url">{server.url}</span>
              {server.source === "yaml" && (
                <span className="settings-mcp-badge">YAML</span>
              )}
            </div>
            <div className="settings-mcp-actions">
              {server.source === "db" && (
                <>
                  <button
                    className={`settings-toggle-btn ${server.enabled ? "settings-toggle-btn--on" : ""}`}
                    onClick={() => onToggle(server.id, !server.enabled)}
                  >
                    {server.enabled ? "ON" : "OFF"}
                  </button>
                  <button
                    className="settings-icon-btn"
                    title="Editar"
                    onClick={() => startEdit(server)}
                  >
                    ✎
                  </button>
                  <button
                    className="settings-icon-btn settings-icon-btn--danger"
                    title="Eliminar"
                    onClick={() => handleDelete(server.id)}
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
        {servers.length === 0 && (
          <li className="settings-empty">Sin servidores MCP configurados.</li>
        )}
      </ul>

      <div className="settings-mcp-form">
        <h4 className="settings-form-title">
          {editId ? "Editar servidor MCP" : "Agregar servidor MCP"}
        </h4>

        <div className="settings-group">
          <label className="settings-label">Nombre</label>
          <input
            className="settings-input"
            value={form.name}
            onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            placeholder="playwright"
          />
        </div>

        <div className="settings-group">
          <label className="settings-label">URL</label>
          <input
            className="settings-input"
            value={form.url}
            onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
            placeholder="http://localhost:3000"
          />
        </div>

        <div className="settings-group">
          <label className="settings-label">
            Var. de entorno auth
            <span className="settings-hint">(opcional)</span>
          </label>
          <input
            className="settings-input"
            value={form.auth_env}
            onChange={e => setForm(f => ({ ...f, auth_env: e.target.value }))}
            placeholder="MCP_AUTH_TOKEN"
          />
        </div>

        <div className="settings-group">
          <label className="settings-label">
            Nivel de riesgo
            <span className="settings-hint">(0–2)</span>
          </label>
          <select
            className="settings-select settings-select--sm"
            value={form.risk_level}
            onChange={e => setForm(f => ({ ...f, risk_level: parseInt(e.target.value, 10) }))}
          >
            <option value={0}>0 — Auto</option>
            <option value={1}>1 — Aprobación por sesión</option>
            <option value={2}>2 — Siempre aprobar</option>
          </select>
        </div>

        {formError && <p className="settings-form-error">{formError}</p>}

        <div className="settings-form-actions">
          <button className="settings-save-btn" onClick={handleSubmit} disabled={busy}>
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
