import { useEffect, useState } from "react";
import {
  getActiveProjectId,
  setActiveProjectId,
  subscribeActiveProject,
} from "../stores/activeProject";

/// Hook returning the current active project id and a setter.
/// Re-renders whenever the active project changes anywhere in the app.
export function useActiveProject(): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(getActiveProjectId());

  useEffect(() => {
    return subscribeActiveProject(setId);
  }, []);

  return [id, setActiveProjectId];
}
