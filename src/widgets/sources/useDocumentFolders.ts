// The folders of a project that hold documents (where sources are copied), and a way to add one.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRoot } from "../../lib/types/project";
import { addDocumentsFolder, fetchProject } from "./api";

export interface DocumentFolders {
  roots: ProjectRoot[];
  loading: boolean;
  error: string | null;
  /** Adds a folder; rejects with the server's reason when it cannot be. */
  add: (path: string) => Promise<void>;
}

export function useDocumentFolders(projectId: string | null): DocumentFolders {
  const [roots, setRoots] = useState<ProjectRoot[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (!projectId) return;
    const gen = generation.current;
    try {
      const project = await fetchProject(projectId);
      if (gen !== generation.current) return;
      setRoots((project.roots ?? []).filter(root => root.role === "documents"));
      setError(null);
    } catch (e) {
      if (gen === generation.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (gen === generation.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    generation.current += 1;
    setRoots([]);
    setError(null);
    setLoading(Boolean(projectId));
    if (!projectId) return;
    void load();
    const onChange = (e: Event) => {
      const resource = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (resource === "projects" || resource === "*") void load();
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => window.removeEventListener("elodyne:data-changed", onChange);
  }, [projectId, load]);

  const add = useCallback(async (path: string) => {
    if (!projectId) return;
    await addDocumentsFolder(projectId, path);
    await load();
  }, [projectId, load]);

  return { roots, loading, error, add };
}
