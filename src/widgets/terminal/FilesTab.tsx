// "Archivos": what this conversation touched in the project's folders, newest first. A row opens the file
// as a tab over the terminal. Read only: nothing here changes a file.

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { FileChange, TouchedFile } from "./filesApi";
import { fileName } from "./openFiles";
import { useTouchedFiles } from "./useTouchedFiles";

const CHANGE_LABEL: Record<FileChange, string> = { created: "Creado", edited: "Editado", read: "Leído" };
const GONE_NOTE = "El archivo ya no está: se movió o se borró después de que Claude lo tocara.";

export function FilesTab({ projectId, session, onOpen }: {
  projectId: string; session: string; onOpen: (file: TouchedFile) => void;
}) {
  const touched = useTouchedFiles(projectId, session);
  const [gone, setGone] = useState<string | null>(null);

  const pick = (file: TouchedFile) => {
    if (!file.exists) { setGone(`${file.root}:${file.path}`); return; }
    setGone(null);
    onOpen(file);
  };

  return (
    <div className="ft-root">
      <div className="ft-bar">
        <p className="ft-hint">Qué tocó esta sesión</p>
        <button type="button" className="ft-refresh" aria-label="Actualizar la lista de archivos" title="Actualizar" onClick={touched.reload}>
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>
      {touched.error && (
        <p className="cv-error" role="alert">
          No pude leer los archivos: {touched.error}{" "}
          <button type="button" className="ft-retry" onClick={touched.reload}>Reintentar</button>
        </p>
      )}
      {!touched.error && touched.files === null && <p className="ft-empty" role="status">Leyendo los archivos…</p>}
      {touched.files !== null && touched.files.length === 0 && (
        <p className="ft-empty">Esta sesión todavía no ha tocado archivos.</p>
      )}
      {touched.files !== null && touched.files.length > 0 && (
        <ul className="ft-list">
          {touched.files.map(file => {
            const key = `${file.root}:${file.path}`;
            return (
              <li key={key}>
                <button type="button" className={`ft-row${file.exists ? "" : " ft-row--gone"}`}
                  aria-label={`${CHANGE_LABEL[file.change]}: ${file.path}${file.exists ? "" : " (ya no está)"}`}
                  title={file.path} onClick={() => pick(file)}>
                  <span className={`ft-change ft-change--${file.change}`}>{CHANGE_LABEL[file.change]}</span>
                  <span className="ft-path">
                    <span className="ft-name">{fileName(file.path)}</span>
                    {file.path !== fileName(file.path) && <span className="ft-dir">{file.path.slice(0, file.path.length - fileName(file.path).length)}</span>}
                  </span>
                </button>
                {gone === key && <p className="ft-note" role="status">{GONE_NOTE}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
