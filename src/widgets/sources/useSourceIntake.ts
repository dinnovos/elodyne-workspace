// Copying files in as sources, shared by the Sources widget and the terminal's documents tab: files that
// were picked or dropped on the page go up as they are, paths handed over by the desktop app are read by
// the app first. At most MAX_FILES_AT_ONCE are taken; each file is checked, then sent, and the person is
// told which were saved and which were not. `afterSaved` runs on each saved source (the documents tab
// links it to its conversation) and then a text already saved as a source is not an error but the same
// source, so it gets the same treatment.

import { useCallback, useEffect, useRef, useState } from "react";
import { HttpError } from "../../lib/api/client";
import type { Entity } from "../history/api";
import { fileName } from "../terminal/attachments";
import { uploadSource } from "./api";
import { readDroppedFile } from "./desktopFiles";
import { MAX_FILES_AT_ONCE, checkFile } from "./files";

export interface UploadResult {
  name: string;
  /** Null: it was saved. */
  error: string | null;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The source a 409 says already holds the same text, or null when the error is something else. */
export function duplicateOf(e: unknown): Entity | null {
  if (!(e instanceof HttpError) || e.status !== 409) return null;
  const existing = (e.body as { existing?: Entity } | null | undefined)?.existing;
  return existing && typeof existing.id === "string" ? existing : null;
}

const tooMany = (extra: number): UploadResult => ({ name: `${extra} archivos más`, error: `se toman ${MAX_FILES_AT_ONCE} cada vez` });

export interface SourceIntake {
  busy: boolean;
  results: UploadResult[];
  clearResults: () => void;
  upload: (picked: File[], earlier?: UploadResult[]) => Promise<void>;
  uploadPaths: (paths: string[]) => Promise<void>;
}

export function useSourceIntake(options: {
  projectId: string | null;
  /** The documents folder the copies go to; null while there is none. */
  rootId: string | null;
  subtype: string;
  /** The largest file the server takes; null until it has said. */
  maxBytes: number | null;
  /** Runs once a batch is over, to read the list again. */
  onDone: () => void;
  afterSaved?: (source: Entity) => Promise<unknown>;
}): SourceIntake {
  const { projectId, rootId, subtype, maxBytes, onDone, afterSaved } = options;
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<UploadResult[]>([]);
  const alive = useRef(true);
  // `busy` is state, so two drops in the same moment would both read it as false: this one flips at once.
  const running = useRef(false);
  const latest = useRef({ afterSaved, onDone });
  latest.current = { afterSaved, onDone };

  // Set again on every mount: in development React mounts, unmounts and mounts once more.
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  // Another project is another list: nothing stays from the last one.
  useEffect(() => { setResults([]); }, [projectId]);

  /** `after` is the one the batch started with: a conversation changed halfway must not take the rest of the files. */
  const saveOne = async (
    project: string,
    root: string,
    file: File,
    after: ((source: Entity) => Promise<unknown>) | undefined,
  ): Promise<UploadResult> => {
    try {
      const saved = await uploadSource(project, root, file, subtype);
      await after?.(saved.entity);
      return { name: file.name, error: null };
    } catch (e) {
      const existing = duplicateOf(e);
      if (!after || !existing) return { name: file.name, error: errorText(e) };
      try {
        await after(existing);
        return { name: file.name, error: null };
      } catch (e2) {
        return { name: file.name, error: errorText(e2) };
      }
    }
  };

  /** `earlier`: files that could not even be read (desktop drops), told together with the rest. */
  const upload = async (picked: File[], earlier: UploadResult[] = []) => {
    if (!projectId || !rootId || running.current || (picked.length === 0 && earlier.length === 0)) return;
    running.current = true;
    setBusy(true);
    setResults([]);
    const after = latest.current.afterSaved;
    const done: UploadResult[] = [...earlier];
    try {
      for (const file of picked.slice(0, MAX_FILES_AT_ONCE)) {
        const problem = checkFile(file, maxBytes);
        done.push(problem ? { name: file.name, error: problem } : await saveOne(projectId, rootId, file, after));
      }
    } finally {
      running.current = false;
    }
    if (picked.length > MAX_FILES_AT_ONCE) done.push(tooMany(picked.length - MAX_FILES_AT_ONCE));
    if (!alive.current) return;
    setResults(done);
    setBusy(false);
    latest.current.onDone();
  };

  /** Files dropped on the desktop app arrive as paths: the app reads them, then they go up like any other. */
  const uploadPaths = async (paths: string[]) => {
    const files: File[] = [];
    const unread: UploadResult[] = [];
    for (const path of paths.slice(0, MAX_FILES_AT_ONCE)) {
      try {
        files.push(await readDroppedFile(path));
      } catch (e) {
        unread.push({ name: fileName(path), error: errorText(e) });
      }
    }
    if (paths.length > MAX_FILES_AT_ONCE) unread.push(tooMany(paths.length - MAX_FILES_AT_ONCE));
    if (alive.current) await upload(files, unread);
  };

  const clearResults = useCallback(() => setResults([]), []);
  return { busy, results, clearResults, upload, uploadPaths };
}
