// "Fuentes": the minutes, emails and documents of a project. A text file (.md, .txt) is dropped or picked,
// copied into one of the project's documents folders and saved as a source with its whole text; each source
// says whether anything came out of it yet, and "Analizar" types a pointer at a terminal of the project for
// Claude to read it and extract what matters. Everything shown that came from a file is text, never HTML.
// Files arrive three ways: picked, dropped on the page (browser), or dropped on the window (desktop app,
// where Tauri hands over paths and the app reads them).

import { useEffect, useMemo, useState } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopProjectId } from "../../canvas/layout/store";
import { EntityOpener } from "../history/EntityOpener";
import type { Entity } from "../history/api";
import { dayLabel, kindLabel, localDay } from "../history/format";
import { ItemToast } from "../terminal/ItemToast";
import { ANALYZE_TYPED_NOTE, RETAKE_NOT_CONNECTED_NOTE, analyzePrompt } from "../terminal/retake";
import { typeInTerminal } from "../terminal/terminalTypers";
import { useItemActions } from "../terminal/useItemActions";
import { useRetakeTargets, type RetakeTarget } from "../terminal/useRetakeTargets";
import { DEFAULT_SUBTYPE, FolderPrompt, IntakeOptions, IntakeResults } from "./IntakeParts";
import { SourceDropZone } from "./SourceDropZone";
import { useDocumentFolders } from "./useDocumentFolders";
import { useSourceIntake } from "./useSourceIntake";
import { useSources } from "./useSources";
import "../semantic-colors.css";
import "../conversations/ConversationsWidget.css";
import "./SourcesWidget.css";

export function SourcesWidget({ id }: WidgetProps) {
  const projectId = useDesktopProjectId();
  const folders = useDocumentFolders(projectId);
  const sources = useSources(projectId);
  const targets = useRetakeTargets(projectId);
  const entities = useMemo(() => sources.items.map(item => item.entity), [sources.items]);
  const actions = useItemActions(entities);

  const [rootId, setRootId] = useState<string | null>(null);
  const [subtype, setSubtype] = useState<string>(DEFAULT_SUBTYPE);
  const [opened, setOpened] = useState<Entity | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);

  // Another project is another list: nothing stays from the last one.
  useEffect(() => { setRootId(null); setOpened(null); setChoosing(null); }, [projectId]);

  const root = folders.roots.find(r => r.id === rootId) ?? folders.roots[0] ?? null;
  const visible = sources.items.filter(item => !actions.isHidden(item.entity.id));
  const intake = useSourceIntake({
    projectId, rootId: root?.id ?? null, subtype, maxBytes: sources.maxBytes, onDone: sources.reload,
  });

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

  return (
    <div className="cv-widget sw-widget">
      <div className="cv-toolbar">
        <h2 className="cv-heading">Fuentes</h2>
        {visible.length > 0 && <span className="cv-count">{visible.length}</span>}
      </div>

      {folders.loading && <p className="cv-banner cv-muted">Cargando…</p>}
      {folders.error && <p className="cv-banner cv-error" role="alert">No pude leer las carpetas del proyecto: {folders.error}</p>}

      {!folders.loading && !folders.error && !root && <FolderPrompt folders={folders} />}

      {root && (
        <section className="sw-intake" aria-label="Añadir una fuente">
          <IntakeOptions roots={folders.roots} root={root} onRoot={setRootId} subtype={subtype} onSubtype={setSubtype} />
          <SourceDropZone dropKey={`sources:${id}`} busy={intake.busy}
            onFiles={files => void intake.upload(files)} onPaths={paths => void intake.uploadPaths(paths)} />
          <IntakeResults results={intake.results} onClose={intake.clearResults}
            saved={n => (n === 1 ? "Guardada 1 fuente." : `Guardadas ${n} fuentes.`)} />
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
