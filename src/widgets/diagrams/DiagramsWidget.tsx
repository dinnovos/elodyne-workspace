// "Diagramas": the drawings Claude makes of how something works. The list shows each with its title, its day and
// its number of steps; one opens in the same widget. The person only reads and deletes here (with "Deshacer"):
// Claude creates and changes them through `entity_save`.

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Presentation, Trash2 } from "lucide-react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopProjectId } from "../../canvas/layout/store";
import type { Entity } from "../history/api";
import { dayLabel, localDay } from "../history/format";
import { ItemToast } from "../terminal/ItemToast";
import { useItemActions } from "../terminal/useItemActions";
import { stepCount } from "./api";
import { DiagramViewer } from "./DiagramViewer";
import { useDiagrams } from "./useDiagrams";
import "../semantic-colors.css";
import "../common.css";
import "./DiagramsWidget.css";

const stepsLabel = (n: number) => (n === 1 ? "1 paso" : `${n} pasos`);

export function DiagramsWidget(_props: WidgetProps) {
  const projectId = useDesktopProjectId();
  const diagrams = useDiagrams(projectId);
  const actions = useItemActions(diagrams.items);
  const [openId, setOpenId] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canPresent = typeof document !== "undefined" && document.fullscreenEnabled === true;

  // Another project is another list: nothing stays from the last one.
  useEffect(() => { setOpenId(null); }, [projectId]);

  const visible = diagrams.items.filter(e => !actions.isHidden(e.id));
  const opened: Entity | null = visible.find(e => e.id === openId) ?? null;
  // A diagram deleted (or removed by someone else) while open leaves the list, so the list comes back.
  useEffect(() => { if (openId && !opened && !diagrams.loading) setOpenId(null); }, [openId, opened, diagrams.loading]);

  if (!projectId) {
    return (
      <div className="cv-widget cv-root">
        <p className="cv-empty">Los diagramas son de un proyecto: abre este widget en el escritorio de un proyecto.</p>
      </div>
    );
  }

  if (opened) {
    return (
      <div className="cv-widget cv-root dg-widget">
        <div className="cv-toolbar">
          <button type="button" className="cv-btn cv-btn-small" onClick={() => setOpenId(null)} title="Volver a la lista">
            <ArrowLeft size={14} aria-hidden="true" /> Diagramas
          </button>
          <h2 className="cv-heading dg-heading">{opened.title}</h2>
          {canPresent && (
            <button type="button" className="cv-btn cv-btn-small" title="Presentar a pantalla completa (Esc para salir)"
              onClick={() => { void stage.current?.requestFullscreen().catch(() => actions.notify("No se pudo pasar a pantalla completa.", true)); }}>
              <Presentation size={14} aria-hidden="true" /> Presentar
            </button>
          )}
          <button type="button" className="cv-btn cv-btn-small" title="Eliminar el diagrama"
            onClick={() => { actions.remove(opened); setOpenId(null); }}>
            <Trash2 size={14} aria-hidden="true" /> Eliminar
          </button>
        </div>
        <div className="dg-stage" ref={stage} role="region" aria-label={`Diagrama ${opened.title}`}>
          <p className="dg-present-title">{opened.title}</p>
          <DiagramViewer entity={opened} />
        </div>
        {actions.toast && <ItemToast toast={actions.toast} dismiss={actions.dismiss} className="dg-toast" />}
      </div>
    );
  }

  return (
    <div className="cv-widget cv-root dg-widget">
      <div className="cv-toolbar">
        <h2 className="cv-heading">Diagramas</h2>
        {visible.length > 0 && <span className="cv-count">{visible.length}</span>}
      </div>

      <div className="cv-list">
        {diagrams.loading && <p className="cv-banner cv-muted">Cargando…</p>}
        {diagrams.error && <p className="cv-error" role="alert">No pude leer los diagramas: {diagrams.error}</p>}
        {!diagrams.loading && !diagrams.error && visible.length === 0 && (
          <p className="cv-empty">Todavía no hay diagramas. Pídele a Claude, por ejemplo: «hazme un diagrama del flujo de registro».</p>
        )}
        <ul className="cv-rows">
          {visible.map(entity => (
            <li key={entity.id} className="cv-row dg-row">
              <button type="button" className="dg-open" onClick={() => setOpenId(entity.id)}>
                <span className="cv-title">{entity.title}</span>
                <span className="cv-meta">{stepsLabel(stepCount(entity))} · {dayLabel(localDay(entity.created_at))}</span>
              </button>
            </li>
          ))}
        </ul>
        {diagrams.truncated && <p className="cv-muted">Se muestran los {visible.length} más recientes.</p>}
      </div>

      {actions.toast && <ItemToast toast={actions.toast} dismiss={actions.dismiss} className="dg-toast" />}
    </div>
  );
}
