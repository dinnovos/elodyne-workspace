// Small shared UI pieces for modules and people (chips, pickers, initials).

import type { Module, Person } from "../../../lib/types/structure";
import { personHue, personInitials } from "../../../lib/types/structure";
import "./StructureBits.css";

/** Who recorded an entry. Only agent entries get a mark: the user's own work needs none. */
export function ProvenanceBadge({ createdBy, createdByName, agentContext, date }: {
  createdBy?:      string;
  createdByName?:  string | null;
  agentContext?:   string | null;
  date?:           string | null;
}) {
  if (createdBy !== "agent") return null;
  const who  = createdByName || "Claude";
  const when = date ? new Date(date).toLocaleDateString("es", { day: "numeric", month: "short" }) : "";
  const tooltip = [`Registrado por ${who}${when ? ` el ${when}` : ""}`, agentContext].filter(Boolean).join("\n");
  return <span className="sb-provenance" title={tooltip}>{who}</span>;
}

/** Max module chips shown on a task card before collapsing into "+N". */
const MAX_CARD_MODULE_CHIPS = 2;

export function PersonBadge({ person, size = "sm" }: { person: Person; size?: "sm" | "md" }) {
  return (
    <span
      className={`sb-person-badge sb-person-badge--${size}`}
      style={{ "--person-hue": personHue(person.id) } as React.CSSProperties}
      title={person.is_self ? `${person.name} (tú)` : person.name}
    >
      {personInitials(person.name)}
    </span>
  );
}

export function ModuleChips({ moduleIds, modulesById, compact = false }: {
  moduleIds:   string[];
  modulesById: Map<string, Module>;
  compact?:    boolean;
}) {
  const modules = moduleIds.map(id => modulesById.get(id)).filter((m): m is Module => !!m);
  if (modules.length === 0) return null;
  const shown  = compact ? modules.slice(0, MAX_CARD_MODULE_CHIPS) : modules;
  const hidden = modules.length - shown.length;
  return (
    <span className="sb-module-chips">
      {shown.map(m => (
        <span key={m.id} className="sb-module-chip" title={m.description || m.title}>{m.title}</span>
      ))}
      {hidden > 0 && (
        <span className="sb-module-chip sb-module-chip--more" title={modules.slice(shown.length).map(m => m.title).join(", ")}>
          +{hidden}
        </span>
      )}
    </span>
  );
}

/** Multi-select of a project's modules, shown as toggleable chips. */
export function ModulePicker({ modules, selected, onChange }: {
  modules:  Module[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
  }
  return (
    <div className="sb-module-picker" role="group" aria-label="Módulos">
      {modules.map(m => {
        const active = selected.includes(m.id);
        return (
          <button
            key={m.id}
            type="button"
            className={`sb-module-option${active ? " sb-module-option--active" : ""}`}
            aria-pressed={active}
            title={m.description || m.title}
            onClick={() => toggle(m.id)}
          >
            {active ? "✓ " : ""}{m.title}
          </button>
        );
      })}
    </div>
  );
}

/** Single person select; `""` means no person. */
export function PersonPicker({ people, value, onChange, emptyLabel, className }: {
  people:     Person[];
  value:      string;
  onChange:   (id: string) => void;
  emptyLabel: string;
  className?: string;
}) {
  return (
    <select className={className} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {people.map(p => (
        <option key={p.id} value={p.id}>{p.is_self ? `${p.name} (tú)` : p.name}</option>
      ))}
    </select>
  );
}
