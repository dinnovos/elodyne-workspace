import { Component, useState, useCallback, useMemo, useEffect } from "react";
import type { ReactNode } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useWidgetReport } from "../../canvas/hooks/useWidgetReport";
import { useKnowledge } from "./useKnowledge";
import { GraphView } from "./views/GraphView";
import { ListView } from "./views/ListView";
import { NodeView } from "./views/NodeView";
import { TreeView } from "./views/TreeView";
import { ExplorerView } from "./views/ExplorerView";
import { CommandPalette } from "./components/CommandPalette";
import { apiGet } from "../../lib/api/client";
import { updateNode } from "./api";
import type { Project } from "../../lib/types/project";
import { useDesktopStore } from "../../canvas/layout/store";
import "./KnowledgeWidget.css";

// ── Draft helpers (localStorage) ─────────────────────────────────────────────

const DRAFT_PREFIX = "kg-draft:";

interface DraftData {
  nodeId: string;
  title: string;
  content: string;
  tags: string[];
  timestamp: number;
}

function saveDraft(nodeId: string, title: string, content: string, tags: string[]) {
  try {
    const data: DraftData = { nodeId, title, content, tags, timestamp: Date.now() };
    localStorage.setItem(DRAFT_PREFIX + nodeId, JSON.stringify(data));
  } catch {
    // localStorage unavailable
  }
}

function loadDraft(nodeId: string): DraftData | null {
  try {
    const raw = localStorage.getItem(DRAFT_PREFIX + nodeId);
    if (!raw) return null;
    return JSON.parse(raw) as DraftData;
  } catch {
    return null;
  }
}

function clearDraft(nodeId: string) {
  try {
    localStorage.removeItem(DRAFT_PREFIX + nodeId);
  } catch {
    // ignore
  }
}

class KnowledgeErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state = { error: null };

  static getDerivedStateFromError(err: Error) {
    return { error: err.message };
  }

  componentDidCatch(err: Error) {
    console.error("[KnowledgeWidget] render crash:", err);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 20, color: "#ef9a9a", fontSize: 12 }}>
          <div>Error inesperado en Knowledge</div>
          <div style={{ opacity: 0.6, marginTop: 4 }}>{this.state.error}</div>
          <button
            style={{ marginTop: 10, padding: "4px 12px", cursor: "pointer" }}
            onClick={() => this.setState({ error: null })}
          >
            Reintentar
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function KnowledgeWidget({ id, config }: WidgetProps) {
  const userId = (config.userId as string | undefined) ?? "default";
  const kg = useKnowledge(userId);
  const { state, goBack, goForward, canGoBack, canGoForward, saveListScrollPos, selectTag, searchNodes,
          selectNode, createNodeDirect, loadGraph } = kg;
  const [requestCreate, setRequestCreate] = useState(false);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  // When a node is expanded from the graph popup, show it as a modal
  // overlay on top of the graph instead of navigating away.
  const [graphModal, setGraphModal] = useState(false);

  // B5: derive all unique tags from loaded nodes
  const allGraphTags = useMemo(() => {
    const set = new Set<string>();
    state.nodes.forEach(n => n.tags.forEach(t => set.add(t)));
    return Array.from(set).sort();
  }, [state.nodes]);

  // Projects — fetched once for the node project-link UI
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    apiGet<Project[]>("/api/v1/projects")
      .then(p => { setProjects(p); })
      .catch(err => { console.warn("[KnowledgeWidget] projects fetch failed:", err); });
  }, []);

  const handleUpdateProjectId = useCallback(async (projectId: string | null) => {
    if (!state.selectedNode) return;
    const id = state.selectedNode.id;
    await updateNode(id, { project_id: projectId ?? undefined });
    selectNode(id); // re-fetch the node to reflect updated project_id
  }, [state.selectedNode, selectNode]);

  const handleOpenKanban = useCallback((projectId: string) => {
    const store = useDesktopStore.getState();
    const existing = store.widgets.find(w => w.type === "kanban");
    if (existing) {
      store.bringToFront(existing.id);
      window.dispatchEvent(
        new CustomEvent("kanban:select-project", { detail: { projectId } }),
      );
    } else {
      store.addWidget("kanban", [200, 80], [700, 580], { initialProjectId: projectId });
    }
  }, []);

  // Ctrl+K / Cmd+K — toggle command palette; Escape — close it
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setCmdPaletteOpen(open => !open);
      }
      if (e.key === "Escape") {
        setCmdPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Alt+← / Alt+→ — back/forward navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft")  { e.preventDefault(); void goBack(); }
      if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); void goForward(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [goBack, goForward]);

  // Bridge: refresh when chat creates a node; navigate when user clicks "✓ en KG ↗"
  useEffect(() => {
    // Check for a pending open request stored while this widget was unmounted.
    try {
      const pending = sessionStorage.getItem("kg:pending-open");
      if (pending) {
        sessionStorage.removeItem("kg:pending-open");
        setGraphModal(false);
        selectNode(pending);
      }
    } catch { /* sessionStorage unavailable */ }

    const onCreated = () => { void loadGraph(); };
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ id: string } | null>).detail;
      if (!detail?.id) return;
      try { sessionStorage.removeItem("kg:pending-open"); } catch { /* ignore */ }
      setGraphModal(false);
      selectNode(detail.id);
    };
    window.addEventListener("kg:node-created", onCreated);
    window.addEventListener("kg:open-node",    onOpen);
    return () => {
      window.removeEventListener("kg:node-created", onCreated);
      window.removeEventListener("kg:open-node",    onOpen);
    };
  }, [loadGraph, selectNode]);

  useWidgetReport(id, {
    view:         state.view,
    total_nodes:  state.stats?.total_nodes ?? 0,
    total_edges:  state.stats?.total_edges ?? 0,
    selected_id:  state.selectedNode?.id ?? null,
  });

  const isGraph    = state.view === "graph";
  const isList     = state.view === "list";
  const isTree     = state.view === "tree";
  const isExplorer = state.view === "explorer";
  const isNode     = state.view === "node";

  // Command palette handlers
  const handlePaletteSelect = useCallback((nodeId: string) => {
    setCmdPaletteOpen(false);
    setGraphModal(false);
    selectNode(nodeId);
  }, [selectNode]);

  const handlePaletteCreate = useCallback(async (title: string) => {
    await createNodeDirect({ title, node_type: "atomic", status: "active" });
    setCmdPaletteOpen(false);
  }, [createNodeDirect]);

  // Node selected from graph popup → open as modal overlay, graph stays visible
  const handleGraphExpand = useCallback((id: string) => {
    setGraphModal(true);
    selectNode(id);
  }, [selectNode]);

  // Close the graph modal → go back to graph view
  const handleModalClose = useCallback(() => {
    setGraphModal(false);
    void goBack();
    void loadGraph();
  }, [goBack, loadGraph]);

  return (
    <KnowledgeErrorBoundary>
    <div className="kg-root">
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div className="kg-header">
        <span className="kg-title">
          Knowledge
          {state.stats && (
            <span className="kg-stats">{state.stats.total_nodes} nodos · {state.stats.total_edges} links</span>
          )}
        </span>

        <div className="kg-view-tabs">
          <button
            className={`kg-tab ${isGraph && !graphModal ? "kg-tab--active" : ""}`}
            onClick={() => { setGraphModal(false); kg.setView("graph"); }}
            title="Vista de grafo"
          >
            ⊞
          </button>
          <button
            className={`kg-tab ${isList ? "kg-tab--active" : ""}`}
            onClick={() => { setGraphModal(false); kg.setView("list"); }}
            title="Vista de lista"
          >
            ☰
          </button>
          <button
            className={`kg-tab ${isTree ? "kg-tab--active" : ""}`}
            onClick={() => { setGraphModal(false); kg.setView("tree"); }}
            title="Vista de árbol"
          >
            🌳
          </button>
          <button
            className={`kg-tab ${isExplorer ? "kg-tab--active" : ""}`}
            onClick={() => { setGraphModal(false); kg.setView("explorer"); }}
            title="Explorador"
          >
            🗂
          </button>
          <button
            className={`kg-tab${canGoBack ? "" : " kg-tab--disabled"}`}
            onClick={() => void goBack()}
            title="Atrás (Alt+←)"
            disabled={!canGoBack}
          >
            ←
          </button>
          <button
            className={`kg-tab${canGoForward ? "" : " kg-tab--disabled"}`}
            onClick={() => void goForward()}
            title="Adelante (Alt+→)"
            disabled={!canGoForward}
          >
            →
          </button>
        </div>

        <div className="kg-header-right">
          <button
            className="kg-icon-btn"
            onClick={() => setCmdPaletteOpen(true)}
            title="Buscar nodos (Ctrl+K)"
          >
            🔍
          </button>
          <button
            className="kg-icon-btn"
            onClick={() => { kg.setView("list"); setRequestCreate(true); }}
            title="Nuevo nodo"
          >
            ＋
          </button>
          <button
            className="kg-icon-btn"
            onClick={() => void kg.openDailyNote()}
            title="Nota de hoy"
            disabled={state.isLoading}
          >
            📅
          </button>
          <button
            className="kg-icon-btn"
            onClick={() => void kg.loadGraph()}
            title="Actualizar"
            disabled={state.isLoading}
          >
            {state.isLoading ? <span className="kg-spinner" /> : "↺"}
          </button>
        </div>
      </div>

      {/* ── Error banner ────────────────────────────────────────────────── */}
      {state.error && (
        <div className="kg-error">{state.error}</div>
      )}

      {/* ── Content area ────────────────────────────────────────────────── */}
      <div className="kg-content">

        {/* Graph — stays mounted while modal is open */}
        {(isGraph || (isNode && graphModal)) && (
          <GraphView
            graphData={state.graphData}
            isLoading={state.isLoading && !graphModal}
            onSelectNode={handleGraphExpand}
            onGraphChanged={() => void kg.loadGraph()}
          />
        )}

        {isTree && (
          <TreeView
            onSelectNode={(id) => { kg.setView("node"); kg.selectNode(id); }}
            onCreateNode={(parentId) => {
              kg.setView("list");
              setRequestCreate(true);
              void parentId; // parent_id wiring can be added later via CommandPalette
            }}
          />
        )}

        {isExplorer && (
          <ExplorerView
            onOpenNode={(nodeId) => {
              setGraphModal(false);
              kg.selectNode(nodeId);
            }}
          />
        )}

        {isList && (
          <ListView
            nodes={state.nodes}
            isLoading={state.isLoading}
            searchQuery={state.searchQuery}
            filterType={state.filterType}
            requestCreate={requestCreate}
            onSelectNode={kg.selectNode}
            onSearchChange={kg.setSearchQuery}
            onFilterChange={kg.setFilterType}
            onCreateNode={(data) => kg.createNodeDirect(data)}
            onCreateFormOpened={() => setRequestCreate(false)}
            scrollPos={state.listScrollPos}
            onScrollChange={saveListScrollPos}
            onTagClick={selectTag}
          />
        )}

        {/* NodeView from list navigation — normal full-panel mode */}
        {isNode && !graphModal && (
          <NodeView
            node={state.selectedNode}
            edges={state.selectedEdges}
            backlinks={state.selectedBacklinks}
            isLoading={state.isLoading}
            isSaving={state.isSaving}
            isEditMode={state.isEditMode}
            editTitle={state.editTitle}
            editContent={state.editContent}
            editStatus={state.editStatus}
            editType={state.editType}
            editTags={state.editTags}
            isLinkFormOpen={state.isLinkFormOpen}
            linkQuery={state.linkQuery}
            linkResults={state.linkResults}
            linkTargetId={state.linkTargetId}
            linkTargetTitle={state.linkTargetTitle}
            linkRelation={state.linkRelation}
            onGoBack={() => kg.setView("list")}
            onRevert={kg.revertNode}
            onEditTitle={kg.setEditTitle}
            onEditContent={kg.setEditContent}
            onEditStatus={kg.setEditStatus}
            onEditType={kg.setEditType}
            onAddTag={kg.addTag}
            onRemoveTag={kg.removeTag}
            onSave={() => void kg.saveNode()}
            onArchive={() => void kg.archiveCurrentNode()}
            onOpenLinkForm={kg.openLinkForm}
            onCloseLinkForm={kg.closeLinkForm}
            onSetLinkQuery={kg.setLinkQuery}
            onSelectLinkTarget={kg.selectLinkTarget}
            onSetLinkRelation={kg.setLinkRelation}
            onSubmitLink={() => void kg.submitCreateLink()}
            onDeleteLink={(linkId) => void kg.deleteLink(linkId)}
            onSelectNode={kg.selectNode}
            allGraphTags={allGraphTags}
            onSaveDraft={saveDraft}
            onLoadDraft={loadDraft}
            onClearDraft={clearDraft}
            onSetEditTags={kg.setEditTags}
            projects={projects}
            onUpdateProjectId={(id) => void handleUpdateProjectId(id)}
            onOpenKanban={handleOpenKanban}
          />
        )}

        {/* NodeView as modal overlay on top of the graph */}
        {isNode && graphModal && (
          <div className="kg-modal-backdrop">
            <div className="kg-modal-panel">
              <button
                className="kg-modal-close"
                onClick={handleModalClose}
                title="Cerrar"
              >
                ✕
              </button>
              <NodeView
                node={state.selectedNode}
                edges={state.selectedEdges}
                backlinks={state.selectedBacklinks}
                isLoading={state.isLoading}
                isSaving={state.isSaving}
                isEditMode={state.isEditMode}
                editTitle={state.editTitle}
                editContent={state.editContent}
                editStatus={state.editStatus}
                editType={state.editType}
                editTags={state.editTags}
                isLinkFormOpen={state.isLinkFormOpen}
                linkQuery={state.linkQuery}
                linkResults={state.linkResults}
                linkTargetId={state.linkTargetId}
                linkTargetTitle={state.linkTargetTitle}
                linkRelation={state.linkRelation}
                onGoBack={handleModalClose}
                onRevert={kg.revertNode}
                onEditTitle={kg.setEditTitle}
                onEditContent={kg.setEditContent}
                onEditStatus={kg.setEditStatus}
                onEditType={kg.setEditType}
                onAddTag={kg.addTag}
                onRemoveTag={kg.removeTag}
                onSave={() => void kg.saveNode()}
                onArchive={() => void kg.archiveCurrentNode()}
                onOpenLinkForm={kg.openLinkForm}
                onCloseLinkForm={kg.closeLinkForm}
                onSetLinkQuery={kg.setLinkQuery}
                onSelectLinkTarget={kg.selectLinkTarget}
                onSetLinkRelation={kg.setLinkRelation}
                onSubmitLink={() => void kg.submitCreateLink()}
                onDeleteLink={(linkId) => void kg.deleteLink(linkId)}
                onSelectNode={(nodeId) => { kg.selectNode(nodeId); }}
                allGraphTags={allGraphTags}
                onSaveDraft={saveDraft}
                onLoadDraft={loadDraft}
                onClearDraft={clearDraft}
                onSetEditTags={kg.setEditTags}
                projects={projects}
                onUpdateProjectId={(id) => void handleUpdateProjectId(id)}
                onOpenKanban={handleOpenKanban}
              />
            </div>
          </div>
        )}

        {cmdPaletteOpen && (
          <CommandPalette
            isOpen={cmdPaletteOpen}
            onClose={() => setCmdPaletteOpen(false)}
            onSelectNode={handlePaletteSelect}
            onCreateNode={handlePaletteCreate}
            searchFn={searchNodes}
          />
        )}

      </div>
    </div>
    </KnowledgeErrorBoundary>
  );
}
