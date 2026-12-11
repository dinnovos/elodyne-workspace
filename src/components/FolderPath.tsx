// A folder's path, cut in the middle when there is no room (the start and the folder's own name stay
// readable) and, in the desktop app, a discreet button that shows it in the file explorer.

import { useState } from "react";
import { ExternalLink, Folder } from "lucide-react";
import { canOpenFolder, openFolder } from "../lib/openFolder";
import "./FolderPath.css";

/** The path in two pieces: the folder's own name (with its separator) and everything before it. */
export function splitPath(path: string): { head: string; tail: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (at <= 0) return { head: "", tail: trimmed || path };
  return { head: trimmed.slice(0, at), tail: trimmed.slice(at) };
}

export function FolderPath({ path, className = "" }: { path: string; className?: string }) {
  const [problem, setProblem] = useState<string | null>(null);
  const { head, tail } = splitPath(path);

  const open = async () => {
    setProblem(null);
    try {
      await openFolder(path);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <span className={`fp ${className}`.trim()}>
      <span className="fp-row">
        <Folder size={13} aria-hidden="true" className="fp-icon" />
        <span className="fp-path" title={path}>
          <span className="fp-head">{head}</span>
          <span className="fp-tail">{tail}</span>
        </span>
        {canOpenFolder() && (
          <button type="button" className="fp-open" aria-label={`Abrir la carpeta ${path} en el explorador`}
            title="Abrir en el explorador de archivos" onClick={() => void open()}>
            Abrir <ExternalLink size={11} aria-hidden="true" />
          </button>
        )}
      </span>
      {problem && <span className="fp-problem" role="alert">{problem}</span>}
    </span>
  );
}
