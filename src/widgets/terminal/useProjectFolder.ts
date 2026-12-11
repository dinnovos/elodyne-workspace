// The folder a project's terminal opens in: the project's primary folder, read once per project.
// Nothing is shown when it cannot be read (the terminal works the same without it).

import { useEffect, useState } from "react";
import { fetchProject } from "../sources/api";

export function useProjectFolder(projectId: string | null): string | null {
  const [folder, setFolder] = useState<{ projectId: string; path: string } | null>(null);

  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    fetchProject(projectId)
      .then(project => {
        const path = project.roots?.find(r => r.role === "primary")?.path ?? project.path;
        if (alive && path) setFolder({ projectId, path });
      })
      .catch(() => { /* the header just has no folder */ });
    return () => { alive = false; };
  }, [projectId]);

  return folder && folder.projectId === projectId ? folder.path : null;
}
