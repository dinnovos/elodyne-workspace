// A project's file shown over the terminal, read only: Markdown (never raw HTML), text, source code in the editor, a picture or a PDF.

import { lazy, Suspense, useState } from "react";
import { PLAIN_TEXT, codeLanguageOf } from "./codeFiles";
import { RichText } from "./RichText";
import { fileName, type FileRef } from "./openFiles";
import { useProjectFile } from "./useProjectFile";

/** What stands in for the editor when its code cannot be fetched (a chunk that failed to load): the rest keeps working. */
function CodeUnavailable() {
  return <p className="fv-note fv-note--problem" role="alert">No pude cargar el editor de código.</p>;
}

// The editor is the heaviest part of the app: it is read the first time a source file is opened, not before.
const CodeViewer = lazy(() => import("./CodeViewer").catch(() => ({ default: CodeUnavailable })));

export function FileViewer({ projectId, file }: { projectId: string; file: FileRef }) {
  const [round, setRound] = useState(0);
  const state = useProjectFile(projectId, file, round);
  const name = fileName(file.path);

  return (
    <div className={`fv-root${state.phase === "text" && state.kind === "code" ? " fv-root--code" : ""}`} role="region" aria-label={`Archivo ${file.path}`}>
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
      {state.phase === "text" && state.text.trim() !== "" && state.kind === "code" && (
        <Suspense fallback={<p className="fv-note" role="status">Cargando el editor…</p>}>
          <CodeViewer text={state.text} language={codeLanguageOf(file.path) ?? PLAIN_TEXT} label={`Código de ${name}`} />
        </Suspense>
      )}
      {state.phase === "object" && state.kind === "image" && (
        <div className="fv-image"><img src={state.url} alt={name} /></div>
      )}
      {state.phase === "object" && state.kind === "pdf" && <iframe className="fv-pdf" src={state.url} title={name} />}
    </div>
  );
}
