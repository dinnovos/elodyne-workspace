// The files a conversation touched, read when the tab opens and again on demand.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchTouchedFiles, type TouchedFile } from "./filesApi";

export interface TouchedFiles {
  files: TouchedFile[] | null;
  error: string | null;
  reload: () => void;
}

export function useTouchedFiles(projectId: string | null, session: string | null): TouchedFiles {
  const [files, setFiles] = useState<TouchedFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    if (!projectId || !session) return undefined;
    const mine = ++latest.current;
    setError(null);
    fetchTouchedFiles(projectId, session).then(
      items => { if (mine === latest.current) setFiles(items); },
      (e: unknown) => { if (mine === latest.current) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { latest.current += 1; };
  }, [projectId, session, round]);

  // Another conversation has other files: what was read for the last one is not shown while this one loads.
  useEffect(() => { setFiles(null); }, [projectId, session]);

  const reload = useCallback(() => { setRound(n => n + 1); }, []);
  return { files, error, reload };
}
