// The modal a click on an item of the timeline opens: the item in full (the terminal's own modal:
// reads as a document, edited where it is, closed in one key with a way back) plus what it is
// connected to, each of which opens in the same modal with a "Atrás" to return. From here the
// item can be lit up in the timeline as a thread, seen in the relations, or taken up in a terminal
// of the desktop for Claude to continue.

import { useEffect, useState, type CSSProperties } from "react";
import { ArrowLeft, GitBranch, Network } from "lucide-react";
import { EntityModal } from "../terminal/EntityModal";
import { RETAKE_NOT_CONNECTED_NOTE, RETAKE_TYPED_NOTE, retakePrompt } from "../terminal/retake";
import { typeInTerminal } from "../terminal/terminalTypers";
import { useRetakeTargets, type RetakeTarget } from "../terminal/useRetakeTargets";
import type { ItemActions } from "../terminal/useItemActions";
import { fetchConnections, type Connection, type Entity } from "./api";
import { kindColor, kindLabel, shortSha } from "./format";
import { relationLabel } from "./relationLabels";

interface ConnectionsState {
  for: string;
  connections: Connection[] | null;
  truncated: boolean;
  error: string | null;
}

/** What `id` is connected to, read again when it changes. */
function useConnections(id: string): ConnectionsState {
  const [state, setState] = useState<ConnectionsState>({ for: id, connections: null, truncated: false, error: null });
  useEffect(() => {
    let alive = true;
    setState({ for: id, connections: null, truncated: false, error: null });
    fetchConnections(id)
      .then(r => { if (alive) setState({ for: id, connections: r.connections, truncated: r.truncated, error: null }); })
      .catch(e => { if (alive) setState({ for: id, connections: null, truncated: false, error: e instanceof Error ? e.message : String(e) }); });
    return () => { alive = false; };
  }, [id]);
  return state;
}

/** The connections grouped the way they read ("Salió de", "Afecta a"...), in the order they came. */
export function groupConnections(connections: Connection[]): { label: string; items: Connection[] }[] {
  const groups = new Map<string, Connection[]>();
  for (const c of connections) {
    const label = relationLabel(c.relation, c.direction);
    groups.set(label, [...(groups.get(label) ?? []), c]);
  }
  return [...groups.entries()].map(([label, items]) => ({ label, items }));
}

interface Props {
  entity: Entity;
  projectId: string;
  actions: ItemActions;
  /** Lights the item's thread in the timeline; without it (outside the History widget) there is no such button. */
  onThread?: (entity: Entity) => void;
  /** Opens the item in the Relations tab; without it there is no such button. */
  onOpenRelations?: (entityId: string) => void;
  onClose: () => void;
}

export function EntityOpener({ entity, projectId, actions, onThread, onOpenRelations, onClose }: Props) {
  const [stack, setStack] = useState<Entity[]>([entity]);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = stack[stack.length - 1];
  const targets = useRetakeTargets(projectId);
  const { connections, truncated, error, for: loadedFor } = useConnections(current.id);

  // Another item was opened from outside (a click on a different row): start over from it.
  useEffect(() => { setStack([entity]); setPicking(false); setProblem(null); }, [entity]);

  const open = (next: Entity) => { setStack(s => [...s, next]); setPicking(false); setProblem(null); };
  const back = () => { setStack(s => s.slice(0, -1)); setPicking(false); setProblem(null); };

  const takeUpIn = (target: RetakeTarget) => {
    if (typeInTerminal(target.id, retakePrompt(current))) {
      actions.notify(RETAKE_TYPED_NOTE);
      onClose();
    } else {
      setProblem(RETAKE_NOT_CONNECTED_NOTE);
    }
  };
  const retake = () => {
    if (targets.length === 1) takeUpIn(targets[0]);
    else setPicking(p => !p);
  };

  const ready = loadedFor === current.id ? connections : null;
  const groups = ready ? groupConnections(ready) : [];

  const extra = (
    <>
      {picking && (
        <div className="hw-pick" role="group" aria-label="Elegir terminal">
          <span>Retomar en:</span>
          {targets.map(t => <button key={t.id} type="button" className="em-tool" onClick={() => takeUpIn(t)}>{t.label}</button>)}
        </div>
      )}
      {problem && <p className="cv-error" role="alert">{problem}</p>}
      <section className="hw-conn" aria-label="Conectado con">
        <h3 className="hw-conn-title">Conectado con</h3>
        {error && <p className="cv-error">No pude leer las conexiones: {error}</p>}
        {!error && !ready && <p className="cv-muted">Cargando…</p>}
        {ready && groups.length === 0 && <p className="cv-muted">Todavía no está conectado con nada.</p>}
        {groups.map(g => (
          <div key={g.label} className="hw-conn-group">
            <div className="hw-conn-label">{g.label}</div>
            <ul>
              {g.items.map(c => (
                <li key={`${c.relation}:${c.direction}:${c.ref}`}>
                  {c.other ? (
                    <button type="button" className="hw-conn-item" style={{ "--k": kindColor(c.other.kind) } as CSSProperties}
                      onClick={() => open(c.other as Entity)}>
                      <span className="hw-kindname">{kindLabel(c.other.kind, c.other.subtype)}</span>
                      <span>{c.other.title}</span>
                    </button>
                  ) : c.commit ? (
                    <span className="hw-conn-item hw-conn-plain"><span className="hw-sha">{shortSha(c.commit.sha)}</span> {c.commit.title}</span>
                  ) : (
                    <span className="hw-conn-item hw-conn-plain cv-muted">{c.ref}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {truncated && <p className="cv-muted">Hay más conexiones de las que caben aquí; ábrelas en las relaciones.</p>}
      </section>
    </>
  );

  const extraTools = (
    <>
      {stack.length > 1 && (
        <button type="button" className="em-tool" onClick={back} title="Volver al elemento anterior">
          <ArrowLeft size={14} aria-hidden="true" /> Atrás
        </button>
      )}
      {onThread && (
        <button type="button" className="em-tool" onClick={() => { onClose(); onThread(current); }} title="Resalta en la línea de tiempo todo lo conectado">
          <GitBranch size={14} aria-hidden="true" /> Resaltar hilo
        </button>
      )}
      {onOpenRelations && (
        <button type="button" className="em-tool" onClick={() => { onClose(); onOpenRelations(current.id); }} title="Abrir en la pestaña Relaciones">
          <Network size={14} aria-hidden="true" /> Ver relaciones
        </button>
      )}
    </>
  );

  return (
    <EntityModal
      key={current.id}
      entity={current}
      status={actions.statusOf(current)}
      onStatus={status => {
        // Closed whatever the status: the notice with "Deshacer" is under the widget, behind this modal.
        actions.setStatus(current, status);
        onClose();
      }}
      onDelete={() => { actions.remove(current); onClose(); }}
      onRetake={targets.length > 0 ? retake : undefined}
      extra={extra}
      extraTools={extraTools}
      onClose={onClose}
    />
  );
}
