import type { NodeType } from "./types";
import { NODE_TYPE_CONFIG } from "./nodeTypeConfig";

interface Props {
  type: NodeType;
  size?: number;
  color?: string;
  className?: string;
}

export function NodeTypeIcon({ type, size = 14, color, className }: Props) {
  const cfg = NODE_TYPE_CONFIG[type];
  if (!cfg) return null;
  const Icon = cfg.icon;
  return (
    <Icon
      size={size}
      color={color ?? cfg.color}
      className={className}
      strokeWidth={1.8}
    />
  );
}
