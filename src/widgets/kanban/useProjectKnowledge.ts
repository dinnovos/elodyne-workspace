import { useState, useEffect, useCallback } from "react";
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

  // Find the knowledge node of type "project" linked to this kanban project,
  // then fetch its local ego-graph (parent + all descendants up to depth 3).
  const fetchGraph = useCallback(async (pid: string) => {
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      // 1. Find the project knowledge node
      const nodes = await listNodes({ project_id: pid, node_type: "project", limit: 1 });
      const projectNode = nodes[0] ?? null;

      if (!projectNode) {
        setState({ projectNode: null, graph: null, loading: false, error: null });
        return;
      }

      // 2. Fetch local ego-graph: project node + direct parent + direct children (depth 1)
      const graph = await getLocalGraph(projectNode.id, 1);
      setState({ projectNode, graph, loading: false, error: null });
    } catch (e) {
      setState(s => ({ ...s, loading: false, error: String(e) }));
    }
  }, []);

  useEffect(() => {
    if (!projectId) {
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
