// "Estructura" tab of a project: its modules — free-form slices of the project (layers,
// folders, algorithms, helpers, cross-cutting features, phases). Modules are optional, live
// only in Elodyne, relate to each other freely and can have maintainers.
// Below the modules: the project's decisions and notes, its people, and its folders.

import { useState } from "react";
import { confirm } from "../../hooks/useConfirm";
import type { KanbanProject } from "../../lib/types/project";
import {
  MODULE_RELATION_LABELS,
  type Module, type ModulePath, type ModuleRelationType,
} from "../../lib/types/structure";
import type { KanbanTask } from "./types";
import type { ProjectStructure } from "../_shared/structure/useProjectStructure";
import { PersonBadge, PersonPicker } from "../_shared/structure/StructureBits";
import { DecisionsSection, FoldersSection, PeopleSection } from "./StructureSections";
import { GoalsSection } from "./GoalsSection";
import { ReviewSection } from "./ReviewSection";
import "./ProjectStructureTab.css";

const RELATION_TYPES = Object.keys(MODULE_RELATION_LABELS) as ModuleRelationType[];

export function ProjectStructureTab({ project, structure, tasks }: {
  project:   KanbanProject;
  structure: ProjectStructure;
  tasks:     KanbanTask[];
}) {
  const [creating, setCreating]   = useState(false);
  const [newTitle, setNewTitle]   = useState("");
  const [newDesc,  setNewDesc]    = useState("");
  const [openId,   setOpenId]     = useState<string | null>(null);

  async function handleCreate() {
    if (!newTitle.trim()) return;
    const ok = await structure.createModule(newTitle.trim(), newDesc);
    if (ok) {
      setNewTitle("");
      setNewDesc("");
      setCreating(false);
    }
  }

  const taskCount = (moduleId: string) => tasks.filter(t => t.module_ids?.includes(moduleId)).length;

  return (
    <div className="ps-root">
      <ReviewSection project={project} structure={structure} />
      <GoalsSection project={project} structure={structure} />

      <section className="ps-section">
        <div className="ps-section-header">
          <div>
            <h3 className="ps-section-title">Módulos</h3>
            <p className="ps-section-hint">
              Partes del proyecto como tú las veas: una capa, una carpeta, un algoritmo, un helper,
              una funcionalidad transversal o una fase. Son opcionales y una tarea puede estar en varios.
            </p>
          </div>
          {!creating && (
            <button className="ps-btn ps-btn--primary" onClick={() => setCreating(true)}>+ Módulo</button>
          )}
        </div>

        {structure.error && (
          <div className="ps-error" role="alert">
            {structure.error}
            <button className="ps-error-close" aria-label="Cerrar" onClick={structure.clearError}>✕</button>
          </div>
        )}

        {creating && (
          <div className="ps-create">
            <input
              className="ps-input"
              placeholder="Nombre del módulo (p. ej. Pagos, Frontend, Helper de moneda)"
              value={newTitle}
              autoFocus
              onChange={e => setNewTitle(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter") void handleCreate();
                if (e.key === "Escape") setCreating(false);
              }}
            />
            <input
              className="ps-input"
              placeholder="Descripción (opcional)"
              value={newDesc}
              onChange={e => setNewDesc(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") void handleCreate(); }}
            />
            <div className="ps-actions">
              <button className="ps-btn" onClick={() => setCreating(false)}>Cancelar</button>
              <button className="ps-btn ps-btn--primary" disabled={!newTitle.trim()} onClick={() => void handleCreate()}>
                Crear
              </button>
            </div>
          </div>
        )}

        {structure.modules.length === 0 && !creating && (
          <div className="ps-empty">
            Este proyecto no tiene módulos. No son necesarios: créalos cuando quieras organizar
            tareas y decisiones por partes.
          </div>
        )}

        <ul className="ps-module-list">
          {structure.modules.map(m => (
            <ModuleCard
              key={m.id}
              module={m}
              project={project}
              structure={structure}
              taskCount={taskCount(m.id)}
              open={openId === m.id}
              onToggle={() => setOpenId(v => (v === m.id ? null : m.id))}
            />
          ))}
        </ul>
      </section>

      <DecisionsSection project={project} structure={structure} />
      <PeopleSection structure={structure} />
      <FoldersSection project={project} structure={structure} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One module: summary row + expandable editor
// ---------------------------------------------------------------------------

function ModuleCard({ module, project, structure, taskCount, open, onToggle }: {
  module:    Module;
  project:   KanbanProject;
  structure: ProjectStructure;
  taskCount: number;
  open:      boolean;
  onToggle:  () => void;
}) {
  const outgoing = structure.relations.filter(r => r.from_id === module.id);
  const incoming = structure.relations.filter(r => r.to_id === module.id);
  const maintainerLinks = structure.maintainers.filter(r => r.to_id === module.id);
  const titleOf = (id: string) => structure.modulesById.get(id)?.title ?? "—";
  const relationLabel = (type: string) => MODULE_RELATION_LABELS[type as ModuleRelationType] ?? type;

  return (
    <li className={`ps-module${open ? " ps-module--open" : ""}`}>
      <button className="ps-module-summary" onClick={onToggle} aria-expanded={open}>
        <span className="ps-module-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span className="ps-module-title">{module.title}</span>
        <span className="ps-module-count">{taskCount} {taskCount === 1 ? "tarea" : "tareas"}</span>
        <span className="ps-module-maintainers">
          {maintainerLinks.map(link => {
            const person = structure.peopleById.get(link.from_id);
            return person ? <PersonBadge key={link.id} person={person} /> : null;
          })}
        </span>
      </button>

      {!open && (module.description || outgoing.length > 0) && (
        <div className="ps-module-preview">
          {module.description && <span className="ps-module-desc">{module.description}</span>}
          {outgoing.map(r => (
            <span key={r.id} className="ps-relation-pill">{relationLabel(r.relation_type)} {titleOf(r.to_id)}</span>
          ))}
        </div>
      )}

      {open && (
        <ModuleEditor
          module={module}
          project={project}
          structure={structure}
          outgoing={outgoing}
          incoming={incoming}
          maintainerLinks={maintainerLinks}
          titleOf={titleOf}
          relationLabel={relationLabel}
        />
      )}
    </li>
  );
}

function ModuleEditor({
  module, project, structure, outgoing, incoming, maintainerLinks, titleOf, relationLabel,
}: {
  module:          Module;
  project:         KanbanProject;
  structure:       ProjectStructure;
  outgoing:        ProjectStructure["relations"];
  incoming:        ProjectStructure["relations"];
  maintainerLinks: ProjectStructure["maintainers"];
  titleOf:         (id: string) => string;
  relationLabel:   (type: string) => string;
}) {
  const roots = project.roots ?? [];
  const [title, setTitle]       = useState(module.title);
  const [description, setDesc]  = useState(module.description);
  const [paths, setPaths]       = useState<ModulePath[]>(module.paths);
  const [relType, setRelType]   = useState<ModuleRelationType>("part_of");
  const [relTarget, setRelTarget] = useState("");
  const [maintainer, setMaintainer] = useState("");

  const dirty = title !== module.title
    || description !== module.description
    || JSON.stringify(paths) !== JSON.stringify(module.paths);

  const otherModules = structure.modules.filter(m => m.id !== module.id);
  const maintainerIds = new Set(maintainerLinks.map(l => l.from_id));
  const availablePeople = structure.people.filter(p => !maintainerIds.has(p.id));

  function setPath(i: number, patch: Partial<ModulePath>) {
    setPaths(prev => prev.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));
  }

  async function save() {
    await structure.updateModule(module.id, {
      title: title.trim(),
      description,
      paths: paths.filter(p => p.glob.trim()).map(p => ({ root: p.root, glob: p.glob.trim() })),
    });
  }

  return (
    <div className="ps-editor">
      <label className="ps-label">Nombre</label>
      <input className="ps-input" value={title} onChange={e => setTitle(e.target.value)} />

      <label className="ps-label">Descripción</label>
      <textarea className="ps-input ps-textarea" rows={2} value={description} onChange={e => setDesc(e.target.value)} />

      <label className="ps-label">Rutas del módulo</label>
      {roots.length === 0 ? (
        <p className="ps-hint">El proyecto no tiene carpeta. Asígnala en «Info» para asociar rutas a este módulo.</p>
      ) : (
        <>
          <p className="ps-hint">Archivos que pertenecen al módulo, p. ej. <code>src/payments/**</code>. Se usarán para asignar documentos automáticamente.</p>
          {paths.map((p, i) => (
            <div key={i} className="ps-path-row">
              {roots.length > 1 && (
                <select className="ps-select ps-path-root" value={p.root} onChange={e => setPath(i, { root: e.target.value })}>
                  {roots.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
              )}
              <input
                className="ps-input ps-path-glob"
                placeholder="src/payments/**"
                value={p.glob}
                onChange={e => setPath(i, { glob: e.target.value })}
              />
              <button className="ps-icon-btn" aria-label="Quitar ruta" onClick={() => setPaths(prev => prev.filter((_, idx) => idx !== i))}>✕</button>
            </div>
          ))}
          <button
            className="ps-link-btn"
            onClick={() => setPaths(prev => [...prev, { root: roots.find(r => r.role === "primary")?.id ?? roots[0].id, glob: "" }])}
          >
            + Añadir ruta
          </button>
        </>
      )}

      <div className="ps-actions">
        <button
          className="ps-btn ps-btn--danger"
          onClick={() => confirm({
            title: "Eliminar módulo",
            message: `¿Eliminar «${module.title}»? Sus tareas y decisiones se conservan; solo dejan de pertenecer a este módulo.`,
            confirmLabel: "Eliminar",
            danger: true,
            onConfirm: () => void structure.deleteModule(module.id),
          })}
        >
          Eliminar
        </button>
        <button className="ps-btn ps-btn--primary" disabled={!dirty || !title.trim()} onClick={() => void save()}>
          Guardar
        </button>
      </div>

      <div className="ps-divider" />

      <label className="ps-label">Relaciones</label>
      {outgoing.length === 0 && incoming.length === 0 && <p className="ps-hint">Sin relaciones con otros módulos.</p>}
      <ul className="ps-rel-list">
        {outgoing.map(r => (
          <li key={r.id} className="ps-rel">
            <span><em>{relationLabel(r.relation_type)}</em> {titleOf(r.to_id)}</span>
            <button className="ps-icon-btn" aria-label="Quitar relación" onClick={() => void structure.removeLink(r)}>✕</button>
          </li>
        ))}
        {incoming.map(r => (
          <li key={r.id} className="ps-rel ps-rel--incoming">
            <span>{titleOf(r.from_id)} <em>{relationLabel(r.relation_type)}</em> este módulo</span>
          </li>
        ))}
      </ul>
      {otherModules.length > 0 && (
        <div className="ps-inline-form">
          <select className="ps-select" value={relType} onChange={e => setRelType(e.target.value as ModuleRelationType)}>
            {RELATION_TYPES.map(t => <option key={t} value={t}>{MODULE_RELATION_LABELS[t]}</option>)}
          </select>
          <select className="ps-select" value={relTarget} onChange={e => setRelTarget(e.target.value)}>
            <option value="">Módulo…</option>
            {otherModules.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
          <button
            className="ps-btn"
            disabled={!relTarget}
            onClick={async () => {
              if (await structure.addLink(module.id, relTarget, relType)) setRelTarget("");
            }}
          >
            Añadir
          </button>
        </div>
      )}

      <label className="ps-label">Lo mantiene</label>
      {maintainerLinks.length === 0 && <p className="ps-hint">Nadie asignado.</p>}
      <ul className="ps-rel-list">
        {maintainerLinks.map(link => {
          const person = structure.peopleById.get(link.from_id);
          return (
            <li key={link.id} className="ps-rel">
              <span className="ps-person">
                {person && <PersonBadge person={person} />}
                {person?.name ?? "—"}
              </span>
              <button className="ps-icon-btn" aria-label="Quitar" onClick={() => void structure.removeLink(link)}>✕</button>
            </li>
          );
        })}
      </ul>
      {availablePeople.length > 0 && (
        <div className="ps-inline-form">
          <PersonPicker
            className="ps-select"
            people={availablePeople}
            value={maintainer}
            onChange={setMaintainer}
            emptyLabel="Persona…"
          />
          <button
            className="ps-btn"
            disabled={!maintainer}
            onClick={async () => {
              if (await structure.addLink(maintainer, module.id, "maintains")) setMaintainer("");
            }}
          >
            Asignar
          </button>
        </div>
      )}
    </div>
  );
}
