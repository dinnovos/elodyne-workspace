export type NodeType =
  | "atomic"
  | "research"
  | "project"
  | "daily"
  | "moc"
  | "person"
  | "concept"
  | "workflow"
  | "idea"
  | "task"
  | "decision";

export type RelationType =
  | "wikilink"
  | "parent"
  | "child"
  | "related"
  | "cites"
  | "tagged_with"
  | "supports"
  | "contradicts"
  | "supersedes";

export type NodeStatus = "active" | "draft" | "archived" | "superseded";

export type KnowledgeView = "graph" | "explorer" | "node";

export interface KnowledgeTreeNode {
  id:             string;
  title:          string;
  node_type:      string;
  children_count: number;
  children:       KnowledgeTreeNode[];
}

export interface KnowledgeNode {
  id: string;
  title: string;
  node_type: NodeType;
  content: string;
  status: NodeStatus;
  tags: string[];
  aliases: string[];
  properties: Record<string, unknown>;
  project_id?:      string;
  parent_id?:       string;
  created_by:       "user" | "agent";
  created_by_name?: string;
  agent_context?:   string;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeLink {
  id: string;
  from_id: string;
  to_id: string;
  relation_type: string;
  created_at: string;
  metadata?: Record<string, unknown>;
  from_title?: string;
  to_title?: string;
}

export interface KnowledgeStats {
  total_nodes: number;
  total_edges: number;
  by_type: Record<string, number>;
}

export interface GraphData {
  nodes: KnowledgeNode[];
  edges: KnowledgeLink[];
}

// Derived from nodeTypeConfig — do not edit here, edit nodeTypeConfig.ts instead.
export { NODE_TYPE_LABELS } from "./nodeTypeConfig";

export const RELATION_TYPE_LABELS: Record<RelationType, string> = {
  wikilink:    "Wiki Link",
  parent:      "Parent",
  child:       "Child",
  related:     "Related",
  cites:       "Cites",
  tagged_with: "Tagged With",
  supports:    "Supports",
  contradicts: "Contradicts",
  supersedes:  "Supersedes",
};

export const ALL_NODE_TYPES: NodeType[] = [
  "atomic", "research", "project", "daily", "moc", "person", "concept", "workflow", "idea", "task", "decision",
];

export const ALL_RELATION_TYPES: RelationType[] = [
  "wikilink", "parent", "child", "related", "cites", "tagged_with", "supports", "contradicts", "supersedes",
];

export { NODE_TYPE_COLORS } from "./nodeTypeConfig";
