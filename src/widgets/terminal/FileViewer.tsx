// A project's file shown over the terminal, read only: Markdown (never raw HTML), text, a picture or a PDF.

import { useState } from "react";
import { RichText } from "./RichText";
import { fileName, type FileRef } from "./openFiles";
import { useProjectFile } from "./useProjectFile";

export function FileViewer({ projectId, file }: { projectId: string; file: FileRef }) {
  const [round, setRound] = useState(0);
  const state = useProjectFile(projectId, file, round);
  const name = fileName(file.path);

  return (
    <div className="fv-root" role="region" aria-label={`Archivo ${file.path}`}>
      {state.phase === "loading" && <p className="fv-note" role="status">Leyendo {name}…</p>}
      {state.phase === "problem" && (
        <p className="fv-note fv-note--problem" role="alert">
          {state.message}{" "}
          <button type="button" className="ft-retry" onClick={() => setRound(n => n + 1)}>Reintentar</button>
        </p>
      )}
      {state.phase === "text" && state.text.trim() === "" && <p className="fv-note">Archivo vacío.</p>}
      {state.phase === "text" && state.text.trim() !== "" && state.kind === "markdown" && (
        <div className="fv-doc"><RichText text={state.text} /></div>
      )}
      {state.phase === "text" && state.text.trim() !== "" && state.kind === "text" && <pre className="fv-plain">{state.text}</pre>}
      {state.phase === "object" && state.kind === "image" && (
        <div className="fv-image"><img src={state.url} alt={name} /></div>
      )}
      {state.phase === "object" && state.kind === "pdf" && <iframe className="fv-pdf" src={state.url} title={name} />}
    </div>
  );
}
