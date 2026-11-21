// Sections of the "Estructura" tab besides modules: the project's decisions and notes
// (filterable by module and person), its people, and its folders.

import { useCallback, useEffect, useState } from "react";
import { confirm } from "../../hooks/useConfirm";
import type { KanbanProject } from "../../lib/types/project";
import type { Person } from "../../lib/types/structure";
import { listNodes } from "../knowledge/api";
import type { KnowledgeNode } from "../knowledge/types";
import { NODE_TYPE_LABELS } from "../knowledge/types";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { ModuleChips, PersonBadge, PersonPicker, ProvenanceBadge } from "../_shared/structure/StructureBits";
import { openInKnowledge } from "../_shared/structure/openInKnowledge";
import { CAN_PICK_FOLDER, pickFolder } from "../_shared/structure/pickFolder";

/**
 * Node types listed as the project's decisions and notes: structure itself is excluded
 * (modules, people) and so are goals, which have their own section. Typed as strings because
 * goals are not part of the knowledge widget's `NodeType`.
 */
export const STRUCTURAL_NODE_TYPES = new Set<string>(["project", "module", "person", "task", "goal"]);
/** Upper bound of nodes fetched for the list; filtering happens client-side. */
const MAX_PROJECT_NODES = 500;

/** Spanish wording for the folder warnings the API returns (in English, for agents). */
function folderWarningText(warning: string, path: string): string {
  if (warning.includes("looks like a code repository")) {
    return `«${path}» parece un repositorio de código. El código solo se gestiona en la carpeta del proyecto: considera convertirla en un proyecto propio.`;
  }
  if (warning.includes("does not exist")) {
    return `«${path}» no existe o no está accesible ahora mismo.`;
  }
  return warning;
}

function splitList(raw: string): string[] {
  return raw.split(",").map(s => s.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Decisions & notes
// ---------------------------------------------------------------------------

export function DecisionsSection({ project, structure }: {
  project:   KanbanProject;
  structure: ProjectStructure;
}) {
  const [nodes, setNodes] = useState<KnowledgeNode[]>([]);
  const [moduleFilter, setModuleFilter] = useState("");
  const [personFilter, setPersonFilter] = useState("");
  const [recordedBy, setRecordedBy] = useState<"" | "agent" | "user">("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const all = await listNodes({ project_id: project.id, limit: MAX_PROJECT_NODES });
      setNodes(all.filter(n => !STRUCTURAL_NODE_TYPES.has(n.node_type)));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [project.id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource === "knowledge" || resource === "modules" || resource === "people" || resource === "*") void load();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [load]);

  const visible = nodes.filter(n =>
    (!moduleFilter || (n.module_ids ?? []).includes(moduleFilter))
    && (!personFilter || n.author_id === personFilter)
    && (!recordedBy || (n.created_by ?? "user") === recordedBy));
  const hasAgentEntries = nodes.some(n => n.created_by === "agent");

  return (
    <section className="ps-section">
      <div className="ps-section-header">
        <div>
          <h3 className="ps-section-title">Decisiones y notas</h3>
          <p className="ps-section-hint">Lo que se ha decidido y documentado en este proyecto, y quién lo decidió.</p>
        </div>
      </div>

      {(structure.modules.length > 0 || structure.people.length > 1 || hasAgentEntries) && nodes.length > 0 && (
        <div className="ps-inline-form ps-filters">
          {structure.modules.length > 0 && (
            <select className="ps-select" aria-label="Filtrar por módulo" value={moduleFilter} onChange={e => setModuleFilter(e.target.value)}>
              <option value="">Todos los módulos</option>
              {structure.modules.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
            </select>
          )}
          {structure.people.length > 1 && (
            <PersonPicker
              className="ps-select"
              people={structure.people}
              value={personFilter}
              onChange={setPersonFilter}
              emptyLabel="Todas las personas"
            />
          )}
          {hasAgentEntries && (
            <select className="ps-select" aria-label="Filtrar por quién lo registró" value={recordedBy}
              onChange={e => setRecordedBy(e.target.value as "" | "agent" | "user")}>
              <option value="">Registrado por cualquiera</option>
              <option value="agent">Solo lo que registró Claude</option>
              <option value="user">Solo lo que registré yo</option>
            </select>
          )}
        </div>
      )}

      {error && <div className="ps-error" role="alert">{error}</div>}
      {nodes.length === 0 && !error && (
        <div className="ps-empty">Aún no hay decisiones ni notas en este proyecto.</div>
      )}
      {nodes.length > 0 && visible.length === 0 && (
        <div className="ps-empty">Nada coincide con los filtros.</div>
      )}

      <ul className="ps-node-list">
        {visible.map(n => {
          const author = n.author_id ? structure.peopleById.get(n.author_id) : undefined;
          return (
            <li key={n.id}>
              <button className="ps-node" onClick={() => openInKnowledge(n.id)} title="Abrir en Knowledge">
                <span className={`ps-node-type ps-node-type--${n.node_type}`}>{NODE_TYPE_LABELS[n.node_type] ?? n.node_type}</span>
                <span className={`ps-node-title${n.status === "superseded" ? " ps-node-title--superseded" : ""}`}>{n.title}</span>
                <ModuleChips moduleIds={n.module_ids ?? []} modulesById={structure.modulesById} compact />
                <ProvenanceBadge createdBy={n.created_by} createdByName={n.created_by_name} agentContext={n.agent_context} date={n.created_at} />
                {author && <PersonBadge person={author} />}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export function PeopleSection({ structure }: { structure: ProjectStructure }) {
  const [showAll, setShowAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const participants = structure.people.filter(p => structure.participantIds.has(p.id));
  const shown = showAll ? structure.people : participants;
  const others = structure.people.length - participants.length;

  return (
    <section className="ps-section">
      <div className="ps-section-header">
        <div>
          <h3 className="ps-section-title">Personas</h3>
          <p className="ps-section-hint">
            Quién participa en el proyecto: quien decidió, hizo o mantiene algo en él. Las personas
            creadas automáticamente vienen de un nombre desconocido; revisa si son duplicados y fusiónalas.
          </p>
        </div>
        {!creating && <button className="ps-btn ps-btn--primary" onClick={() => setCreating(true)}>+ Persona</button>}
      </div>

      {creating && (
        <PersonForm
          submitLabel="Crear"
          onCancel={() => setCreating(false)}
          onSubmit={async fields => { if (await structure.createPerson(fields)) setCreating(false); }}
        />
      )}

      {shown.length === 0 && !creating && (
        <div className="ps-empty">Todavía nadie aparece como autor o responsable en este proyecto.</div>
      )}

      <ul className="ps-module-list">
        {shown.map(p => (
          <PersonRow
            key={p.id}
            person={p}
            structure={structure}
            editing={editingId === p.id}
            onEdit={() => setEditingId(v => (v === p.id ? null : p.id))}
            onDone={() => setEditingId(null)}
          />
        ))}
      </ul>

      {others > 0 && (
        <button className="ps-link-btn" onClick={() => setShowAll(v => !v)}>
          {showAll ? "Ver solo las del proyecto" : `Ver todas las personas (${others} más)`}
        </button>
      )}
    </section>
  );
}

function PersonRow({ person, structure, editing, onEdit, onDone }: {
  person:    Person;
  structure: ProjectStructure;
  editing:   boolean;
  onEdit:    () => void;
  onDone:    () => void;
}) {
  const [mergeInto, setMergeInto] = useState("");
  const mergeTargets = structure.people.filter(p => p.id !== person.id);

  return (
    <li className={`ps-module${editing ? " ps-module--open" : ""}`}>
      <div className="ps-person-row">
        <PersonBadge person={person} size="md" />
        <div className="ps-person-main">
          <span className="ps-person-name">
            {person.name}
            {person.is_self && <span className="ps-tag">tú</span>}
            {person.auto_created && <span className="ps-tag ps-tag--warn">creada automáticamente</span>}
          </span>
          {(person.aliases.length > 0 || person.emails.length > 0) && (
            <span className="ps-person-ids">{[...person.aliases, ...person.emails].join(" · ")}</span>
          )}
        </div>
        <button className="ps-btn" onClick={onEdit}>{editing ? "Cerrar" : "Editar"}</button>
      </div>

      {editing && (
        <div className="ps-editor">
          <PersonForm
            initial={person}
            submitLabel="Guardar"
            onCancel={onDone}
            onSubmit={async fields => { if (await structure.updatePerson(person.id, fields)) onDone(); }}
          />
          {!person.is_self && mergeTargets.length > 0 && (
            <>
              <label className="ps-label">¿Es la misma persona que otra?</label>
              <div className="ps-inline-form">
                <PersonPicker
                  className="ps-select"
                  people={mergeTargets}
                  value={mergeInto}
                  onChange={setMergeInto}
                  emptyLabel="Fusionar con…"
                />
                <button
                  className="ps-btn ps-btn--danger"
                  disabled={!mergeInto}
                  onClick={() => {
                    const target = structure.peopleById.get(mergeInto);
                    if (!target) return;
                    confirm({
                      title: "Fusionar personas",
                      message: `«${person.name}» pasará a ser «${target.name}»: su autoría, lo que mantiene, sus alias y emails pasan a «${target.name}» y «${person.name}» se elimina. No se puede deshacer.`,
                      confirmLabel: "Fusionar",
                      danger: true,
                      onConfirm: () => void structure.mergePeople(person.id, target.id).then(ok => { if (ok) onDone(); }),
                    });
                  }}
                >
                  Fusionar
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function PersonForm({ initial, submitLabel, onSubmit, onCancel }: {
  initial?:    Person;
  submitLabel: string;
  onSubmit:    (fields: { name: string; aliases: string[]; emails: string[] }) => Promise<void>;
  onCancel:    () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [aliases, setAliases] = useState((initial?.aliases ?? []).join(", "));
  const [emails, setEmails] = useState((initial?.emails ?? []).join(", "));

  return (
    <div className="ps-create">
      <input className="ps-input" placeholder="Nombre" value={name} autoFocus onChange={e => setName(e.target.value)} />
      <input className="ps-input" placeholder="Alias o usuarios, separados por comas" value={aliases} onChange={e => setAliases(e.target.value)} />
      <input className="ps-input" placeholder="Emails (p. ej. los de sus commits), separados por comas" value={emails} onChange={e => setEmails(e.target.value)} />
      <div className="ps-actions">
        <button className="ps-btn" onClick={onCancel}>Cancelar</button>
        <button
          className="ps-btn ps-btn--primary"
          disabled={!name.trim()}
          onClick={() => void onSubmit({ name: name.trim(), aliases: splitList(aliases), emails: splitList(emails) })}
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export function FoldersSection({ project, structure }: {
  project:   KanbanProject;
  structure: ProjectStructure;
}) {
  const roots = project.roots ?? [];
  const primary = roots.find(r => r.role === "primary");
  const documents = roots.filter(r => r.role === "documents");
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [label, setLabel] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);

  async function handleAdd() {
    if (!path.trim()) return;
    const added = path.trim();
    const result = await structure.addDocumentsFolder(added, label);
    if (result) {
      setWarnings(result.map(w => folderWarningText(w, added)));
      setPath("");
      setLabel("");
      setAdding(false);
    }
  }

  return (
    <section className="ps-section">
      <div className="ps-section-header">
        <div>
          <h3 className="ps-section-title">Carpetas</h3>
          <p className="ps-section-hint">
            El código vive en la carpeta del proyecto. Si parte de la documentación está en otro sitio
            (p. ej. contratos en una carpeta sincronizada), agrégala aquí. Elodyne nunca escribe en estas carpetas.
          </p>
        </div>
      </div>

      <div className="ps-folder">
        <span className="ps-folder-role">Proyecto</span>
        {primary
          ? <span className="ps-folder-path" title={primary.path}>{primary.path}</span>
          : <span className="ps-hint">Sin carpeta. Asígnala en «Info».</span>}
      </div>

      {documents.map(r => (
        <div key={r.id} className="ps-folder">
          <span className="ps-folder-role">{r.label}</span>
          <span className="ps-folder-path" title={r.path}>{r.path}</span>
          <button
            className="ps-icon-btn"
            aria-label={`Quitar ${r.label}`}
            onClick={() => confirm({
              title: "Quitar carpeta",
              message: `¿Quitar «${r.label}» del proyecto? La carpeta y sus archivos no se tocan.`,
              confirmLabel: "Quitar",
              onConfirm: () => void structure.removeFolder(r.id),
            })}
          >
            ✕
          </button>
        </div>
      ))}

      {warnings.map(w => <div key={w} className="ps-warning">⚠ {w}</div>)}

      {adding ? (
        <div className="ps-create">
          <div className="ps-inline-form">
            <input
              className="ps-input ps-path-glob"
              placeholder="Ruta absoluta de la carpeta"
              value={path}
              autoFocus
              onChange={e => setPath(e.target.value)}
            />
            {CAN_PICK_FOLDER && (
              <button className="ps-btn" onClick={async () => { const p = await pickFolder(); if (p) setPath(p); }}>Examinar…</button>
            )}
          </div>
          <input className="ps-input" placeholder="Nombre (opcional, p. ej. Documentos del cliente)" value={label} onChange={e => setLabel(e.target.value)} />
          <div className="ps-actions">
            <button className="ps-btn" onClick={() => setAdding(false)}>Cancelar</button>
            <button className="ps-btn ps-btn--primary" disabled={!path.trim()} onClick={() => void handleAdd()}>Agregar</button>
          </div>
        </div>
      ) : (
        <button className="ps-link-btn" onClick={() => { setAdding(true); setWarnings([]); }}>+ Agregar carpeta externa</button>
      )}
    </section>
  );
}
