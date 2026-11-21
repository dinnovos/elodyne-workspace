import { apiGet, apiPost, apiPatch, apiDelete } from "../../lib/api/client";
import type {
  KnowledgeNode, KnowledgeLink, KnowledgeStats, GraphData,
  KnowledgeTreeNode, NodeType, NodeStatus, RelationType,
} from "./types";

const BASE = "/api/v1/knowledge";

// ── Types ──────────────────────────────────────────────────────────────────

export interface ListNodesParams {
  limit?: number;
  offset?: number;
  node_type?: NodeType;
  status?: string;
  tag?: string;
  title_contains?: string;
  project_id?: string;
  sort_by?: "updated_at" | "created_at" | "title";
  sort_dir?: "asc" | "desc";
}

export interface CreateNodeBody {
  title: string;
  node_type: NodeType;
  content?: string;
  status?: NodeStatus;
  tags?: string[];
  properties?: Record<string, unknown>;
  project_id?: string;
  parent_id?: string;
}

export interface UpdateNodeBody {
  title?: string;
  content?: string;
  node_type?: NodeType;
  status?: NodeStatus;
  tags?: string[];
  aliases?: string[];
  properties?: Record<string, unknown>;
  project_id?: string;
  parent_id?: string;
  /** Replaces the node's modules (ids of modules in its project). */
  module_ids?: string[];
  /** Person id; `null` clears the author. */
  author?: string | null;
}

export interface CreateLinkBody {
  from_id: string;
  to_id: string;
  relation: RelationType;
}

// ── Node CRUD ──────────────────────────────────────────────────────────────

export const listNodes = async (params?: ListNodesParams): Promise<KnowledgeNode[]> => {
  const res = await apiGet<{ nodes: KnowledgeNode[] }>(
    `${BASE}/nodes`,
    params as Record<string, string | number>,
  );
  return res.nodes;
};

export const createNode = (body: CreateNodeBody) =>
  apiPost<KnowledgeNode>(`${BASE}/nodes`, body);

export const getNode = (id: string) =>
  apiGet<KnowledgeNode>(`${BASE}/nodes/${id}`);

export const updateNode = (id: string, body: UpdateNodeBody) =>
  apiPatch<KnowledgeNode>(`${BASE}/nodes/${id}`, body);

export const archiveNode = (id: string) =>
  apiDelete(`${BASE}/nodes/${id}`);

// ── Links ──────────────────────────────────────────────────────────────────

export const getNodeEdges = async (id: string): Promise<KnowledgeLink[]> => {
  const res = await apiGet<{ edges: KnowledgeLink[] }>(`${BASE}/nodes/${id}/edges`);
  return res.edges;
};

export const getNodeBacklinks = async (id: string): Promise<KnowledgeLink[]> => {
  const res = await apiGet<{ backlinks: KnowledgeLink[] }>(`${BASE}/nodes/${id}/backlinks`);
  return res.backlinks;
};

export const createLink = (body: CreateLinkBody) =>
  apiPost<KnowledgeLink>(`${BASE}/links`, body);

export const deleteLink = (id: string) =>
  apiDelete(`${BASE}/links/${id}`);

// ── Search & Graph ─────────────────────────────────────────────────────────

interface SearchHit { node: KnowledgeNode; score: number; highlights?: string }
export const searchNodes = async (q: string, limit = 20): Promise<KnowledgeNode[]> => {
  const res = await apiGet<{ results: SearchHit[] }>(`${BASE}/search`, { q, limit });
  return res.results.map(r => r.node);
};

export const getFullGraph = (projectId?: string) =>
  apiGet<GraphData>(`${BASE}/graph`, projectId ? { project_id: projectId } : undefined);

export const getLocalGraph = (id: string, depth = 2) =>
  apiGet<GraphData>(`${BASE}/graph/${id}/local`, { depth });

// ── Stats & Daily ──────────────────────────────────────────────────────────

export const getStats = () =>
  apiGet<KnowledgeStats>(`${BASE}/stats`);

export const getDailyNote = (date: string) =>
  apiGet<KnowledgeNode>(`${BASE}/daily/${date}`);

// ── Tree + Inbox ───────────────────────────────────────────────────────────

export const getTree = (depth = 3) =>
  apiGet<KnowledgeTreeNode>(`${BASE}/tree`, { depth });

export const getSubtree = (rootId: string, depth = 3) =>
  apiGet<KnowledgeTreeNode>(`${BASE}/tree`, { root_id: rootId, depth });

export const getInboxNode = () =>
  apiGet<KnowledgeNode>(`${BASE}/inbox`);
