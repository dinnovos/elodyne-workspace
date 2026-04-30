import { useEffect, useRef, useCallback, useState, useMemo } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { NodeObject, LinkObject } from "react-force-graph-2d";
import type { GraphData, NodeType, KnowledgeNode } from "../types";
import { NODE_TYPE_COLORS, NODE_TYPE_LABELS } from "../types";
import * as api from "../api";
import "./GraphView.css";

interface Props {
  graphData: GraphData | null;
  isLoading: boolean;
  onSelectNode: (id: string) => void;
  onGraphChanged?: () => void;
}

interface FGNode extends NodeObject {
  id: string;
  label: string;
  nodeType: NodeType;
  color: string;
  connectionCount: number;
  radius: number;
  createdAt: string;
  updatedAt: string;
  createdBy: "user" | "agent";
  createdByName?: string;
  agentContext?: string;
}

interface FGLink extends LinkObject {
  id: string;
  source: string;
  target: string;
  relation: string;
}

interface FGData {
  nodes: FGNode[];
  links: FGLink[];
}

interface PopupState {
  nodeId: string;
  x: number;
  y: number;
  node: KnowledgeNode | null;
  loading: boolean;
  color: string;
}

interface HoverBtn {
  x: number;
  y: number;
  nodeId: string;
  nodeTitle: string;
  nodeColor: string;
}

interface QuickCreate {
  linkedToId: string;
  linkedToTitle: string;
  x: number;
  y: number;
}

const NODE_RADIUS  = 8;
const GLOW_RADIUS  = 14;
const DIM_OPACITY  = 0.08;
const POPUP_W      = 268;
const POPUP_H_EST  = 200;

const LABEL_HIDE_BELOW   = 0.5;
const LABEL_DETAIL_ABOVE = 2.2;
const MS_DAY   =          86_400_000;
const MS_WEEK  = 7  * MS_DAY;
const MS_MONTH = 30 * MS_DAY;

function getNodeAge(createdAt: string): number {
  return Date.now() - new Date(createdAt).getTime();
}

function getTimeSinceUpdate(updatedAt: string): number {
  return Date.now() - new Date(updatedAt).getTime();
}

function isUpdatedToday(updatedAt: string): boolean {
  const today   = new Date();
  const updated = new Date(updatedAt);
  return today.getFullYear() === updated.getFullYear()
    && today.getMonth()       === updated.getMonth()
    && today.getDate()        === updated.getDate();
}

function stripMarkdown(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]+`/g, "")
    .replace(/!\[.*?\]\(.*?\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/#{1,6}\s+/g, "")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/\n{2,}/g, " ")
    .replace(/\n/g, " ")
    .trim();
}

// Draws the shape path for a node — call ctx.fill()/stroke() after.
function pathNodeShape(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, r: number,
  nodeType: NodeType,
) {
  ctx.beginPath();
  switch (nodeType) {
    case "atomic": {
      // Diamond (square rotated 45°)
      const d = r * 1.1;
      ctx.moveTo(x,     y - d);
      ctx.lineTo(x + d, y    );
      ctx.lineTo(x,     y + d);
      ctx.lineTo(x - d, y    );
      ctx.closePath();
      break;
    }
    case "research": {
      // Equilateral triangle, point up
      ctx.moveTo(x,            y - r);
      ctx.lineTo(x + r * 0.866, y + r * 0.5);
      ctx.lineTo(x - r * 0.866, y + r * 0.5);
      ctx.closePath();
      break;
    }
    case "project": {
      // Rounded square
      const s  = r * 0.82;
      const cr = r * 0.22;
      ctx.moveTo(x - s + cr, y - s);
      ctx.lineTo(x + s - cr, y - s);
      ctx.arcTo(x + s, y - s, x + s, y - s + cr, cr);
      ctx.lineTo(x + s, y + s - cr);
      ctx.arcTo(x + s, y + s, x + s - cr, y + s, cr);
      ctx.lineTo(x - s + cr, y + s);
      ctx.arcTo(x - s, y + s, x - s, y + s - cr, cr);
      ctx.lineTo(x - s, y - s + cr);
      ctx.arcTo(x - s, y - s, x - s + cr, y - s, cr);
      ctx.closePath();
      break;
    }
    case "moc": {
      // Hexagon (flat-top)
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = x + r * Math.cos(a);
        const py = y + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case "person": {
      // Pentagon, point up
      for (let i = 0; i < 5; i++) {
        const a  = (2 * Math.PI / 5) * i - Math.PI / 2;
        const px = x + r * Math.cos(a);
        const py = y + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case "daily":
    case "concept":
    default:
      ctx.arc(x, y, r, 0, Math.PI * 2);
  }
}

export function GraphView({ graphData, isLoading, onSelectNode, onGraphChanged }: Props) {
  const containerRef  = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fgRef         = useRef<any>(null);
  const hideTimer     = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [dims, setDims]           = useState({ w: 0, h: 0 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [canvasBg, setCanvasBg]   = useState("#0a0a0f");
  const isLightThemeRef           = useRef(false);

  // Popup (quick-view on click)
  const [popup, setPopup]               = useState<PopupState | null>(null);
  const [popupVisible, setPopupVisible] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting]       = useState(false);

  // Graph type filters
  const [hiddenTypes, setHiddenTypes] = useState<Set<NodeType>>(new Set());

  // Hover "+" button
  const [hoverBtn, setHoverBtn]   = useState<HoverBtn | null>(null);

  // Quick create form
  const [quickCreate, setQuickCreate]   = useState<QuickCreate | null>(null);
  const [quickTitle, setQuickTitle]     = useState("");
  const [isCreating, setIsCreating]     = useState(false);
  const quickInputRef  = useRef<HTMLInputElement>(null);
  const colorInputRef  = useRef<HTMLInputElement>(null);
  const [localColor, setLocalColor] = useState<string | null>(null);

  const neighborSet    = useRef<Set<string>>(new Set());
  const connectedLinks = useRef<Set<string>>(new Set());
  const onSelectRef    = useRef(onSelectNode);
  onSelectRef.current  = onSelectNode;

  // ── Connection count map ─────────────────────────────────────────────────────

  const connectionCountMap = useMemo<Map<string, number>>(() => {
    const map = new Map<string, number>();
    for (const edge of graphData?.edges ?? []) {
      map.set(edge.from_id, (map.get(edge.from_id) ?? 0) + 1);
      map.set(edge.to_id,   (map.get(edge.to_id)   ?? 0) + 1);
    }
    return map;
  }, [graphData?.edges]);

  // ── Has any node edited today (controls autoPauseRedraw) ────────────────────

  const hasEditedToday = useMemo(
    () => graphData?.nodes.some(n => isUpdatedToday(n.updated_at)) ?? false,
    [graphData?.nodes],
  );

  // ── FG data (replaces useState+useEffect pattern) ───────────────────────────

  const fgData = useMemo<FGData>(() => {
    if (!graphData) return { nodes: [], links: [] };
    const nodeSet = new Set(graphData.nodes.map(n => n.id));
    return {
      nodes: graphData.nodes.map(n => {
        const count = connectionCountMap.get(n.id) ?? 0;
        return {
          id:             n.id,
          label:          n.title,
          nodeType:       n.node_type as NodeType,
          color:          n.properties?.custom_color ?? NODE_TYPE_COLORS[n.node_type as NodeType] ?? "#888888",
          connectionCount: count,
          radius:         count > 5 ? NODE_RADIUS * 1.25 : NODE_RADIUS,
          createdAt:      n.created_at,
          updatedAt:      n.updated_at,
          createdBy:      n.created_by ?? "user",
          createdByName:  n.created_by_name,
          agentContext:   n.agent_context,
        };
      }),
      links: graphData.edges
        .filter(e => nodeSet.has(e.from_id) && nodeSet.has(e.to_id))
        .map(e => ({
          id:       e.id,
          source:   e.from_id,
          target:   e.to_id,
          relation: e.relation_type,
        })),
    };
  }, [graphData, connectionCountMap]);

  // ── Filtered graph data ──────────────────────────────────────────────────────

  const filteredFgData = useMemo(() => {
    if (hiddenTypes.size === 0) return fgData;
    const visibleIds = new Set(
      fgData.nodes.filter(n => !hiddenTypes.has(n.nodeType)).map(n => n.id)
    );
    return {
      nodes: fgData.nodes.filter(n => !hiddenTypes.has(n.nodeType)),
      links: fgData.links.filter(l => {
        const src = typeof l.source === "object" ? (l.source as FGNode).id : l.source;
        const tgt = typeof l.target === "object" ? (l.target as FGNode).id : l.target;
        return visibleIds.has(src) && visibleIds.has(tgt);
      }),
    };
  }, [fgData, hiddenTypes]);

  // ── Resize observer ──────────────────────────────────────────────────────────

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setDims({ w: width, h: height });
    });
    ro.observe(el);
    setDims({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // ── Theme-aware canvas background ────────────────────────────────────────────

  useEffect(() => {
    const readTheme = () => {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue("--bg-void").trim();
      if (raw) setCanvasBg(raw);
      isLightThemeRef.current = document.documentElement.classList.contains("theme-light");
    };
    readTheme();
    const mo = new MutationObserver(readTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);

  // ── Neighbor set on hover ────────────────────────────────────────────────────

  useEffect(() => {
    if (!hoveredId) {
      neighborSet.current = new Set();
      connectedLinks.current = new Set();
      return;
    }
    const nb = new Set<string>();
    const cl = new Set<string>();
    nb.add(hoveredId);
    for (const link of fgData.links) {
      const src = typeof link.source === "object" ? (link.source as FGNode).id : link.source;
      const tgt = typeof link.target === "object" ? (link.target as FGNode).id : link.target;
      if (src === hoveredId || tgt === hoveredId) {
        nb.add(src); nb.add(tgt); cl.add(link.id);
      }
    }
    neighborSet.current = nb;
    connectedLinks.current = cl;
  }, [hoveredId, fgData.links]);

  // Auto-focus quick create input
  useEffect(() => {
    if (quickCreate) {
      setTimeout(() => quickInputRef.current?.focus(), 50);
    }
  }, [quickCreate]);

  // ── Popup ────────────────────────────────────────────────────────────────────

  const closePopup = useCallback(() => {
    setPopupVisible(false);
    setTimeout(() => setPopup(null), 160);
  }, []);

  const openPopup = useCallback(async (node: FGNode, screenX: number, screenY: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const rawX = screenX - rect.left;
    const rawY = screenY - rect.top;
    const x = rawX + POPUP_W + 16 > dims.w ? rawX - POPUP_W - 16 : rawX + 16;
    const y = Math.min(Math.max(rawY - 40, 8), dims.h - POPUP_H_EST - 8);

    setPopup({ nodeId: node.id, x, y, node: null, loading: true, color: node.color });
    setPopupVisible(false);
    setConfirmDelete(false);
    requestAnimationFrame(() => requestAnimationFrame(() => setPopupVisible(true)));

    try {
      const full = await api.getNode(node.id);
      setPopup(prev => prev?.nodeId === node.id ? { ...prev, node: full, loading: false } : prev);
    } catch {
      setPopup(prev => prev?.nodeId === node.id ? { ...prev, loading: false } : prev);
    }
  }, [dims.w, dims.h]);

  // ── Hover button logic ───────────────────────────────────────────────────────

  const showHoverBtn = useCallback((node: FGNode) => {
    if (!fgRef.current || node.x === undefined || node.y === undefined) return;
    const screen = fgRef.current.graph2ScreenCoords(node.x, node.y) as { x: number; y: number };
    setHoverBtn({
      x: screen.x,
      y: screen.y,
      nodeId: node.id,
      nodeTitle: node.label,
      nodeColor: node.color,
    });
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      setHoveredId(null);
      setHoverBtn(null);
      document.body.style.cursor = "default";
    }, 350);
  }, []);

  const cancelHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  // ── Color change handlers ────────────────────────────────────────────────────

  const handleColorSave = useCallback(async (hex: string) => {
    if (!popup?.node) return;
    try {
      const updated = await api.updateNode(popup.nodeId, {
        properties: { ...popup.node.properties, custom_color: hex },
      });
      setPopup(prev => prev ? { ...prev, color: hex, node: updated } : null);
      setLocalColor(null);
      onGraphChanged?.();
    } catch (err) {
      console.error("color update failed:", err);
    }
  }, [popup, onGraphChanged]);

  const handleColorReset = useCallback(async () => {
    if (!popup?.node) return;
    const { custom_color: _, ...rest } = popup.node.properties ?? {};
    try {
      const updated = await api.updateNode(popup.nodeId, { properties: rest });
      const defaultColor = NODE_TYPE_COLORS[popup.node.node_type as NodeType] ?? "#888888";
      setPopup(prev => prev ? { ...prev, color: defaultColor, node: updated } : null);
      setLocalColor(null);
      onGraphChanged?.();
    } catch (err) {
      console.error("color reset failed:", err);
    }
  }, [popup, onGraphChanged]);

  // ── Canvas event handlers ────────────────────────────────────────────────────

  const handleNodeHover = useCallback((node: NodeObject | null) => {
    if (quickCreate) return; // don't change hover state while form is open
    cancelHide();
    if (node) {
      const n = node as FGNode;
      setHoveredId(n.id);
      document.body.style.cursor = "pointer";
      showHoverBtn(n);
    } else {
      scheduleHide();
    }
  }, [quickCreate, cancelHide, scheduleHide, showHoverBtn]);

  const handleBackgroundClick = useCallback(() => {
    closePopup();
    setQuickCreate(null);
    setQuickTitle("");
  }, [closePopup]);

  const handleNodeClick = useCallback((node: NodeObject, _event: MouseEvent) => {
    const n = node as FGNode;
    closePopup();
    onSelectRef.current(n.id);
  }, [closePopup]);

  const handleExpand = useCallback(() => {
    if (!popup) return;
    onSelectRef.current(popup.nodeId);
    setPopup(null);
    setPopupVisible(false);
  }, [popup]);

  const handleDeleteConfirmed = useCallback(async () => {
    if (!popup) return;
    setIsDeleting(true);
    try {
      await api.archiveNode(popup.nodeId);
      setPopup(null);
      setPopupVisible(false);
      setConfirmDelete(false);
      onGraphChanged?.();
    } catch (err) {
      console.error("delete node failed:", err);
    } finally {
      setIsDeleting(false);
    }
  }, [popup, onGraphChanged]);

  // ── Quick create ─────────────────────────────────────────────────────────────

  const openQuickCreate = useCallback(() => {
    if (!hoverBtn) return;
    cancelHide();
    setHoverBtn(null);
    // Position form near the button, smart placement
    const formW = 240;
    const formH = 110;
    const x = Math.min(Math.max(hoverBtn.x - formW / 2, 8), dims.w - formW - 8);
    const y = Math.min(Math.max(hoverBtn.y + 20, 8), dims.h - formH - 8);
    setQuickCreate({ linkedToId: hoverBtn.nodeId, linkedToTitle: hoverBtn.nodeTitle, x, y });
    setQuickTitle("");
  }, [hoverBtn, cancelHide, dims]);

  const submitQuickCreate = useCallback(async () => {
    if (!quickCreate || !quickTitle.trim()) return;
    setIsCreating(true);
    try {
      const newNode = await api.createNode({
        title: quickTitle.trim(),
        node_type: "atomic",
        status: "active",
      });
      await api.createLink({
        from_id: quickCreate.linkedToId,
        to_id: newNode.id,
        relation: "related",
      });
      setQuickCreate(null);
      setQuickTitle("");
      onGraphChanged?.();
    } catch (err) {
      console.error("quick create failed:", err);
    } finally {
      setIsCreating(false);
    }
  }, [quickCreate, quickTitle, onGraphChanged]);

  const cancelQuickCreate = useCallback(() => {
    setQuickCreate(null);
    setQuickTitle("");
    setHoveredId(null);
    setHoverBtn(null);
  }, []);

  // ── Canvas draw ──────────────────────────────────────────────────────────────

  const drawNode = useCallback(
    (node: NodeObject, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const n           = node as FGNode;
      const x           = n.x ?? 0;
      const y           = n.y ?? 0;
      const color       = n.color;
      const radius      = n.radius ?? NODE_RADIUS;
      const isHovered   = n.id === hoveredId;
      const isPopupNode = n.id === popup?.nodeId;
      const isNeighbor  = hoveredId ? neighborSet.current.has(n.id) : false;
      const isDimmed    = hoveredId !== null && !isNeighbor;

      // Temporal state (uses precomputed fields in FGNode)
      const ageMs   = getNodeAge(n.createdAt ?? new Date().toISOString());
      const staleMs = getTimeSinceUpdate(n.updatedAt ?? new Date().toISOString());
      const isNew   = ageMs < MS_WEEK;
      const isStale = staleMs > MS_MONTH;
      const isEdited = isUpdatedToday(n.updatedAt ?? "") && ageMs >= MS_DAY;

      // Alpha: stale nodes are slightly dimmed unless hovered/selected
      const baseAlpha = isStale && !isHovered && !isPopupNode ? 0.55 : 1.0;
      ctx.globalAlpha = isDimmed ? DIM_OPACITY : baseAlpha;

      // === Pulsing ring for nodes edited today (but not brand-new) ===
      if (isEdited && !isDimmed) {
        const pulse       = (Math.sin(Date.now() / 400) + 1) / 2;
        const pulseRadius = radius + 2.5 + pulse * 2.5;
        const pulseAlpha  = 0.15 + pulse * 0.4;
        ctx.beginPath();
        ctx.arc(x, y, pulseRadius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(74, 222, 128, ${pulseAlpha})`;
        ctx.lineWidth   = 1.5 / globalScale;
        ctx.stroke();
      }

      // === Glow (keep existing logic) ===
      if (isHovered || isNeighbor || isPopupNode) {
        const glowSize = (isHovered || isPopupNode) ? GLOW_RADIUS * 1.4 : GLOW_RADIUS;
        const grad = ctx.createRadialGradient(x, y, radius * 0.5, x, y, glowSize);
        grad.addColorStop(0, color + "66");
        grad.addColorStop(1, color + "00");
        ctx.beginPath();
        ctx.arc(x, y, glowSize, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // === Main shape ===
      pathNodeShape(ctx, x, y, radius, n.nodeType);
      ctx.fillStyle = color;
      ctx.fill();

      // Inner ring for "concept" nodes (double-circle effect)
      if (n.nodeType === "concept" && !isDimmed) {
        ctx.beginPath();
        ctx.arc(x, y, radius * 0.48, 0, Math.PI * 2);
        ctx.strokeStyle = isLightThemeRef.current ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.30)";
        ctx.lineWidth   = 1.2;
        ctx.stroke();
      }

      // === Ring for popup/hover node ===
      if (isPopupNode) {
        pathNodeShape(ctx, x, y, radius + 3, n.nodeType);
        ctx.strokeStyle = color + "dd";
        ctx.lineWidth   = 2;
        ctx.stroke();
      } else if (isHovered) {
        pathNodeShape(ctx, x, y, radius + 2.5, n.nodeType);
        ctx.strokeStyle = isLightThemeRef.current ? "rgba(0,0,0,0.70)" : "rgba(255,255,255,0.85)";
        ctx.lineWidth   = 1.5;
        ctx.stroke();
      }

      // === Connection count badge (top-right corner) ===
      const connCount = n.connectionCount ?? 0;
      if (connCount > 0 && !isDimmed) {
        const badgeR     = 4.5 / globalScale;
        const badgeX     = x + radius * 0.72;
        const badgeY     = y - radius * 0.72;
        const badgeColor = connCount >= 10 ? "#ff6b35"
                         : connCount >= 5  ? "#ffd60a"
                         : isLightThemeRef.current    ? "rgba(0,0,0,0.72)"
                                           : "rgba(255,255,255,0.9)";
        ctx.beginPath();
        ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = badgeColor;
        ctx.fill();

        const badgeFontSize = Math.max(3, 3.5 / globalScale);
        ctx.font          = `700 ${badgeFontSize}px sans-serif`;
        ctx.textAlign     = "center";
        ctx.textBaseline  = "middle";
        ctx.fillStyle     = connCount >= 5 ? "#000" : "#0a0a0f";
        ctx.fillText(connCount > 99 ? "99+" : String(connCount), badgeX, badgeY);
      }

      // === Agent badge (top-left corner, accent ✦) ===
      if (n.createdBy === "agent" && !isDimmed) {
        const abx = x - radius * 0.72;
        const aby = y - radius * 0.72;
        const abR = 4.5 / globalScale;
        ctx.beginPath();
        ctx.arc(abx, aby, abR, 0, Math.PI * 2);
        ctx.fillStyle = "#6366f1";
        ctx.fill();
        const abFontSize = Math.max(2.5, 3 / globalScale);
        ctx.font         = `700 ${abFontSize}px sans-serif`;
        ctx.textAlign    = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle    = "#ffffff";
        ctx.fillText("✦", abx, aby);
      }

      // === Age badge (bottom-right corner, green for new nodes) ===
      if (isNew && !isDimmed) {
        const ageInDays = Math.floor(ageMs / MS_DAY);
        const badgeText = ageInDays === 0 ? "hoy" : `${ageInDays}d`;
        const bx        = x + radius * 0.72;
        const by        = y + radius * 0.72;
        const bR        = 5 / globalScale;

        ctx.beginPath();
        ctx.arc(bx, by, bR, 0, Math.PI * 2);
        ctx.fillStyle = "#4ade80";
        ctx.fill();

        const bFontSize = Math.max(3, 3.5 / globalScale);
        ctx.font         = `700 ${bFontSize}px sans-serif`;
        ctx.textAlign    = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle    = "#052e16";
        ctx.fillText(badgeText, bx, by);
      }

      // === Label (dynamic visibility by zoom) ===
      if (globalScale < LABEL_HIDE_BELOW) {
        ctx.globalAlpha = 1;
        return;
      }

      // Smooth fade between LABEL_HIDE_BELOW and 0.7
      const labelAlpha = globalScale < 0.7
        ? (globalScale - LABEL_HIDE_BELOW) / (0.7 - LABEL_HIDE_BELOW)
        : 1.0;

      // Truncate label according to zoom level
      const rawLabel = n.label ?? "";
      const maxChars = globalScale > LABEL_DETAIL_ABOVE ? 40 : 20;
      const label    = rawLabel.length > maxChars
        ? rawLabel.slice(0, maxChars - 1) + "…"
        : rawLabel;

      const screenFontSize = (isHovered || isPopupNode) ? 10 : 9;
      const fontSize       = screenFontSize / globalScale;
      const labelY         = y + (radius + 4) / globalScale + fontSize / 2;

      // Background pill (keep existing style)
      ctx.font          = `${(isHovered || isPopupNode) ? "500" : "400"} ${fontSize}px "Inter", system-ui, sans-serif`;
      ctx.textAlign     = "center";
      ctx.textBaseline  = "middle";
      const tw = ctx.measureText(label).width;

      if (!isDimmed) {
        const padX  = 5 / globalScale;
        const padY  = 2 / globalScale;
        const pillW = tw + padX * 2;
        const pillH = fontSize + padY * 2;
        const pillR = pillH / 2;
        const px    = x - pillW / 2;
        const py    = labelY - pillH / 2;

        ctx.fillStyle = isLightThemeRef.current
          ? (isHovered || isPopupNode)
            ? `rgba(248,244,240,${0.90 * labelAlpha})`
            : `rgba(248,244,240,${0.66 * labelAlpha})`
          : (isHovered || isPopupNode)
            ? `rgba(6,6,14,${0.78 * labelAlpha})`
            : `rgba(6,6,14,${0.42 * labelAlpha})`;
        ctx.beginPath();
        ctx.moveTo(px + pillR, py);
        ctx.arcTo(px + pillW, py,         px + pillW, py + pillH, pillR);
        ctx.arcTo(px + pillW, py + pillH, px,         py + pillH, pillR);
        ctx.arcTo(px,         py + pillH, px,         py,         pillR);
        ctx.arcTo(px,         py,         px + pillW, py,         pillR);
        ctx.closePath();
        ctx.fill();

        if (isHovered || isPopupNode) {
          ctx.strokeStyle = color + "99";
          ctx.lineWidth   = 1 / globalScale;
          ctx.lineCap     = "round";
          ctx.beginPath();
          ctx.moveTo(x - pillW * 0.3, py + pillH + 1.5 / globalScale);
          ctx.lineTo(x + pillW * 0.3, py + pillH + 1.5 / globalScale);
          ctx.stroke();
        }
      }

      const textOpacity = isDimmed
        ? 0.13
        : (isHovered || isPopupNode)
          ? 1.0 * labelAlpha
          : isNeighbor
            ? 0.85 * labelAlpha
            : 0.55 * labelAlpha;
      ctx.fillStyle = isLightThemeRef.current
        ? `rgba(0,0,0,${textOpacity})`
        : `rgba(255,255,255,${textOpacity})`;
      ctx.fillText(label, x, labelY);

      // Node type subtitle at high zoom
      if (globalScale > LABEL_DETAIL_ABOVE && !isDimmed) {
        const typeFontSize = fontSize * 0.78;
        ctx.font      = `400 ${typeFontSize}px "Inter", system-ui, sans-serif`;
        ctx.fillStyle = isLightThemeRef.current
          ? `rgba(0,0,0,${0.45 * labelAlpha})`
          : `rgba(255,255,255,${0.35 * labelAlpha})`;
        const typeLabelY = labelY + fontSize * 0.9 + typeFontSize * 0.6;
        ctx.fillText(n.nodeType ?? "", x, typeLabelY);
      }

      ctx.globalAlpha = 1;
    },
    [hoveredId, popup?.nodeId],
  );

  const getLinkColor = useCallback((link: LinkObject) => {
    if (isLightThemeRef.current) {
      if (!hoveredId) return "rgba(0,0,0,0.22)";
      return connectedLinks.current.has((link as FGLink).id)
        ? "rgba(0,0,0,0.60)" : "rgba(0,0,0,0.04)";
    }
    if (!hoveredId) return "rgba(255,255,255,0.12)";
    return connectedLinks.current.has((link as FGLink).id)
      ? "rgba(255,255,255,0.65)" : "rgba(255,255,255,0.03)";
  }, [hoveredId]);

  const getLinkWidth = useCallback((link: LinkObject) => {
    if (!hoveredId) return 1;
    return connectedLinks.current.has((link as FGLink).id) ? 2 : 0.5;
  }, [hoveredId]);

  // ── Render helpers ───────────────────────────────────────────────────────────

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString("es", { day: "2-digit", month: "short", year: "numeric" });

  const summaryText = popup?.node?.content
    ? stripMarkdown(popup.node.content).slice(0, 160) : null;

  const isEmpty = graphData && filteredFgData.nodes.length === 0;

  return (
    <div className="gv-root" ref={containerRef}>
      {isLoading && (
        <div className="gv-overlay"><span className="gv-spinner" /></div>
      )}

      {isEmpty && !isLoading && (
        <div className="gv-empty">
          <span className="gv-empty-icon">◎</span>
          <span>El grafo está vacío</span>
          <span className="gv-empty-sub">Crea tu primer nodo desde la vista de lista</span>
        </div>
      )}

      {!isEmpty && dims.w > 0 && (
        <ForceGraph2D
          ref={fgRef}
          width={dims.w}
          height={dims.h}
          graphData={filteredFgData}
          nodeId="id"
          linkSource="source"
          linkTarget="target"
          nodeCanvasObject={drawNode}
          nodeCanvasObjectMode={() => "replace"}
          nodeLabel=""
          linkLabel=""
          linkColor={getLinkColor}
          linkWidth={getLinkWidth}
          linkDirectionalArrowLength={5}
          linkDirectionalArrowRelPos={1}
          linkDirectionalArrowColor={getLinkColor}
          linkCurvature={0.1}
          onNodeHover={handleNodeHover}
          onNodeClick={handleNodeClick}
          onBackgroundClick={handleBackgroundClick}
          backgroundColor={canvasBg}
          cooldownTicks={120}
          d3AlphaDecay={0.015}
          d3VelocityDecay={0.25}
          warmupTicks={40}
          enableNodeDrag
          enableZoomInteraction
          minZoom={0.2}
          maxZoom={6}
          nodeRelSize={NODE_RADIUS}
          autoPauseRedraw={!hasEditedToday}
          nodeVal={(node) => {
            const n = node as FGNode;
            const count = n.connectionCount ?? 0;
            return count > 5 ? 1.56 : 1;
          }}
        />
      )}

      {/* ── Hover "+" button ─────────────────────────────────────────────────── */}
      {hoverBtn && !popup && !quickCreate && (
        <button
          className="gv-add-btn"
          style={{
            left: hoverBtn.x + 16,
            top:  hoverBtn.y - 12,
            "--btn-color": hoverBtn.nodeColor,
          } as React.CSSProperties}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onClick={openQuickCreate}
          title={`Crear nodo vinculado a "${hoverBtn.nodeTitle}"`}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
          </svg>
        </button>
      )}

      {/* ── Quick create form ─────────────────────────────────────────────────── */}
      {quickCreate && (
        <div
          className="gv-quick-create"
          style={{ left: quickCreate.x, top: quickCreate.y }}
        >
          <div className="gv-qc-header">
            <span className="gv-qc-hint">Vincular a</span>
            <span className="gv-qc-from">{quickCreate.linkedToTitle}</span>
          </div>
          <input
            ref={quickInputRef}
            className="gv-qc-input"
            placeholder="Título del nuevo nodo…"
            value={quickTitle}
            onChange={e => setQuickTitle(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter") void submitQuickCreate();
              if (e.key === "Escape") cancelQuickCreate();
            }}
            disabled={isCreating}
          />
          <div className="gv-qc-actions">
            <button
              className="gv-qc-btn gv-qc-btn--cancel"
              onClick={cancelQuickCreate}
              disabled={isCreating}
            >
              Cancelar
            </button>
            <button
              className="gv-qc-btn gv-qc-btn--create"
              onClick={() => void submitQuickCreate()}
              disabled={isCreating || !quickTitle.trim()}
            >
              {isCreating ? "Creando…" : "Crear"}
            </button>
          </div>
        </div>
      )}

      {/* ── Node popup ───────────────────────────────────────────────────────── */}
      {popup && (
        <div
          className={`gv-popup ${popupVisible ? "gv-popup--visible" : ""}`}
          style={{ left: popup.x, top: popup.y, "--popup-color": popup.color } as React.CSSProperties}
        >
          <div className="gv-popup-header">
            <span className="gv-popup-type-dot" />
            <span className="gv-popup-title">
              {popup.node?.title ?? popup.nodeId.slice(0, 16) + "…"}
            </span>
            <div className="gv-popup-actions">
              <button className="gv-popup-btn" onClick={handleExpand} title="Abrir nodo completo">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                  <path d="M7 1h4v4M11 1L6.5 5.5M5 3H2a1 1 0 00-1 1v6a1 1 0 001 1h6a1 1 0 001-1V7"
                    stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
              <button className="gv-popup-btn gv-popup-btn--close" onClick={closePopup} title="Cerrar">
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                </svg>
              </button>
            </div>
          </div>

          <div className="gv-popup-divider" />

          {popup.node && (
            <div className="gv-popup-meta">
              <span className="gv-popup-type-badge">
                {NODE_TYPE_LABELS[popup.node.node_type as NodeType] ?? popup.node.node_type}
              </span>
              {popup.node.tags.slice(0, 3).map(tag => (
                <span key={tag} className="gv-popup-tag">#{tag}</span>
              ))}
              {popup.node.tags.length > 3 && (
                <span className="gv-popup-tag gv-popup-tag--more">+{popup.node.tags.length - 3}</span>
              )}
              {/* Color picker — visible in meta row */}
              <div className="gv-popup-color">
                <button
                  className="gv-popup-color-btn"
                  style={{ "--swatch": localColor ?? popup.color } as React.CSSProperties}
                  title="Cambiar color del nodo"
                  onClick={() => colorInputRef.current?.click()}
                >
                  <span className="gv-popup-color-dot" />
                  <span>Color</span>
                </button>
                {popup.node.properties?.custom_color && (
                  <button
                    className="gv-popup-color-reset"
                    title="Restaurar color del tipo"
                    onClick={() => void handleColorReset()}
                  >↺</button>
                )}
                <input
                  ref={colorInputRef}
                  type="color"
                  className="gv-popup-color-input"
                  value={localColor ?? (popup.node.properties?.custom_color ?? NODE_TYPE_COLORS[popup.node.node_type as NodeType] ?? "#888888")}
                  onChange={e => setLocalColor(e.target.value)}
                  onBlur={() => {
                    if (localColor && localColor !== popup.color) {
                      void handleColorSave(localColor);
                    }
                  }}
                />
              </div>
            </div>
          )}

          <div className="gv-popup-body">
            {popup.loading ? (
              <div className="gv-popup-skeleton">
                <span className="gv-popup-skeleton-line" style={{ width: "88%" }} />
                <span className="gv-popup-skeleton-line" style={{ width: "72%" }} />
                <span className="gv-popup-skeleton-line" style={{ width: "60%" }} />
              </div>
            ) : summaryText ? (
              <p className="gv-popup-summary">
                {summaryText}{summaryText.length === 160 ? "…" : ""}
              </p>
            ) : (
              <p className="gv-popup-empty">Sin contenido</p>
            )}
          </div>

          {popup.node && (
            <div className="gv-popup-footer">
              <span>{formatDate(popup.node.updated_at)}</span>
              <div className="gv-popup-footer-actions">
                {confirmDelete ? (
                  <>
                    <button
                      className="gv-popup-delete-confirm"
                      onClick={() => void handleDeleteConfirmed()}
                      disabled={isDeleting}
                    >
                      {isDeleting ? "…" : "Confirmar"}
                    </button>
                    <button
                      className="gv-popup-delete-cancel"
                      onClick={() => setConfirmDelete(false)}
                      disabled={isDeleting}
                    >
                      No
                    </button>
                  </>
                ) : (
                  <button
                    className="gv-popup-delete-btn"
                    onClick={() => setConfirmDelete(true)}
                    title="Eliminar nodo"
                  >
                    🗑
                  </button>
                )}
                <button className="gv-popup-expand-link" onClick={handleExpand}>
                  Ver completo →
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Filter pills ─────────────────────────────────────────────────────── */}
      {graphData && graphData.nodes.length > 0 && (
        <div className="gv-filters">
          {hiddenTypes.size > 0 && (
            <button
              className="gv-filter-reset"
              onClick={() => setHiddenTypes(new Set())}
              title="Mostrar todos los tipos"
            >
              Todos
            </button>
          )}
          {(["atomic","research","project","daily","moc","person","concept"] as NodeType[]).map(type => {
            const active = !hiddenTypes.has(type);
            return (
              <button
                key={type}
                className={`gv-filter-pill ${active ? "gv-filter-pill--active" : "gv-filter-pill--hidden"}`}
                style={{ "--pill-color": NODE_TYPE_COLORS[type] } as React.CSSProperties}
                onClick={() => setHiddenTypes(prev => {
                  const next = new Set(prev);
                  if (next.has(type)) next.delete(type); else next.add(type);
                  return next;
                })}
                title={active ? `Ocultar ${type}` : `Mostrar ${type}`}
              >
                <span className="gv-filter-dot" />
                {type}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
