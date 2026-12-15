// A project folder's row in the explorer as a place to drop files. Dropped on a documents folder, a text file is
// copied in and saved as a source (the same intake as the Sources widget); the code folder never takes files:
// Elodyne does not write into it. In the desktop app Tauri hands over paths, so the row registers as a drop zone;
// in a browser the page's own drop events carry the files. Draws nothing of its own besides what the drop says.

import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { ProjectRoot } from "../../lib/types/project";
import { IntakeResults } from "../sources/IntakeParts";
import { useSourceIntake } from "../sources/useSourceIntake";
import { registerDropTarget } from "./dropTarget";

/** What the files dropped here are saved as. */
const DROPPED_SUBTYPE = "document";
const CODE_FOLDER_NOTE = "Solo se pueden soltar archivos en las carpetas de documentos: Elodyne no escribe en la carpeta del código.";

const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

export function RootDrop({ projectId, root, onSaved, children }: {
  projectId: string;
  root: ProjectRoot;
  /** Runs once a drop was handled, to read the folder again. */
  onSaved: () => void;
  children: ReactNode;
}) {
  const takes = root.role === "documents";
  const intake = useSourceIntake({
    projectId, rootId: takes ? root.id : null, subtype: DROPPED_SUBTYPE, maxBytes: null, onDone: onSaved,
  });
  const [refused, setRefused] = useState(false);
  const [over, setOver] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const handler = useRef<(paths: string[]) => void>(() => undefined);
  handler.current = paths => {
    if (takes) void intake.uploadPaths(paths);
    else setRefused(true);
  };
  const dropKey = `explorer:${projectId}:${root.id}`;

  useEffect(() => {
    const element = holder.current;
    return element ? registerDropTarget(dropKey, element, paths => handler.current(paths)) : undefined;
  }, [dropKey]);
  useEffect(() => { setRefused(false); }, [projectId, root.id]);

  const onDragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = takes ? "copy" : "none";
    setOver(true);
  };
  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setOver(false);
    if (takes) void intake.upload(Array.from(event.dataTransfer.files));
    else setRefused(true);
  };

  return (
    <div ref={holder} className={`ex-drop${over ? " ex-drop--over" : ""}`} data-drop-key={dropKey}
      onDragEnter={onDragOver} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {children}
      {intake.busy && <p className="ex-note" role="status">Guardando…</p>}
      {refused && (
        <p className="ex-note ex-note--problem" role="alert">
          {CODE_FOLDER_NOTE} <button type="button" className="ft-retry" onClick={() => setRefused(false)}>Cerrar</button>
        </p>
      )}
      <IntakeResults results={intake.results} saved={n => (n === 1 ? "1 archivo guardado como fuente." : `${n} archivos guardados como fuentes.`)} onClose={intake.clearResults} />
    </div>
  );
}
