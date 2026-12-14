// The folders of a project (the primary one and the documents folders), read when asked and again on demand.

import { useCallback, useEffect, useState } from "react";
import type { ProjectRoot } from "../../lib/types/project";
import { fetchProject } from "../sources/api";

export interface ProjectRoots {
  /** `null` while they are being read. */
  roots: ProjectRoot[] | null;
  error: string | null;
  reload: () => void;
}

export function useProjectRoots(projectId: string): ProjectRoots {
  const [state, setState] = useState<{ roots: ProjectRoot[] | null; error: string | null }>({ roots: null, error: null });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ roots: null, error: null });
    fetchProject(projectId).then(
      project => { if (alive) setState({ roots: project.roots ?? [], error: null }); },
      (e: unknown) => { if (alive) setState({ roots: null, error: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { alive = false; };
  }, [projectId, round]);

  const reload = useCallback(() => { setRound(n => n + 1); }, []);
  return { ...state, reload };
}
