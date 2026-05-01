import { useState, useEffect, useCallback, useRef } from "react";
import { listNodes, createNode, getLocalGraph } from "../knowledge/api";
import type { KnowledgeNode, GraphData } from "../knowledge/types";

interface State {
  projectNode: KnowledgeNode | null; // the knowledge_node of type "project" for this project
  graph:       GraphData | null;
  loading:     boolean;
  error:       string | null;
}

export function useProjectKnowledge(projectId: string | null) {
  const [state, setState] = useState<State>({
    projectNode: null,
    graph:       null,
    loading:     false,
    error:       null,
  });
  const genRef = useRef(0);

  // Find the knowledge node of type "project" linked to this kanban project,
  // then fetch its local ego-graph (parent + all descendants up to depth 1).
  const fetchGraph = useCallback(async (pid: string) => {
    const gen = ++genRef.current;
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      const nodes = await listNodes({ project_id: pid, node_type: "project", limit: 1 });
      if (gen !== genRef.current) return; // stale — a newer request is in-flight

      const projectNode = nodes[0] ?? null;
      if (!projectNode) {
        setState({ projectNode: null, graph: null, loading: false, error: null });
        return;
      }

      const graph = await getLocalGraph(projectNode.id, 1);
      if (gen !== genRef.current) return;

      setState({ projectNode, graph, loading: false, error: null });
    } catch (e) {
      if (gen !== genRef.current) return;
      setState(s => ({ ...s, loading: false, error: String(e) }));
    }
  }, []);

  useEffect(() => {
    if (!projectId) {
      genRef.current++; // invalidate any in-flight fetch for the previous project
      setState({ projectNode: null, graph: null, loading: false, error: null });
      return;
    }
    void fetchGraph(projectId);
  }, [projectId, fetchGraph]);

  const addNode = useCallback(async (title: string, content: string, pid: string) => {
    return createNode({ title, content, node_type: "atomic", project_id: pid });
  }, []);

  const refreshGraph = useCallback(() => {
    if (projectId) void fetchGraph(projectId);
  }, [projectId, fetchGraph]);

  return {
    projectNode: state.projectNode,
    graph:       state.graph,
    loading:     state.loading,
    error:       state.error,
    addNode,
    refreshGraph,
  };
}
