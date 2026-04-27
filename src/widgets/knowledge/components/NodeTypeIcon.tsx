import type { NodeType } from "../types";

const ICONS: Record<NodeType, string> = {
  atomic:   "◆",
  research: "🔬",
  project:  "📁",
  daily:    "📅",
  moc:      "🗺",
  person:   "👤",
  concept:  "💡",
};

interface Props {
  type: NodeType;
  className?: string;
}

export function NodeTypeIcon({ type, className }: Props) {
  return (
    <span
      className={className}
      data-node-type={type}
      title={type}
      style={{ color: `var(--kg-node-${type})` }}
    >
      {ICONS[type]}
    </span>
  );
}
