import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { apiGet, apiPost } from "../lib/api/client";
import { setupProjectAgents } from "../lib/api/projectSetup";
import { showToast } from "../hooks/toastStore";
import { CAN_PICK_FOLDER, pickFolder } from "../lib/pickFolder";
import type { Project } from "../lib/types/project";
import type { CreateProjectInput } from "../lib/hooks/useProjects";
import "./NewProjectDialog.css";

interface ClaudeStatus { connected: boolean }

interface Props {
  /** Creates the project; resolves to it, or `undefined` when the server refused. */
  onCreate: (input: CreateProjectInput) => Promise<Project | undefined>;
  /** Called once the project exists, so the caller can open its desktop. */
  onCreated: (project: Project) => void;
  onClose: () => void;
}

/** The server's reason, in the user's words when we know it. */
function createErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const taken = msg.match(/already belongs to project '(.+)'/);
  if (taken) return `Esa carpeta ya es del proyecto «${taken[1]}». Ábrelo desde el menú +.`;
  return msg || "Error al crear el proyecto";
}

/** Last folder name of a path, used as the default project name. */
function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/**
 * The smallest way to start a project: a name and a folder. Opening the project's folder is
 * the whole idea, so the name is filled in from it.
 */
export function NewProjectDialog({ onCreate, onCreated, onClose }: Props) {
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Claude Code is connected once for the whole machine; ask only while it is not.
  const [claudeConnected, setClaudeConnected] = useState<boolean | null>(null);
  const [connectClaude, setConnectClaude] = useState(true);

  useEffect(() => {
    apiGet<ClaudeStatus>("/api/v1/claude/status")
      .then(s => setClaudeConnected(s.connected))
      .catch(() => setClaudeConnected(true)); // unknown: do not offer a write we cannot explain
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  function changePath(next: string) {
    setPath(next);
    if (!nameTouched) setName(folderName(next));
  }

  async function browse() {
    const picked = await pickFolder();
    if (picked) changePath(picked);
  }

  async function submit() {
    const cleanName = name.trim();
    const cleanPath = path.trim();
    if (cleanName.length < 2 || busy) return;
    setBusy(true);
    setError("");
    try {
      const project = await onCreate({ name: cleanName, ...(cleanPath ? { path: cleanPath } : {}) });
      if (!project) {
        setError("No se pudo crear el proyecto. Revisa que la carpeta exista.");
        return;
      }
      // The project exists from here on; what follows must not undo it.
      if (claudeConnected === false && connectClaude) {
        try { await apiPost("/api/v1/claude/connect", {}); }
        catch { showToast("No pude conectar Claude Code. Puedes intentarlo desde el estado de Claude."); }
      }
      if (cleanPath) {
        try { await setupProjectAgents(project.id); }
        catch { showToast("El proyecto se creó, pero no pude instalar la integración con Claude Code en su carpeta."); }
      }
      onCreated(project);
      onClose();
    } catch (e) {
      setError(createErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="npd-backdrop" onMouseDown={() => { if (!busy) onClose(); }}>
      <div className="npd-panel" onMouseDown={e => e.stopPropagation()}>
        <p className="npd-title">Nuevo proyecto</p>

        <label className="npd-label" htmlFor="npd-path">Carpeta del proyecto</label>
        <div className="npd-row">
          <input
            id="npd-path"
            className="npd-input"
            value={path}
            placeholder="D:\proyectos\mi-proyecto"
            onChange={e => changePath(e.target.value)}
            disabled={busy}
            autoFocus
          />
          {CAN_PICK_FOLDER && (
            <button className="npd-btn npd-btn--ghost" onClick={() => void browse()} disabled={busy}>
              Examinar…
            </button>
          )}
        </div>

        <label className="npd-label" htmlFor="npd-name">Nombre</label>
        <input
          id="npd-name"
          className="npd-input"
          value={name}
          placeholder="Mi proyecto"
          onChange={e => { setName(e.target.value); setNameTouched(true); }}
          onKeyDown={e => { if (e.key === "Enter") void submit(); }}
          disabled={busy}
        />

        {claudeConnected === false && (
          <label className="npd-check">
            <input
              type="checkbox"
              checked={connectClaude}
              onChange={e => setConnectClaude(e.target.checked)}
              disabled={busy}
            />
            <span>
              Conectar Claude Code a Elodyne. Escribe en tu configuración de Claude
              (<code>~/.claude.json</code>) y, en la carpeta del proyecto, en
              <code> .claude/settings.local.json</code>.
            </span>
          </label>
        )}

        {error && <p className="npd-error">{error}</p>}

        <div className="npd-actions">
          <button className="npd-btn npd-btn--ghost" onClick={onClose} disabled={busy}>Cancelar</button>
          <button
            className="npd-btn npd-btn--primary"
            onClick={() => void submit()}
            disabled={busy || name.trim().length < 2}
          >
            {busy ? "Creando…" : "Crear proyecto"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
