// The small pieces around the drop zone that the Sources widget and the documents tab share: the
// folder and kind pickers, the prompt for a documents folder, and the result of a batch.

import { useState } from "react";
import { FolderPath } from "../../components/FolderPath";
import { CAN_PICK_FOLDER, pickFolder } from "../../lib/pickFolder";
import type { ProjectRoot } from "../../lib/types/project";
import { kindLabel } from "../history/format";
import type { DocumentFolders } from "./useDocumentFolders";
import { errorText, type UploadResult } from "./useSourceIntake";
import "../conversations/ConversationsWidget.css";
import "./SourcesWidget.css";

/** What a file can be saved as, and the word for each (`kindLabel` knows them). */
const SUBTYPES = ["meeting", "email", "document"] as const;
export const DEFAULT_SUBTYPE = "meeting";

/** Which folder the copies go to (a choice only when there are several) and what they are saved as. */
export function IntakeOptions({ roots, root, onRoot, subtype, onSubtype }: {
  roots: ProjectRoot[]; root: ProjectRoot; onRoot: (id: string) => void; subtype: string; onSubtype: (subtype: string) => void;
}) {
  return (
    <>
    <div className="sw-options">
      {roots.length > 1 ? (
        <label className="sw-field">
          <span className="sw-label">Carpeta</span>
          <select className="sw-input" value={root.id} onChange={e => onRoot(e.target.value)}>
            {roots.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
      ) : (
        <span className="cv-muted sw-folder-name">Carpeta: {root.label}</span>
      )}
      <label className="sw-field">
        <span className="sw-label">Tipo</span>
        <select className="sw-input" value={subtype} onChange={e => onSubtype(e.target.value)}>
          {SUBTYPES.map(s => <option key={s} value={s}>{kindLabel("source", s)}</option>)}
        </select>
      </label>
    </div>
    <FolderPath path={root.path} />
    </>
  );
}

/** Asks for the project's first documents folder: picked in the desktop app, typed in a browser. */
export function FolderPrompt({ folders }: { folders: DocumentFolders }) {
  const [folderPath, setFolderPath] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);

  const addFolder = async (path: string) => {
    setFolderError(null);
    try {
      await folders.add(path);
      setFolderPath("");
    } catch (e) {
      setFolderError(errorText(e));
    }
  };
  const chooseFolder = async () => {
    const path = await pickFolder();
    if (path) await addFolder(path);
  };

  return (
    <section className="sw-folder-empty" aria-label="Carpeta de documentos">
      <p className="cv-muted">
        Este proyecto no tiene una carpeta de documentos. Las fuentes se copian en una carpeta aparte de la del código:
        elige o escribe una (por ejemplo, la de las reuniones).
      </p>
      {CAN_PICK_FOLDER ? (
        <button type="button" className="cv-btn cv-btn-primary" onClick={() => void chooseFolder()}>Elegir carpeta…</button>
      ) : (
        <form className="sw-folder-form" onSubmit={e => { e.preventDefault(); if (folderPath.trim()) void addFolder(folderPath.trim()); }}>
          <label className="sw-label" htmlFor="sw-folder-path">Ruta de la carpeta</label>
          <input id="sw-folder-path" className="sw-input" value={folderPath} onChange={e => setFolderPath(e.target.value)} />
          <button type="submit" className="cv-btn cv-btn-primary" disabled={!folderPath.trim()}>Añadir carpeta</button>
        </form>
      )}
      {folderError && <p className="cv-error" role="alert">{folderError}</p>}
    </section>
  );
}

/** What a batch did: how many were saved and, for each that was not, why. `saved`: the words for the count. */
export function IntakeResults({ results, saved, onClose }: {
  results: UploadResult[]; saved: (count: number) => string; onClose: () => void;
}) {
  if (results.length === 0) return null;
  const failed = results.filter(r => r.error !== null);
  const count = results.length - failed.length;
  return (
    <div className="sw-results" role={failed.length > 0 ? "alert" : "status"}>
      {count > 0 && <p>{saved(count)}</p>}
      {failed.map((r, i) => <p key={`${r.name}-${i}`} className="cv-error">{r.name}: {r.error}</p>)}
      <button type="button" className="cv-btn cv-btn-small" onClick={onClose}>Cerrar</button>
    </div>
  );
}
