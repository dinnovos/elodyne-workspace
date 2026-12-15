// "Añadir carpeta": adds a documents folder to the project from the explorer. The desktop app opens the system's
// folder picker; a browser has none, so the path is typed. The server decides whether the folder is acceptable.

import { useId, useState } from "react";
import { FolderPlus } from "lucide-react";
import { CAN_PICK_FOLDER, pickFolder } from "../../lib/pickFolder";
import { addDocumentsFolder } from "../sources/api";
import { errorText } from "../sources/useSourceIntake";

export function AddFolder({ projectId, onAdded }: { projectId: string; onAdded: () => void }) {
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  const add = async (folder: string) => {
    setBusy(true);
    setError(null);
    try {
      await addDocumentsFolder(projectId, folder);
      setPath("");
      setTyping(false);
      onAdded();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const onClick = async () => {
    if (!CAN_PICK_FOLDER) {
      setTyping(t => !t);
      return;
    }
    const picked = await pickFolder();
    if (picked) await add(picked);
  };

  return (
    <>
      <button type="button" className="ft-refresh" aria-label="Añadir carpeta de documentos" title="Añadir carpeta de documentos"
        aria-expanded={CAN_PICK_FOLDER ? undefined : typing} disabled={busy} onClick={() => void onClick()}>
        <FolderPlus size={13} aria-hidden="true" />
      </button>
      {typing && (
        <form className="ft-add" onSubmit={e => { e.preventDefault(); if (path.trim()) void add(path.trim()); }}>
          <label className="ft-hint" htmlFor={inputId}>Ruta de la carpeta</label>
          <input id={inputId} className="ft-add-input" value={path} onChange={e => setPath(e.target.value)} autoFocus />
          <button type="submit" className="cv-btn cv-btn-small" disabled={busy || !path.trim()}>Añadir</button>
        </form>
      )}
      {error && <p className="cv-error ft-add-error" role="alert">{error}</p>}
    </>
  );
}
