import { useState, useCallback, useEffect, useRef } from "react";
import type {
  KnowledgeNode, KnowledgeLink, KnowledgeStats, GraphData,
  KnowledgeView, NodeType, NodeStatus, RelationType,
} from "./types";
import * as api from "./api";
import { showToast } from "../../hooks/toastStore";

interface KnowledgeState {
  view: KnowledgeView;
  graphData: GraphData | null;
  selectedNode: KnowledgeNode | null;
  selectedEdges: KnowledgeLink[];
  selectedBacklinks: KnowledgeLink[];
  isEditMode: boolean;
  editTitle: string;
  editContent: string;
  editStatus: NodeStatus;
  editType: NodeType;
  editTags: string[];
  isLinkFormOpen: boolean;
  linkQuery: string;
  linkResults: KnowledgeNode[];
  linkTargetId: string;
  linkTargetTitle: string;
  linkRelation: RelationType;
  stats: KnowledgeStats | null;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
}

const INITIAL: KnowledgeState = {
  view: "graph",
  graphData: null,
  selectedNode: null,
  selectedEdges: [],
  selectedBacklinks: [],
  isEditMode: false,
  editTitle: "",
  editContent: "",
  editStatus: "active",
  editType: "atomic",
  editTags: [],
  isLinkFormOpen: false,
  linkQuery: "",
  linkResults: [],
  linkTargetId: "",
  linkTargetTitle: "",
  linkRelation: "related",
  stats: null,
  isLoading: false,
  isSaving: false,
  error: null,
};

/**
 * `projectId` scopes the graph to one project (a project's desktop); `null` shows everything.
 */
export function useKnowledge(userId: string, projectId: string | null = null) {
  const [state, setState] = useState<KnowledgeState>(INITIAL);
  const linkDebounce   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadGenRef     = useRef(0);
  const loadNodeGenRef = useRef(0);
  const stateRef       = useRef(state);
  stateRef.current     = state;

  // ── Loaders ──────────────────────────────────────────────────────────────

  const loadGraph = useCallback(async () => {
    const gen = ++loadGenRef.current;
    setState(s => ({ ...s, isLoading: true, error: null }));
    try {
      const [graphData, globalStats] = await Promise.all([
        api.getFullGraph(projectId ?? undefined),
        projectId ? Promise.resolve(null) : api.getStats(),
      ]);
      if (gen !== loadGenRef.current) return;
      // Scoped: count what is shown, not the whole graph.
      const stats = globalStats ?? {
        total_nodes: graphData.nodes.length,
        total_edges: graphData.edges.length,
        by_type: {},
      };
      setState(s => ({ ...s, graphData, stats, isLoading: false }));
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setState(s => ({ ...s, isLoading: false, error: (err as Error).message }));
    }
  }, [projectId]);

  const loadNode = useCallback(async (id: string) => {
    const gen = ++loadNodeGenRef.current;
    setState(s => ({ ...s, isLoading: true, error: null }));
    try {
      const [node, edges, backlinks] = await Promise.all([
        api.getNode(id),
        api.getNodeEdges(id),
        api.getNodeBacklinks(id),
      ]);
      if (gen !== loadNodeGenRef.current) return;
      setState(s => ({
        ...s,
        selectedNode: node,
        selectedEdges: edges,
        selectedBacklinks: backlinks,
        view: "node",
        isEditMode: true,
        isLinkFormOpen: false,
        editTitle: node.title,
        editContent: node.content ?? "",
        editStatus: node.status,
        editType: node.node_type,
        editTags: [...node.tags],
        isLoading: false,
      }));
    } catch (err) {
      if (gen !== loadNodeGenRef.current) return;
      const msg = (err as Error).message;
      setState(s => ({ ...s, isLoading: false, error: msg }));
      showToast(`Error al abrir nodo: ${msg}`);
    }
  }, []);

  // ── Navigation ────────────────────────────────────────────────────────────

  const setView = useCallback((view: KnowledgeView) => {
    setState(s => ({ ...s, view, error: null }));
    if (view === "graph") void loadGraph();
  }, [loadGraph]);

  const selectNode = useCallback((id: string) => {
    void loadNode(id);
  }, [loadNode]);

  // ── Create node ───────────────────────────────────────────────────────────

  const createNodeDirect = useCallback(async (data: api.CreateNodeBody) => {
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      const node = await api.createNode(data);
      setState(s => ({ ...s, isSaving: false }));
      void loadNode(node.id);
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, [loadNode]);

  // ── Edit node ─────────────────────────────────────────────────────────────

  const setEditMode    = useCallback((v: boolean)     => setState(s => ({ ...s, isEditMode: v })), []);
  const setEditTitle   = useCallback((v: string)      => setState(s => ({ ...s, editTitle: v })), []);
  const setEditContent = useCallback((v: string)      => setState(s => ({ ...s, editContent: v })), []);
  const setEditStatus  = useCallback((v: NodeStatus)  => setState(s => ({ ...s, editStatus: v })), []);
  const setEditType    = useCallback((v: NodeType)    => setState(s => ({ ...s, editType: v })), []);
  const setEditTags    = useCallback((tags: string[]) => setState(s => ({ ...s, editTags: tags })), []);

  const addTag = useCallback((tag: string) => {
    const trimmed = tag.trim().toLowerCase().replace(/^#/, "");
    if (!trimmed) return;
    setState(s => s.editTags.includes(trimmed) ? s : { ...s, editTags: [...s.editTags, trimmed] });
  }, []);

  const removeTag = useCallback((tag: string) => {
    setState(s => ({ ...s, editTags: s.editTags.filter(t => t !== tag) }));
  }, []);

  const saveNode = useCallback(async () => {
    const { selectedNode, editTitle, editContent, editStatus, editTags, editType } = stateRef.current;
    if (!selectedNode) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      const updated = await api.updateNode(selectedNode.id, {
        title: editTitle, content: editContent,
        ...(editType !== "project" ? { node_type: editType } : {}),
        status: editStatus, tags: editTags,
      });
      setState(s => ({
        ...s, selectedNode: updated, isSaving: false,
        editTitle: updated.title, editContent: updated.content ?? "",
        editStatus: updated.status as NodeStatus, editType: updated.node_type as NodeType,
        editTags: [...updated.tags],
      }));
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, []);

  const revertNode = useCallback(() => {
    const { selectedNode } = stateRef.current;
    if (!selectedNode) return;
    setState(s => ({
      ...s,
      editTitle: selectedNode.title, editContent: selectedNode.content ?? "",
      editStatus: selectedNode.status as NodeStatus, editType: selectedNode.node_type as NodeType,
      editTags: [...selectedNode.tags],
    }));
  }, []);

  const archiveCurrentNode = useCallback(async () => {
    const { selectedNode } = stateRef.current;
    if (!selectedNode) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      await api.archiveNode(selectedNode.id);
      setState(s => ({ ...s, isSaving: false, view: "graph", selectedNode: null, error: null }));
      void loadGraph();
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, [loadGraph]);

  // ── Links ─────────────────────────────────────────────────────────────────

  const openLinkForm = useCallback(async () => {
    setState(s => ({
      ...s, isLinkFormOpen: true,
      linkQuery: "", linkResults: [], linkTargetId: "", linkTargetTitle: "", linkRelation: "related",
    }));
    try {
      const recent = await api.listNodes({ limit: 12 });
      setState(s => ({ ...s, linkResults: recent }));
    } catch { /* non-critical */ }
  }, []);

  const closeLinkForm = useCallback(() => setState(s => ({ ...s, isLinkFormOpen: false })), []);

  const setLinkQuery = useCallback((query: string) => {
    setState(s => ({ ...s, linkQuery: query, linkTargetId: "", linkTargetTitle: "" }));
    if (linkDebounce.current) clearTimeout(linkDebounce.current);
    linkDebounce.current = setTimeout(async () => {
      try {
        const results = query.trim()
          ? await api.listNodes({ title_contains: query.trim(), limit: 12 })
          : await api.listNodes({ limit: 12 });
        setState(s => ({ ...s, linkResults: results }));
      } catch { /* ignore */ }
    }, 200);
  }, []);

  const selectLinkTarget = useCallback((id: string, title: string) => {
    setState(s => ({ ...s, linkTargetId: id, linkTargetTitle: title, linkQuery: title, linkResults: [] }));
  }, []);

  const setLinkRelation = useCallback((v: RelationType) => setState(s => ({ ...s, linkRelation: v })), []);

  const submitCreateLink = useCallback(async () => {
    const { selectedNode, linkTargetId, linkRelation } = stateRef.current;
    if (!selectedNode || !linkTargetId) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      await api.createLink({ from_id: selectedNode.id, to_id: linkTargetId, relation: linkRelation });
      const edges = await api.getNodeEdges(selectedNode.id);
      setState(s => ({ ...s, isSaving: false, isLinkFormOpen: false, selectedEdges: edges }));
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, []);

  const deleteLink = useCallback(async (linkId: string) => {
    const { selectedNode } = stateRef.current;
    if (!selectedNode) return;
    try {
      await api.deleteLink(linkId);
      const [edges, backlinks] = await Promise.all([
        api.getNodeEdges(selectedNode.id),
        api.getNodeBacklinks(selectedNode.id),
      ]);
      setState(s => ({ ...s, selectedEdges: edges, selectedBacklinks: backlinks }));
    } catch (err) {
      setState(s => ({ ...s, error: (err as Error).message }));
    }
  }, []);

  // ── Search (Command Palette) ──────────────────────────────────────────────

  const searchNodes = useCallback(async (query: string): Promise<KnowledgeNode[]> => {
    try {
      return query.trim()
        ? await api.searchNodes(query.trim(), 8)
        : await api.listNodes({ limit: 8 });
    } catch {
      return [];
    }
  }, []);

  // ── data.changed listener ─────────────────────────────────────────────────

  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource !== "knowledge" && resource !== "*") return;
      setState(s => {
        if (s.view === "graph") void loadGraph();
        else if (s.view === "node" && s.selectedNode) void loadNode(s.selectedNode.id);
        return s;
      });
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, [loadGraph, loadNode]);

  // ── Initial load ──────────────────────────────────────────────────────────

  useEffect(() => {
    void loadGraph();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, projectId]);

  // ── Cleanup ───────────────────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      if (linkDebounce.current) clearTimeout(linkDebounce.current);
    };
  }, []);

  return {
    state,
    setView, selectNode, loadGraph,
    createNodeDirect,
    setEditMode, setEditTitle, setEditContent, setEditStatus, setEditType, setEditTags,
    addTag, removeTag, saveNode, revertNode, archiveCurrentNode,
    openLinkForm, closeLinkForm, setLinkQuery, selectLinkTarget, setLinkRelation,
    submitCreateLink, deleteLink,
    searchNodes,
  };
}
