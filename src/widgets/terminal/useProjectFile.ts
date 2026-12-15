// A file of the project, read for the viewer: its text, or an address for a picture or a PDF.

import { useEffect, useState } from "react";
import { HttpError } from "../../lib/api/client";
import { fetchProjectFile } from "./filesApi";
import { kindOfFile, problemOfStatus, type FileKind, type FileRef } from "./openFiles";

export type ProjectFileState =
  | { phase: "loading" }
  | { phase: "problem"; message: string }
  | { phase: "text"; kind: "markdown" | "text" | "code"; text: string }
  | { phase: "object"; kind: "image" | "pdf"; url: string };

const UNSUPPORTED = problemOfStatus(415);

export function useProjectFile(projectId: string, file: FileRef, round: number): ProjectFileState {
  const [state, setState] = useState<ProjectFileState>({ phase: "loading" });

  useEffect(() => {
    const kind: FileKind | null = kindOfFile(file.path);
    if (kind === null) { setState({ phase: "problem", message: UNSUPPORTED }); return undefined; }
    let alive = true;
    let url: string | null = null;
    setState({ phase: "loading" });
    fetchProjectFile(projectId, file.root, file.path).then(
      async blob => {
        if (kind === "markdown" || kind === "text" || kind === "code") {
          const text = await blob.text();
          if (alive) setState({ phase: "text", kind, text });
        } else if (alive) {
          url = URL.createObjectURL(blob);
          setState({ phase: "object", kind, url });
        }
      },
      (e: unknown) => { if (alive) setState({ phase: "problem", message: problemOfStatus(e instanceof HttpError ? e.status : undefined) }); },
    );
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, file.root, file.path, round]);

  return state;
}
