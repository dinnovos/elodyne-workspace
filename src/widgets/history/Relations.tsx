// Relations mode: one entity in the middle, where it came from on the left, what it led to or
// touches on the right, and the decisions it replaces or that replace it underneath. Clicking
// anything connected makes it the centre; "Atrás" retraces the steps.

import { useEffect, useState } from "react";
import { fetchConnections, type Connection, type Connections, type Entity } from "./api";
import { entityDate, kindColor, kindLabel, own, shortSha, statusColor, statusLabel } from "./format";
import { Detail } from "./Detail";
import { useResume } from "../conversations/useResume";

type Side = "left" | "right" | "chain";

/** Things that are not events: they have no date to be missing. */
const NOT_EVENTS = ["person", "component", "lesson"];

/** How a relation reads from the centre, and on which side it goes. */
const OUTGOING: Record<string, [Side, string]> = {
  came_from: ["left", "Salió de"],
  decided_by: ["left", "Decidió"],
  requested_by: ["left", "Lo pidió"],
  reported_by: ["left", "Lo reportó"],
  born_from: ["left", "Nació de"],
  answers: ["left", "Responde a"],
  depends_on: ["left", "Depende de"],
  part_of: ["left", "Es parte de"],
  took_part_in: ["right", "Participó en"],
  assigned_to: ["right", "Asignada a"],
  affects: ["right", "Afecta a"],
  related_to: ["right", "Relacionado con"],
  replaces: ["chain", "Reemplaza a"],
};
const INCOMING: Record<string, [Side, string]> = {
  came_from: ["right", "Generó"],
  decided_by: ["right", "Decidió"],
  requested_by: ["right", "Pidió"],
  reported_by: ["right", "Reportó"],
  born_from: ["right", "Dio origen a"],
  answers: ["right", "Respondida por"],
  depends_on: ["right", "Lo necesitan"],
  part_of: ["right", "Contiene"],
  took_part_in: ["left", "Participaron"],
  assigned_to: ["right", "Tiene asignado"],
  affects: ["left", "Lo afectan"],
  related_to: ["right", "Relacionado con"],
  replaces: ["chain", "Reemplazada por"],
};

/** Waits for a pause in the changes before reading again. */
const REFRESH_MS = 800;

interface Node {
  key: string;
  entity: Entity | null;
  commit: Connection["commit"];
  ref: string;
  suggested: boolean;
}

interface Group {
  label: string;
  nodes: Node[];
}

function arrange(connections: Connection[]): Record<Side, Group[]> {
  const sides: Record<Side, Map<string, Node[]>> = { left: new Map(), right: new Map(), chain: new Map() };
  for (const c of connections) {
    const table = c.direction === "outgoing" ? OUTGOING : INCOMING;
    const known = own(table, c.relation);
    const side: Side = known?.[0] ?? "right";
    let label = known?.[1] ?? c.relation.replace(/_/g, " ");
    if (c.commit || c.ref.startsWith("commit:")) label = "Commits";
    const list = sides[side].get(label) ?? [];
    list.push({ key: `${c.relation}-${c.direction}-${c.ref}`, entity: c.other, commit: c.commit, ref: c.ref, suggested: c.confirmation === "suggested" });
    sides[side].set(label, list);
  }
  const groups = (m: Map<string, Node[]>) => [...m.entries()].map(([label, nodes]) => ({ label, nodes }));
  return { left: groups(sides.left), right: groups(sides.right), chain: groups(sides.chain) };
}

interface Props {
  centerId: string;
  trail: string[];
  onOpen: (id: string) => void;
  onBack: () => void;
  onShowInTimeline: (entity: Entity) => void;
  /** Shows everything of a person in the timeline. */
  onShowPerson?: (personId: string) => void;
  /** Goes to look for another thing. */
  onSearch?: () => void;
}

/** The Claude Code session of a conversation's entity, or null for anything else. */
function sessionOf(entity: Entity): string | null {
  const id = entity.fields?.session_id;
  return entity.kind === "source" && entity.subtype === "conversation" && typeof id === "string" ? id : null;
}

/** Which conversation to resume from here: the entity itself when it is one, else the one it came from. */
export function conversationOf(entity: Entity, connections: Connection[]): { session: string; itself: boolean } | null {
  const itself = sessionOf(entity);
  if (itself) return { session: itself, itself: true };
  for (const c of connections) {
    if (c.relation !== "came_from" || c.direction !== "outgoing" || !c.other) continue;
    const session = sessionOf(c.other);
    if (session) return { session, itself: false };
  }
  return null;
}

export function Relations({ centerId, trail, onOpen, onBack, onShowInTimeline, onShowPerson, onSearch }: Props) {
  const [data, setData] = useState<Connections | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const resume = useResume();

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let sequence = 0;
    const load = () => {
      const mine = ++sequence;
      fetchConnections(centerId)
        .then(d => {
          if (!alive || mine !== sequence) return;
          setData(d);
          setError(null);
          setTitles(t => ({ ...t, [d.entity.id]: d.entity.title }));
        })
        .catch(e => { if (alive && mine === sequence) setError(e instanceof Error ? e.message : String(e)); });
    };
    setError(null);
    load();
    // Live: what Claude links while this is open shows up, once the changes pause.
    const onChange = (e: Event) => {
      const r = (e as CustomEvent<{ resource?: string }>).detail?.resource;
      if (r !== "memory" && r !== "*") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, REFRESH_MS);
    };
    window.addEventListener("elodyne:data-changed", onChange);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener("elodyne:data-changed", onChange);
    };
  }, [centerId]);

  const e = data && data.entity.id === centerId ? data.entity : null;
  const sides = data && e ? arrange(data.connections) : null;
  const conversation = data && e ? conversationOf(e, data.connections) : null;

  return (
    <div className="hw-relations">
      <div className="hw-crumbs">
        <button type="button" className="hw-ghost hw-bordered" onClick={onBack}>← Atrás</button>
        {[...trail.slice(-3), centerId].map((id, i, arr) => (
          <span key={`${id}-${i}`} className={i === arr.length - 1 ? "hw-crumb current" : "hw-crumb"}>
            {i > 0 && <span className="hw-muted"> › </span>}
            {titles[id] ?? "…"}
          </span>
        ))}
        {onSearch && <button type="button" className="hw-ghost hw-bordered" onClick={onSearch}>Buscar otra cosa</button>}
        {conversation && (
          <button
            type="button"
            className="hw-ghost hw-bordered"
            title="Abre un terminal nuevo que continúa esa conversación de Claude."
            onClick={() => resume(conversation.session, false)}
          >
            {conversation.itself ? "Retomar esta conversación" : "Abrir la conversación"}
          </button>
        )}
        {e?.occurred_at && (
          <button type="button" className="hw-link-button" onClick={() => onShowInTimeline(e)}>Ver su hilo en la línea de tiempo</button>
        )}
      </div>

      {error && <div className="hw-note hw-error">No pude leer sus relaciones: {error}</div>}
      {!e && !error && <div className="hw-empty">Cargando…</div>}
      {data?.truncated && <div className="hw-note">Tiene muchas conexiones: se muestran las primeras {data.connections.length}.</div>}

      {e && sides && (
        <>
          <div className="hw-rel-grid">
            <Column title="De dónde viene" groups={sides.left} side="left" empty="Sin origen registrado" onOpen={onOpen} />
            <Center entity={e} />
            <Column title="A qué llevó / qué toca" groups={sides.right} side="right" empty="Nada conectado todavía" onOpen={onOpen} />
          </div>

          <Detail id={centerId} onShowPerson={onShowPerson} />

          {sides.chain.length > 0 && (
            <div className="hw-chain">
              <div className="hw-section-title">Cómo evolucionó</div>
              {sides.chain.map(g => (
                <div key={g.label} className="hw-chain-row">
                  <span className="hw-muted">{g.label}:</span>
                  {g.nodes.map(n => <NodeCard key={n.key} node={n} onOpen={onOpen} inline />)}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Center({ entity: e }: { entity: Entity }) {
  const status = statusLabel(e);
  const rationale = typeof e.fields?.rationale === "string" ? e.fields.rationale : null;
  const why = rationale ?? (e.summary || null);
  const whyLabel = e.kind === "decision" && rationale ? "Por qué:" : "Resumen:";
  return (
    <div className="hw-center">
      <div className="hw-center-head">
        <span className="hw-kind" style={{ color: kindColor(e.kind) }}>{kindLabel(e.kind, e.subtype)}</span>
        {status && <span className="hw-status" style={{ color: statusColor(status), borderColor: statusColor(status) }}>{status}</span>}
      </div>
      <div className="hw-center-title">{e.title}</div>
      {(e.occurred_at || !NOT_EVENTS.includes(e.kind)) && <div className="hw-muted">{entityDate(e)}</div>}
      {why && <div className="hw-center-why"><span className="hw-muted">{whyLabel} </span>{why}</div>}
      {e.confirmation === "suggested" && <div className="hw-center-flag">Guardado con una duda: está en "Por revisar".</div>}
    </div>
  );
}

function Column({ title, groups, side, empty, onOpen }: {
  title: string; groups: Group[]; side: "left" | "right"; empty: string; onOpen: (id: string) => void;
}) {
  return (
    <div className={`hw-col ${side}`}>
      <div className="hw-section-title">{title}</div>
      {groups.length === 0 && <div className="hw-muted hw-italic">{empty}</div>}
      {groups.map(g => (
        <div key={g.label} className="hw-group">
          <div className="hw-group-label">{g.label}</div>
          {g.nodes.map(n => (
            <div key={n.key} className="hw-node-row">
              {side === "right" && <span className="hw-wire" aria-hidden="true" />}
              <NodeCard node={n} onOpen={onOpen} />
              {side === "left" && <span className="hw-wire" aria-hidden="true" />}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function NodeCard({ node, onOpen, inline = false }: { node: Node; onOpen: (id: string) => void; inline?: boolean }) {
  const cls = inline ? " inline" : "";
  if (node.ref.startsWith("commit:")) {
    const c = node.commit;
    return (
      <div className={`hw-node static${cls}`}>
        <span className="hw-kind" style={{ color: kindColor("commits") }}>Commit</span>
        <span className="hw-node-title">{c ? c.title : node.ref}</span>
        {c && <span className="hw-muted"><span className="hw-sha">{shortSha(c.sha)}</span> · {c.author}</span>}
      </div>
    );
  }
  if (!node.entity) {
    // Deleted or archived since it was linked.
    return (
      <div className={`hw-node static${cls}`}>
        <span className="hw-node-title hw-muted hw-italic">Ya no está disponible</span>
      </div>
    );
  }
  const e = node.entity;
  return (
    <button type="button" className={`hw-node${cls}${node.suggested ? " suggested" : ""}`} onClick={() => onOpen(e.id)}>
      <span className="hw-kind" style={{ color: kindColor(e.kind) }}>{kindLabel(e.kind, e.subtype)}</span>
      <span className="hw-node-title">{e.title}</span>
      <span className="hw-muted">{e.occurred_at ? entityDate(e) : e.kind === "person" || e.kind === "component" ? (e.summary || "") : "sin fecha"}</span>
    </button>
  );
}
