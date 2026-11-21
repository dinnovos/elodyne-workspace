// Modules and author of a knowledge node (decision, note, ...). Changes save immediately,
// like the project selector next to it. The node view reloads through the "knowledge"
// data-changed event the backend broadcasts after the update.

import { useState } from "react";
import { updateNode } from "../api";
import type { KnowledgeNode, NodeType } from "../types";
import { useProjectStructure } from "../../_shared/structure/useProjectStructure";
import { ModulePicker, PersonPicker } from "../../_shared/structure/StructureBits";
import "./NodeStructureEditor.css";

/** Node types that are structure themselves, never members of a module or authored. */
const STRUCTURAL_TYPES = new Set<NodeType>(["project", "module", "person"]);

export function NodeStructureEditor({ node }: { node: KnowledgeNode }) {
  const structure = useProjectStructure(node.project_id ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (STRUCTURAL_TYPES.has(node.node_type)) return null;

  const showModules = !!node.project_id && structure.modules.length > 0;
  if (!showModules && structure.people.length === 0) return null;

  async function save(patch: { module_ids?: string[]; author?: string | null }) {
    setSaving(true);
    setError(null);
    try {
      await updateNode(node.id, patch);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={`nse-root${saving ? " nse-root--saving" : ""}`}>
      <div className="nse-row">
        <span className="nse-label">{node.node_type === "decision" ? "Decidió" : "Autor"}</span>
        <PersonPicker
          className="nv-select nse-person"
          people={structure.people}
          value={node.author_id ?? ""}
          onChange={id => void save({ author: id || null })}
          emptyLabel="Desconocido"
        />
        {node.created_by === "agent" && node.created_by_name && (
          <span className="nse-recorded" title="Quién lo registró">registró {node.created_by_name}</span>
        )}
      </div>
      {showModules && (
        <div className="nse-row">
          <span className="nse-label">Módulos</span>
          <ModulePicker
            modules={structure.modules}
            selected={node.module_ids ?? []}
            onChange={ids => void save({ module_ids: ids })}
          />
        </div>
      )}
      {error && <div className="nse-error" role="alert">{error}</div>}
    </div>
  );
}
