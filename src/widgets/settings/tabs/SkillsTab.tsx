import { useState } from "react";
import type { CustomSkillInput, SkillEntry } from "../types";

interface Props {
  skills: SkillEntry[];
  onToggle: (name: string, enabled: boolean) => void;
  onCreate: (data: CustomSkillInput) => Promise<void>;
  onUpdate: (name: string, data: CustomSkillInput) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
}

const BLANK: CustomSkillInput = {
  name: "",
  description: "",
  allowed_tools: [],
  risk_level: 0,
  domain: "general",
  auto_invoke: true,
  user_invocable: true,
  instructions: "",
};

export function SkillsTab({ skills, onToggle, onCreate, onUpdate, onDelete }: Props) {
  const [editName, setEditName] = useState<string | null>(null); // null = new, string = editing
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<CustomSkillInput>(BLANK);
  const [allowedToolsRaw, setAllowedToolsRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const builtin = skills.filter(s => s.kind === "builtin");
  const custom = skills.filter(s => s.kind === "custom");

  function startCreate() {
    setEditName(null);
    setForm(BLANK);
    setAllowedToolsRaw("");
    setFormError(null);
    setShowForm(true);
  }

  function startEdit(skill: SkillEntry) {
    setEditName(skill.name);
    setForm({
      name: skill.name,
      description: skill.description ?? "",
      allowed_tools: skill.allowed_tools ?? [],
      risk_level: skill.risk_level ?? 0,
      domain: skill.domain ?? "general",
      auto_invoke: skill.auto_invoke ?? true,
      user_invocable: skill.user_invocable ?? true,
      instructions: skill.instructions ?? "",
    });
    setAllowedToolsRaw((skill.allowed_tools ?? []).join(", "));
    setFormError(null);
    setShowForm(true);
  }

  function cancelForm() {
    setShowForm(false);
    setEditName(null);
    setForm(BLANK);
    setFormError(null);
  }

  async function handleSubmit() {
    if (!form.name.trim() || !form.description.trim()) {
      setFormError("Nombre y descripción son requeridos.");
      return;
    }
    setBusy(true);
    setFormError(null);
    const payload: CustomSkillInput = {
      ...form,
      name: form.name.trim(),
      description: form.description.trim(),
      allowed_tools: allowedToolsRaw
        .split(",")
        .map(s => s.trim())
        .filter(Boolean),
    };
    try {
      if (editName !== null) {
        await onUpdate(editName, payload);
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

  async function handleDelete(name: string) {
    if (!confirm(`¿Eliminar la skill "${name}"?`)) return;
    try {
      await onDelete(name);
    } catch (e) {
      alert(String(e));
    }
  }

  return (
    <div className="settings-section">
      {/* ── Builtin skills ── */}
      {builtin.length > 0 && (
        <>
          <p className="settings-section-label">Skills del sistema</p>
          <ul className="settings-skill-list">
            {builtin.map(skill => (
              <li key={skill.name} className="settings-skill-row">
                <span className="settings-skill-name">{skill.name}</span>
                <button
                  className={`settings-toggle-btn ${skill.enabled ? "settings-toggle-btn--on" : ""}`}
                  onClick={() => onToggle(skill.name, !skill.enabled)}
                >
                  {skill.enabled ? "ON" : "OFF"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* ── Custom skills ── */}
      <div className="settings-custom-header">
        <p className="settings-section-label">Skills personalizadas</p>
        <button className="settings-add-link" onClick={startCreate}>+ Nueva skill</button>
      </div>

      {custom.length > 0 ? (
        <ul className="settings-skill-list">
          {custom.map(skill => (
            <li key={skill.name} className={`settings-skill-row ${!skill.enabled ? "settings-skill-row--disabled" : ""}`}>
              <div className="settings-skill-info">
                <span className="settings-skill-name">{skill.name}</span>
                {skill.description && (
                  <span className="settings-skill-desc">{skill.description}</span>
                )}
              </div>
              <div className="settings-mcp-actions">
                <button
                  className={`settings-toggle-btn ${skill.enabled ? "settings-toggle-btn--on" : ""}`}
                  onClick={() => onToggle(skill.name, !skill.enabled)}
                >
                  {skill.enabled ? "ON" : "OFF"}
                </button>
                <button className="settings-icon-btn" title="Editar" onClick={() => startEdit(skill)}>✎</button>
                <button className="settings-icon-btn settings-icon-btn--danger" title="Eliminar" onClick={() => handleDelete(skill.name)}>✕</button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        !showForm && <p className="settings-empty">Sin skills personalizadas.</p>
      )}

      {/* ── Form ── */}
      {showForm && (
        <div className="settings-mcp-form">
          <h4 className="settings-form-title">
            {editName !== null ? `Editar skill: ${editName}` : "Nueva skill personalizada"}
          </h4>

          <div className="settings-group">
            <label className="settings-label">
              Nombre <span className="settings-hint">(kebab-case)</span>
            </label>
            <input
              className="settings-input"
              value={form.name}
              onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              placeholder="mi-skill"
              disabled={editName !== null}
            />
          </div>

          <div className="settings-group">
            <label className="settings-label">Descripción</label>
            <input
              className="settings-input"
              value={form.description}
              onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
              placeholder="Qué hace esta skill y cuándo usarla"
            />
          </div>

          <div className="settings-group">
            <label className="settings-label">
              Herramientas permitidas <span className="settings-hint">(separadas por coma)</span>
            </label>
            <input
              className="settings-input"
              value={allowedToolsRaw}
              onChange={e => setAllowedToolsRaw(e.target.value)}
              placeholder="web_search, remember"
            />
          </div>

          <div className="settings-group">
            <label className="settings-label">Dominio</label>
            <input
              className="settings-input settings-input--sm"
              value={form.domain}
              onChange={e => setForm(f => ({ ...f, domain: e.target.value }))}
              placeholder="general"
            />
          </div>

          <div className="settings-group">
            <label className="settings-label">Nivel de riesgo <span className="settings-hint">(0–4)</span></label>
            <select
              className="settings-select settings-select--sm"
              value={form.risk_level}
              onChange={e => setForm(f => ({ ...f, risk_level: parseInt(e.target.value, 10) }))}
            >
              {[0, 1, 2, 3, 4].map(n => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>

          <div className="settings-toggles-row">
            <label className="settings-checkbox-label">
              <input
                type="checkbox"
                checked={form.auto_invoke}
                onChange={e => setForm(f => ({ ...f, auto_invoke: e.target.checked }))}
              />
              Auto-invocar
            </label>
            <label className="settings-checkbox-label">
              <input
                type="checkbox"
                checked={form.user_invocable}
                onChange={e => setForm(f => ({ ...f, user_invocable: e.target.checked }))}
              />
              Invocable por usuario
            </label>
          </div>

          <div className="settings-group">
            <label className="settings-label">Instrucciones (Markdown)</label>
            <textarea
              className="settings-textarea"
              value={form.instructions}
              onChange={e => setForm(f => ({ ...f, instructions: e.target.value }))}
              placeholder="## Instrucciones&#10;&#10;1. Paso uno&#10;2. Paso dos"
              rows={6}
            />
          </div>

          {formError && <p className="settings-form-error">{formError}</p>}

          <div className="settings-form-actions">
            <button className="settings-save-btn" onClick={handleSubmit} disabled={busy}>
              {busy ? "Guardando…" : editName !== null ? "Actualizar" : "Crear skill"}
            </button>
            <button className="settings-cancel-btn" onClick={cancelForm}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}
