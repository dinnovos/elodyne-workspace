export type NodeType =
  | "atomic"
  | "research"
  | "project"
  | "daily"
  | "moc"
  | "person"
  | "concept";

export type RelationType =
  | "wikilink"
  | "parent"
  | "child"
  | "related"
  | "cites"
  | "tagged_with"
  | "supports"
  | "contradicts";

export type NodeStatus = "active" | "draft" | "archived";

export type KnowledgeView = "graph" | "list" | "node";

export interface KnowledgeNode {
  id: string;
  title: string;
  node_type: NodeType;
  content: string;
  status: NodeStatus;
  tags: string[];
  aliases: string[];
  properties: Record<string, string>;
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
  edges: KnowledgeLink[];   // backend field name is "edges", not "links"
}

export const NODE_TYPE_LABELS: Record<NodeType, string> = {
  atomic:   "Atomic",
  research: "Research",
  project:  "Project",
  daily:    "Daily",
  moc:      "Map of Content",
  person:   "Person",
  concept:  "Concept",
};

export const RELATION_TYPE_LABELS: Record<RelationType, string> = {
  wikilink:   "Wiki Link",
  parent:     "Parent",
  child:      "Child",
  related:    "Related",
  cites:      "Cites",
  tagged_with: "Tagged With",
  supports:   "Supports",
  contradicts: "Contradicts",
};

export const ALL_NODE_TYPES: NodeType[] = [
  "atomic", "research", "project", "daily", "moc", "person", "concept",
];

export const ALL_RELATION_TYPES: RelationType[] = [
  "wikilink", "parent", "child", "related", "cites", "tagged_with", "supports", "contradicts",
];

// Colors used in CSS and canvas node rendering
export const NODE_TYPE_COLORS: Record<NodeType, string> = {
  atomic:   "#00e5ff",
  research: "#ce93d8",
  project:  "#ffb74d",
  daily:    "#81c784",
  moc:      "#fff176",
  person:   "#ef9a9a",
  concept:  "#64b5f6",
};
