import { useState, useEffect, useCallback, useRef } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { NodeObject, LinkObject } from "react-force-graph-2d";
import type { GraphData, NodeType } from "../types";
import { NODE_TYPE_COLORS } from "../types";
import * as api from "../api";
import "./LocalGraph.css";

// ── Internal graph node/link shapes ───────────────────────────────────────────

interface FgNode extends NodeObject {
  id: string;
  label: string;
  color: string;
}

interface FgLink extends LinkObject {
  source: string;
  target: string;
}

// ── Props ──────────────────────────────────────────────────────────────────────

interface LocalGraphProps {
  nodeId: string;
  onSelectNode: (id: string) => void;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function LocalGraph({ nodeId, onSelectNode }: LocalGraphProps) {
  const [data, setData] = useState<GraphData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [isOpen, setIsOpen] = useState(true);
  const [canvasBg, setCanvasBg] = useState("#0a0a0f");
  const [width, setWidth] = useState(300);

  const containerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fgRef = useRef<any>(null);

  // ── Fetch graph data ─────────────────────────────────────────────────────────

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setData(null);
    setHasError(false);

    api
      .getLocalGraph(nodeId, 2)
      .then((result) => {
        if (!cancelled) {
          setData(result);
          setIsLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error("[LocalGraph] failed to load:", err);
          setHasError(true);
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [nodeId]);

  // ── Canvas background from CSS var ──────────────────────────────────────────

  useEffect(() => {
    const readBg = () => {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue("--bg-void")
        .trim();
      if (raw) setCanvasBg(raw);
    };

    readBg();

    const observer = new MutationObserver(readBg);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => observer.disconnect();
  }, []);

  // ── Container width via ResizeObserver ───────────────────────────────────────

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });

    observer.observe(el);
    setWidth(el.clientWidth);

    return () => observer.disconnect();
  }, []);

  // ── Build force-graph compatible data ────────────────────────────────────────

  const { fgNodes, fgLinks } = (() => {
    if (!data) return { fgNodes: [], fgLinks: [] };

    const nodeIds = new Set(data.nodes.map((n) => n.id));

    const fgNodes: FgNode[] = data.nodes.map((n) => ({
      id: n.id,
      label: n.title,
      color: NODE_TYPE_COLORS[n.node_type as NodeType] ?? "#888",
    }));

    const fgLinks: FgLink[] = data.edges
      .filter((e) => nodeIds.has(e.from_id) && nodeIds.has(e.to_id))
      .map((e) => ({
        source: e.from_id,
        target: e.to_id,
      }));

    return { fgNodes, fgLinks };
  })();

  const nodeCount = fgNodes.length;
  const isEmpty = !isLoading && (nodeCount === 0 || nodeCount === 1);

  // ── Node painter ──────────────────────────────────────────────────────────────

  const drawNode = useCallback(
    (node: NodeObject, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const fg = node as FgNode;
      const x = fg.x ?? 0;
      const y = fg.y ?? 0;
      const isCenter = fg.id === nodeId;
      const radius = isCenter ? 10 : 6;
      const fontSize = 7 / globalScale;

      // Glow
      ctx.save();
      ctx.shadowColor = fg.color;
      ctx.shadowBlur = isCenter ? 14 : 8;

      // Fill circle
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = fg.color;
      ctx.fill();

      // White ring for center node
      if (isCenter) {
        ctx.strokeStyle = "rgba(255,255,255,0.85)";
        ctx.lineWidth = 2 / globalScale;
        ctx.stroke();
      }

      ctx.restore();

      // Label
      ctx.font = `${fontSize}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.fillText(fg.label, x, y + radius + 2 / globalScale);
    },
    [nodeId]
  );

  // ── Node click ────────────────────────────────────────────────────────────────

  const handleNodeClick = useCallback(
    (node: NodeObject) => {
      const fg = node as FgNode;
      if (fg.id !== nodeId) {
        onSelectNode(fg.id);
      }
    },
    [nodeId, onSelectNode]
  );

  // ── Render ─────────────────────────────────────────────────────────────────────

  return (
    <div className="lg-root">
      {/* Header */}
      <div className="lg-header" onClick={() => setIsOpen((v) => !v)}>
        <span className="lg-header-title">
          Grafo local
          {!isLoading && nodeCount > 0 && (
            <span className="lg-node-count">· {nodeCount} nodos</span>
          )}
        </span>
        <span className={`lg-chevron${isOpen ? " lg-chevron--open" : ""}`}>▲</span>
      </div>

      {/* Body */}
      {isOpen && (
        <>
          {isLoading && (
            <div className="lg-loading">
              <div className="lg-spinner" />
              Cargando grafo local…
            </div>
          )}

          {!isLoading && hasError && (
            <div className="lg-empty">Error al cargar el grafo local</div>
          )}

          {!isLoading && !hasError && isEmpty && (
            <div className="lg-empty">Este nodo no tiene conexiones aún</div>
          )}

          {!isLoading && !hasError && !isEmpty && (
            <div className="lg-canvas" ref={containerRef}>
              <ForceGraph2D
                ref={fgRef}
                width={width}
                height={200}
                backgroundColor={canvasBg}
                graphData={{ nodes: fgNodes, links: fgLinks }}
                nodeCanvasObject={drawNode}
                nodeCanvasObjectMode={() => "replace"}
                nodeLabel=""
                linkLabel=""
                linkColor={() => "rgba(255,255,255,0.18)"}
                linkWidth={1}
                linkDirectionalArrowLength={4}
                linkDirectionalArrowRelPos={1}
                linkCurvature={0.1}
                cooldownTicks={80}
                d3AlphaDecay={0.03}
                d3VelocityDecay={0.4}
                warmupTicks={20}
                minZoom={0.3}
                maxZoom={4}
                enableNodeDrag
                enableZoomInteraction
                onNodeClick={handleNodeClick}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
