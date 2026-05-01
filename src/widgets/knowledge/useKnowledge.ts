import { useState, useCallback, useEffect, useRef } from "react";
import type {
  KnowledgeNode, KnowledgeLink, KnowledgeStats, GraphData,
  KnowledgeView, NodeType, NodeStatus, RelationType,
} from "./types";
import * as api from "./api";
import { showToast } from "../../hooks/toastStore";

interface KnowledgeState {
  view: KnowledgeView;

  // Graph view
  graphData: GraphData | null;

  // List view
  nodes: KnowledgeNode[];
  searchQuery: string;
  filterType: NodeType | "all";
  tagFilter: string | null;        // C2
  listScrollPos: number;           // C1

  // Node view
  selectedNode: KnowledgeNode | null;
  selectedEdges: KnowledgeLink[];
  selectedBacklinks: KnowledgeLink[];

  // Node editor (edit mode in node view)
  isEditMode: boolean;
  editTitle: string;
  editContent: string;
  editStatus: NodeStatus;
  editType: NodeType;
  editTags: string[];

  // Link creation
  isLinkFormOpen: boolean;
  linkQuery: string;
  linkResults: KnowledgeNode[];
  linkTargetId: string;
  linkTargetTitle: string;
  linkRelation: RelationType;

  // Create node form
  isCreateFormOpen: boolean;
  newTitle: string;
  newType: NodeType;
  newContent: string;

  // Global stats
  stats: KnowledgeStats | null;

  // Navigation history (C3)
  navHistory: Array<{ view: KnowledgeView; nodeId?: string }>;
  navIndex: number;

  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
}

const INITIAL: KnowledgeState = {
  view: "graph",
  graphData: null,
  nodes: [],
  searchQuery: "",
  filterType: "all",
  tagFilter: null,         // C2
  listScrollPos: 0,        // C1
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
  isCreateFormOpen: false,
  newTitle: "",
  newType: "atomic",
  newContent: "",
  stats: null,
  navHistory: [{ view: "graph" }],  // C3
  navIndex: 0,                       // C3
  isLoading: false,
  isSaving: false,
  error: null,
};

// C3: helper — push entry to nav history, truncating forward stack
function pushNav(
  history: Array<{ view: KnowledgeView; nodeId?: string }>,
  index: number,
  entry: { view: KnowledgeView; nodeId?: string }
): { navHistory: Array<{ view: KnowledgeView; nodeId?: string }>; navIndex: number } {
  const truncated = history.slice(0, index + 1);
  const last = truncated[truncated.length - 1];
  if (last && last.view === entry.view && last.nodeId === entry.nodeId) {
    return { navHistory: truncated, navIndex: truncated.length - 1 };
  }
  const next = [...truncated, entry];
  const sliced = next.length > 50 ? next.slice(next.length - 50) : next;
  return { navHistory: sliced, navIndex: sliced.length - 1 };
}

export function useKnowledge(userId: string) {
  const [state, setState] = useState<KnowledgeState>(INITIAL);

  const searchDebounce      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linkDebounce        = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isNavigatingHistory = useRef(false);  // C3
  const stateRef            = useRef(state);  // C3
  stateRef.current = state;
  const loadGenRef          = useRef(0);      // generation counter for concurrent load guard

  // ── Loaders ──────────────────────────────────────────────────────────────

  const loadGraph = useCallback(async () => {
    const gen = ++loadGenRef.current;
    setState(s => ({ ...s, isLoading: true, error: null }));
    try {
      const [graphData, stats] = await Promise.all([
        api.getFullGraph(),
        api.getStats(),
      ]);
      if (gen !== loadGenRef.current) return;
      setState(s => ({ ...s, graphData, stats, isLoading: false }));
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setState(s => ({ ...s, isLoading: false, error: (err as Error).message }));
    }
  }, []);

  // C2: loadNodes now accepts tagFilter as 3rd param
  const loadNodes = useCallback(async (query?: string, filterType?: NodeType | "all", tagFilter?: string | null) => {
    const gen = ++loadGenRef.current;
    setState(s => ({ ...s, isLoading: true, error: null }));
    try {
      let nodes: KnowledgeNode[];
      if (tagFilter) {
        nodes = await api.listNodes({
          tag: tagFilter,
          node_type: filterType && filterType !== "all" ? filterType : undefined,
          limit: 60,
        });
      } else if (query && query.trim()) {
        nodes = await api.searchNodes(query.trim());
      } else {
        nodes = await api.listNodes({
          limit: 60,
          node_type: filterType && filterType !== "all" ? filterType : undefined,
        });
      }
      if (gen !== loadGenRef.current) return;
      setState(s => ({ ...s, nodes, isLoading: false }));
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setState(s => ({ ...s, isLoading: false, error: (err as Error).message }));
    }
  }, []);

  const loadNode = useCallback(async (id: string) => {
    setState(s => ({ ...s, isLoading: true, error: null }));
    try {
      const [node, edges, backlinks] = await Promise.all([
        api.getNode(id),
        api.getNodeEdges(id),
        api.getNodeBacklinks(id),
      ]);
      setState(s => {
        // C3: push to nav history unless we're navigating by history
        const navUpdate = isNavigatingHistory.current
          ? {}
          : pushNav(s.navHistory, s.navIndex, { view: "node", nodeId: id });
        return {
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
          ...navUpdate,
        };
      });
    } catch (err) {
      const msg = (err as Error).message;
      setState(s => ({ ...s, isLoading: false, error: msg }));
      showToast(`Error al abrir nodo: ${msg}`);
    }
  }, []);

  // ── Navigation ────────────────────────────────────────────────────────────

  const setView = useCallback((view: KnowledgeView) => {
    setState(s => {
      // C3: push to nav history unless navigating by history
      const navUpdate = isNavigatingHistory.current
        ? {}
        : pushNav(s.navHistory, s.navIndex, { view });
      return { ...s, view, error: null, ...navUpdate };
    });
    if (view === "graph") void loadGraph();
    if (view === "list") void loadNodes("", "all");
  }, [loadGraph, loadNodes]);

  const selectNode = useCallback((id: string) => {
    void loadNode(id);
  }, [loadNode]);

  // C3: goBack with full history support (replaces the old simple version)
  const goBack = useCallback(async () => {
    const s = stateRef.current;
    if (s.navIndex <= 0) return;
    const newIndex = s.navIndex - 1;
    const target = s.navHistory[newIndex];
    isNavigatingHistory.current = true;
    setState(prev => ({ ...prev, navIndex: newIndex }));
    try {
      if (target.view === "node" && target.nodeId) {
        await loadNode(target.nodeId);
      } else {
        setState(prev => ({ ...prev, view: target.view }));
        if (target.view === "graph") void loadGraph();
        if (target.view === "list") void loadNodes(s.searchQuery, s.filterType, s.tagFilter);
      }
    } catch {
      // node no longer exists — stay put
    } finally {
      isNavigatingHistory.current = false;
    }
  }, [loadNode, loadGraph, loadNodes]);

  // C3: goForward
  const goForward = useCallback(async () => {
    const s = stateRef.current;
    if (s.navIndex >= s.navHistory.length - 1) return;
    const newIndex = s.navIndex + 1;
    const target = s.navHistory[newIndex];
    isNavigatingHistory.current = true;
    setState(prev => ({ ...prev, navIndex: newIndex }));
    try {
      if (target.view === "node" && target.nodeId) {
        await loadNode(target.nodeId);
      } else {
        setState(prev => ({ ...prev, view: target.view }));
        if (target.view === "graph") void loadGraph();
        if (target.view === "list") void loadNodes(s.searchQuery, s.filterType, s.tagFilter);
      }
    } catch {
      // node no longer exists
    } finally {
      isNavigatingHistory.current = false;
    }
  }, [loadNode, loadGraph, loadNodes]);

  // ── Search ────────────────────────────────────────────────────────────────

  // C2: setSearchQuery clears tagFilter
  const setSearchQuery = useCallback((query: string) => {
    setState(s => ({ ...s, searchQuery: query, tagFilter: null }));
    if (searchDebounce.current) clearTimeout(searchDebounce.current);
    searchDebounce.current = setTimeout(() => {
      setState(s => { void loadNodes(query, s.filterType, null); return s; });
    }, 300);
  }, [loadNodes]);

  // C2: setFilterType respects active tagFilter
  const setFilterType = useCallback((filterType: NodeType | "all") => {
    setState(s => ({ ...s, filterType }));
    void loadNodes(state.searchQuery, filterType, state.tagFilter);
  }, [loadNodes, state.searchQuery, state.tagFilter]);

  // C2: selectTag — filter list by tag
  const selectTag = useCallback((tag: string) => {
    const cleanTag = tag.replace(/^#/, "");
    setState(s => ({ ...s, tagFilter: cleanTag, searchQuery: "" }));
    void loadNodes("", state.filterType, cleanTag);
  }, [loadNodes, state.filterType]);

  // C2: clearTagFilter
  const clearTagFilter = useCallback(() => {
    setState(s => ({ ...s, tagFilter: null }));
    void loadNodes(state.searchQuery, state.filterType, null);
  }, [loadNodes, state.searchQuery, state.filterType]);

  // C1: saveListScrollPos
  const saveListScrollPos = useCallback((pos: number) => {
    setState(s => ({ ...s, listScrollPos: pos }));
  }, []);

  // ── Create node ───────────────────────────────────────────────────────────

  const setNewTitle   = useCallback((v: string) => setState(s => ({ ...s, newTitle: v })), []);
  const setNewType    = useCallback((v: NodeType) => setState(s => ({ ...s, newType: v })), []);
  const setNewContent = useCallback((v: string) => setState(s => ({ ...s, newContent: v })), []);

  const openCreateForm = useCallback(() => {
    setState(s => ({ ...s, isCreateFormOpen: true, newTitle: "", newType: "atomic", newContent: "" }));
  }, []);

  const closeCreateForm = useCallback(() => {
    setState(s => ({ ...s, isCreateFormOpen: false }));
  }, []);

  const submitCreateNode = useCallback(async () => {
    const { newTitle, newType, newContent } = state;
    if (!newTitle.trim()) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      const node = await api.createNode({
        title: newTitle.trim(),
        node_type: newType,
        content: newContent.trim() || undefined,
        status: "active",
      });
      setState(s => ({ ...s, isSaving: false, isCreateFormOpen: false }));
      void loadNode(node.id);
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, [state, loadNode]);

  // ── Create node (direct — for ListView's own form state) ─────────────────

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

  const setEditMode    = useCallback((v: boolean) => setState(s => ({ ...s, isEditMode: v })), []);
  const setEditTitle   = useCallback((v: string) => setState(s => ({ ...s, editTitle: v })), []);
  const setEditContent = useCallback((v: string) => setState(s => ({ ...s, editContent: v })), []);
  const setEditStatus  = useCallback((v: NodeStatus) => setState(s => ({ ...s, editStatus: v })), []);
  const setEditType    = useCallback((v: NodeType) => setState(s => ({ ...s, editType: v })), []);
  const setEditTags    = useCallback((tags: string[]) => setState(s => ({ ...s, editTags: tags })), []);

  const addTag = useCallback((tag: string) => {
    const trimmed = tag.trim().toLowerCase().replace(/^#/, "");
    if (!trimmed) return;
    setState(s => {
      if (s.editTags.includes(trimmed)) return s;
      return { ...s, editTags: [...s.editTags, trimmed] };
    });
  }, []);

  const removeTag = useCallback((tag: string) => {
    setState(s => ({ ...s, editTags: s.editTags.filter(t => t !== tag) }));
  }, []);

  const saveNode = useCallback(async () => {
    const { selectedNode, editTitle, editContent, editStatus, editTags, editType } = state;
    if (!selectedNode) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      const updated = await api.updateNode(selectedNode.id, {
        title: editTitle,
        content: editContent,
        node_type: editType,
        status: editStatus,
        tags: editTags,
      });
      setState(s => ({
        ...s,
        selectedNode: updated,
        isSaving: false,
        editTitle: updated.title,
        editContent: updated.content ?? "",
        editStatus: updated.status as NodeStatus,
        editType: updated.node_type as NodeType,
        editTags: [...updated.tags],
      }));
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, [state]);

  const revertNode = useCallback(() => {
    const { selectedNode } = state;
    if (!selectedNode) return;
    setState(s => ({
      ...s,
      editTitle:   selectedNode.title,
      editContent: selectedNode.content ?? "",
      editStatus:  selectedNode.status as NodeStatus,
      editType:    selectedNode.node_type as NodeType,
      editTags:    [...selectedNode.tags],
    }));
  }, [state]);

  const archiveCurrentNode = useCallback(async () => {
    const { selectedNode } = state;
    if (!selectedNode) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      await api.archiveNode(selectedNode.id);
      setState(s => ({ ...s, isSaving: false, view: "graph", selectedNode: null, error: null }));
      void loadGraph();
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, [state, loadGraph]);

  // ── Links ─────────────────────────────────────────────────────────────────

  const openLinkForm = useCallback(async () => {
    setState(s => ({
      ...s, isLinkFormOpen: true,
      linkQuery: "", linkResults: [], linkTargetId: "", linkTargetTitle: "",
      linkRelation: "related",
    }));
    try {
      const recent = await api.listNodes({ limit: 12 });
      setState(s => ({ ...s, linkResults: recent }));
    } catch {
      // non-critical
    }
  }, []);

  const closeLinkForm = useCallback(() => {
    setState(s => ({ ...s, isLinkFormOpen: false }));
  }, []);

  const setLinkQuery = useCallback((query: string) => {
    setState(s => ({ ...s, linkQuery: query, linkTargetId: "", linkTargetTitle: "" }));
    if (linkDebounce.current) clearTimeout(linkDebounce.current);
    linkDebounce.current = setTimeout(async () => {
      try {
        const results = query.trim()
          ? await api.listNodes({ title_contains: query.trim(), limit: 12 })
          : await api.listNodes({ limit: 12 });
        setState(s => ({ ...s, linkResults: results }));
      } catch {
        // ignore search errors in link form
      }
    }, 200);
  }, []);

  const selectLinkTarget = useCallback((id: string, title: string) => {
    setState(s => ({ ...s, linkTargetId: id, linkTargetTitle: title, linkQuery: title, linkResults: [] }));
  }, []);

  const setLinkRelation = useCallback((v: RelationType) => {
    setState(s => ({ ...s, linkRelation: v }));
  }, []);

  const submitCreateLink = useCallback(async () => {
    const { selectedNode, linkTargetId, linkRelation } = state;
    if (!selectedNode || !linkTargetId) return;
    setState(s => ({ ...s, isSaving: true, error: null }));
    try {
      await api.createLink({ from_id: selectedNode.id, to_id: linkTargetId, relation: linkRelation });
      const edges = await api.getNodeEdges(selectedNode.id);
      setState(s => ({
        ...s, isSaving: false, isLinkFormOpen: false,
        selectedEdges: edges,
      }));
    } catch (err) {
      setState(s => ({ ...s, isSaving: false, error: (err as Error).message }));
    }
  }, [state]);

  const deleteLink = useCallback(async (linkId: string) => {
    const { selectedNode } = state;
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
  }, [state]);

  // ── Daily note ────────────────────────────────────────────────────────────

  const openDailyNote = useCallback(async () => {
    const today = new Date().toISOString().slice(0, 10);
    setState(s => ({ ...s, isLoading: true, error: null }));
    try {
      const node = await api.getDailyNote(today);
      void loadNode(node.id);
    } catch (err) {
      setState(s => ({ ...s, isLoading: false, error: (err as Error).message }));
    }
  }, [loadNode]);

  // ── Refresh ───────────────────────────────────────────────────────────────

  const refreshAll = useCallback(() => {
    setState(s => {
      const { view, selectedNode, searchQuery, filterType, tagFilter } = s;
      if (view === "graph") void loadGraph();
      else if (view === "list") void loadNodes(searchQuery, filterType, tagFilter);
      else if (view === "node" && selectedNode) void loadNode(selectedNode.id);
      return s;
    });
  }, [loadGraph, loadNodes, loadNode]);

  // ── D1: searchNodes for Command Palette ───────────────────────────────────

  const searchNodes = useCallback(async (query: string): Promise<KnowledgeNode[]> => {
    try {
      if (query.trim()) {
        return await api.searchNodes(query.trim(), 8);
      } else {
        return await api.listNodes({ limit: 8 });
      }
    } catch {
      return [];
    }
  }, []);

  // ── EDP data.changed listener ─────────────────────────────────────────────

  const refreshAllRef = useRef(refreshAll);
  useEffect(() => { refreshAllRef.current = refreshAll; }, [refreshAll]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { resource } = (e as CustomEvent<{ resource: string }>).detail;
      if (resource === "knowledge" || resource === "*") refreshAllRef.current();
    };
    window.addEventListener("elodyne:data-changed", handler);
    return () => window.removeEventListener("elodyne:data-changed", handler);
  }, []);

  // ── Initial load ──────────────────────────────────────────────────────────

  useEffect(() => {
    void loadGraph();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // C3: computed nav flags
  const canGoBack    = state.navIndex > 0;
  const canGoForward = state.navIndex < state.navHistory.length - 1;

  return {
    state,
    // navigation
    setView, selectNode, goBack, goForward, canGoBack, canGoForward,
    // graph
    loadGraph,
    // list
    loadNodes, setSearchQuery, setFilterType,
    // C2: tag filter
    selectTag, clearTagFilter,
    tagFilter: state.tagFilter,
    // C1: scroll persistence
    saveListScrollPos,
    listScrollPos: state.listScrollPos,
    // create node
    openCreateForm, closeCreateForm, setNewTitle, setNewType, setNewContent, submitCreateNode,
    createNodeDirect,
    // node edit
    setEditMode, setEditTitle, setEditContent, setEditStatus, setEditType, setEditTags, addTag, removeTag, saveNode,
    revertNode, archiveCurrentNode,
    // links
    openLinkForm, closeLinkForm, setLinkQuery, selectLinkTarget, setLinkRelation,
    submitCreateLink, deleteLink,
    // daily
    openDailyNote,
    // D1: command palette search
    searchNodes,
    // misc
    refreshAll,
  };
}
