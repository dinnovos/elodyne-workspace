// "Fuentes": the minutes, emails and documents of a project. A text file (.md, .txt) is dropped or picked,
// copied into one of the project's documents folders and saved as a source with its whole text; each source
// says whether anything came out of it yet, and "Analizar" types a pointer at a terminal of the project for
// Claude to read it and extract what matters. Everything shown that came from a file is text, never HTML.
// Files arrive three ways: picked, dropped on the page (browser), or dropped on the window (desktop app,
// where Tauri hands over paths and the app reads them).

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopProjectId } from "../../canvas/layout/store";
import { CAN_PICK_FOLDER, pickFolder } from "../../lib/pickFolder";
import { EntityOpener } from "../history/EntityOpener";
import type { Entity } from "../history/api";
import { dayLabel, kindLabel, localDay } from "../history/format";
import { registerDropTarget } from "../terminal/dropTarget";
import { ItemToast } from "../terminal/ItemToast";
import { fileName } from "../terminal/attachments";
import { ANALYZE_TYPED_NOTE, RETAKE_NOT_CONNECTED_NOTE, analyzePrompt } from "../terminal/retake";
import { typeInTerminal } from "../terminal/terminalTypers";
import { useItemActions } from "../terminal/useItemActions";
import { useRetakeTargets, type RetakeTarget } from "../terminal/useRetakeTargets";
import { uploadSource } from "./api";
import { readDroppedFile } from "./desktopFiles";
import { ACCEPT_ATTRIBUTE, MAX_FILES_AT_ONCE, checkFile } from "./files";
import { useDocumentFolders } from "./useDocumentFolders";
import { useSources } from "./useSources";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";
import "./SourcesWidget.css";

/** What a file can be saved as, and the word for each (`kindLabel` knows them). */
const SUBTYPES = ["meeting", "email", "document"] as const;
const DEFAULT_SUBTYPE = "meeting";

interface UploadResult {
  name: string;
  /** Null: it was saved. */
  error: string | null;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function SourcesWidget({ id }: WidgetProps) {
  const projectId = useDesktopProjectId();
  const folders = useDocumentFolders(projectId);
  const sources = useSources(projectId);
  const targets = useRetakeTargets(projectId);
  const entities = useMemo(() => sources.items.map(item => item.entity), [sources.items]);
  const actions = useItemActions(entities);

  const [rootId, setRootId] = useState<string | null>(null);
  const [subtype, setSubtype] = useState<string>(DEFAULT_SUBTYPE);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<UploadResult[]>([]);
  const [over, setOver] = useState(false);
  const [opened, setOpened] = useState<Entity | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const zoneRef = useRef<HTMLButtonElement>(null);
  const dropRef = useRef<(paths: string[]) => void>(() => {});
  const alive = useRef(true);

  // Set again on every mount: in development React mounts, unmounts and mounts once more.
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  // Another project is another list: nothing stays from the last one.
  useEffect(() => { setRootId(null); setResults([]); setOpened(null); setChoosing(null); setFolderError(null); }, [projectId]);

  const root = folders.roots.find(r => r.id === rootId) ?? folders.roots[0] ?? null;
  const visible = sources.items.filter(item => !actions.isHidden(item.entity.id));

  /** `earlier`: files that could not even be read (desktop drops), told together with the rest. */
  const upload = async (picked: File[], earlier: UploadResult[] = []) => {
    if (!projectId || !root || busy || (picked.length === 0 && earlier.length === 0)) return;
    setBusy(true);
    setResults([]);
    const done: UploadResult[] = [...earlier];
    for (const file of picked.slice(0, MAX_FILES_AT_ONCE)) {
      const problem = checkFile(file, sources.maxBytes);
      if (problem) {
        done.push({ name: file.name, error: problem });
        continue;
      }
      try {
        await uploadSource(projectId, root.id, file, subtype);
        done.push({ name: file.name, error: null });
      } catch (e) {
        done.push({ name: file.name, error: errorText(e) });
      }
    }
    if (picked.length > MAX_FILES_AT_ONCE) {
      done.push({ name: `${picked.length - MAX_FILES_AT_ONCE} archivos más`, error: `se toman ${MAX_FILES_AT_ONCE} cada vez` });
    }
    if (!alive.current) return;
    setResults(done);
    setBusy(false);
    sources.reload();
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
    if (paths.length > MAX_FILES_AT_ONCE) {
      unread.push({ name: `${paths.length - MAX_FILES_AT_ONCE} archivos más`, error: `se toman ${MAX_FILES_AT_ONCE} cada vez` });
    }
    if (alive.current) await upload(files, unread);
  };
  dropRef.current = paths => { void uploadPaths(paths); };

  // The desktop app's drops are told to the window, not to the page: the zone asks to be the one under the pointer.
  const hasZone = root !== null;
  useEffect(() => {
    const zone = zoneRef.current;
    if (!zone || !hasZone) return;
    return registerDropTarget(`sources:${id}`, zone, paths => dropRef.current(paths));
  }, [id, hasZone]);

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    void upload(picked);
  };

  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
  const onDragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setOver(false);
    void upload(Array.from(event.dataTransfer.files));
  };

  const addFolder = async (path: string) => {
    setFolderError(null);
    try {
      await folders.add(path);
      setFolderPath("");
    } catch (e) {
      setFolderError(errorText(e));
    }
  };
  const chooseFolder = async () => {
    const path = await pickFolder();
    if (path) await addFolder(path);
  };

  const typeAnalysis = (entity: Entity, target: RetakeTarget) => {
    setChoosing(null);
    if (typeInTerminal(target.id, analyzePrompt(entity))) actions.notify(ANALYZE_TYPED_NOTE);
    else actions.notify(RETAKE_NOT_CONNECTED_NOTE, true);
  };
  const analyze = (entity: Entity) => {
    if (targets.length === 1) typeAnalysis(entity, targets[0]);
    else setChoosing(current => (current === entity.id ? null : entity.id));
  };

  if (!projectId) {
    return (
      <div className="cv-widget">
        <p className="cv-empty">Las fuentes son de un proyecto: abre este widget en el escritorio de un proyecto.</p>
      </div>
    );
  }

  const failed = results.filter(r => r.error !== null);
  const saved = results.length - failed.length;

  return (
    <div className="cv-widget sw-widget">
      <div className="cv-toolbar">
        <h2 className="cv-heading">Fuentes</h2>
        {visible.length > 0 && <span className="cv-count">{visible.length}</span>}
      </div>

      {folders.loading && <p className="cv-banner cv-muted">Cargando…</p>}
      {folders.error && <p className="cv-banner cv-error" role="alert">No pude leer las carpetas del proyecto: {folders.error}</p>}

      {!folders.loading && !folders.error && !root && (
        <section className="sw-folder-empty" aria-label="Carpeta de documentos">
          <p className="cv-muted">
            Este proyecto no tiene una carpeta de documentos. Las fuentes se copian en una carpeta aparte de la del código:
            elige o escribe una (por ejemplo, la de las reuniones).
          </p>
          {CAN_PICK_FOLDER ? (
            <button type="button" className="cv-btn cv-btn-primary" onClick={() => void chooseFolder()}>Elegir carpeta…</button>
          ) : (
            <form className="sw-folder-form" onSubmit={e => { e.preventDefault(); if (folderPath.trim()) void addFolder(folderPath.trim()); }}>
              <label className="sw-label" htmlFor="sw-folder-path">Ruta de la carpeta</label>
              <input id="sw-folder-path" className="sw-input" value={folderPath} onChange={e => setFolderPath(e.target.value)} />
              <button type="submit" className="cv-btn cv-btn-primary" disabled={!folderPath.trim()}>Añadir carpeta</button>
            </form>
          )}
          {folderError && <p className="cv-error" role="alert">{folderError}</p>}
        </section>
      )}

      {root && (
        <section className="sw-intake" aria-label="Añadir una fuente">
          <div className="sw-options">
            {folders.roots.length > 1 ? (
              <label className="sw-field">
                <span className="sw-label">Carpeta</span>
                <select className="sw-input" value={root.id} onChange={e => setRootId(e.target.value)}>
                  {folders.roots.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
              </label>
            ) : (
              <span className="cv-muted sw-folder-name" title={root.path}>Carpeta: {root.label}</span>
            )}
            <label className="sw-field">
              <span className="sw-label">Tipo</span>
              <select className="sw-input" value={subtype} onChange={e => setSubtype(e.target.value)}>
                {SUBTYPES.map(s => <option key={s} value={s}>{kindLabel("source", s)}</option>)}
              </select>
            </label>
          </div>
          <button
            type="button"
            className={`sw-drop${over ? " sw-drop--over" : ""}`}
            ref={zoneRef}
            data-drop-key={`sources:${id}`}
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            onDragEnter={onDragOver}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            {busy ? "Guardando…" : "Suelta aquí archivos .md o .txt, o haz clic para elegirlos"}
          </button>
          <input ref={inputRef} type="file" hidden multiple accept={ACCEPT_ATTRIBUTE} onChange={onPick} />
          {results.length > 0 && (
            <div className="sw-results" role={failed.length > 0 ? "alert" : "status"}>
              {saved > 0 && <p>{saved === 1 ? "Guardada 1 fuente." : `Guardadas ${saved} fuentes.`}</p>}
              {failed.map((r, i) => <p key={`${r.name}-${i}`} className="cv-error">{r.name}: {r.error}</p>)}
              <button type="button" className="cv-btn cv-btn-small" onClick={() => setResults([])}>Cerrar</button>
            </div>
          )}
        </section>
      )}

      <div className="cv-list">
        {sources.error && <p className="cv-error" role="alert">No pude leer las fuentes: {sources.error}</p>}
        {!sources.loading && !sources.error && visible.length === 0 && root && (
          <p className="cv-empty">Todavía no hay fuentes. Suelta aquí las actas de tus reuniones para que Claude las analice.</p>
        )}
        <ul className="cv-rows">
          {visible.map(({ entity, derived }) => (
            <li key={entity.id} className="cv-row sw-row">
              <div className="sw-row-main">
                <button type="button" className="sw-open" onClick={() => setOpened(entity)}>
                  <span className="cv-title">{entity.title}</span>
                  <span className="cv-meta">{kindLabel("source", entity.subtype)} · {dayLabel(localDay(entity.created_at))}</span>
                </button>
                <span className={`sw-state ${derived > 0 ? "sw-state--done" : "sw-state--todo"}`}>
                  {derived > 0 ? `${derived} ${derived === 1 ? "elemento" : "elementos"}` : "Sin analizar"}
                </span>
                <button
                  type="button"
                  className="cv-btn cv-btn-small"
                  disabled={targets.length === 0}
                  title={targets.length === 0 ? "Abre una terminal de este proyecto para analizarla con Claude" : "Escribe en la terminal el pedido para que Claude la analice"}
                  onClick={() => analyze(entity)}
                >
                  Analizar
                </button>
              </div>
              {choosing === entity.id && (
                <div className="sw-pick" role="group" aria-label="Elegir terminal">
                  <span>Analizar en:</span>
                  {targets.map(t => <button key={t.id} type="button" className="cv-btn cv-btn-small" onClick={() => typeAnalysis(entity, t)}>{t.label}</button>)}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      {actions.toast && <ItemToast toast={actions.toast} dismiss={actions.dismiss} className="sw-toast" />}
      {opened && <EntityOpener entity={opened} projectId={projectId} actions={actions} onClose={() => setOpened(null)} />}
    </div>
  );
}
