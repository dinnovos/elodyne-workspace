// The Relations graph drawn flat (SVG): the same graph as the 3D scene, for the browsers that cannot
// draw that one and for whoever prefers it. One shape per entity, a line per relation, a camera you
// drag and zoom that also flies to the node you pick. Colours come straight from the theme's CSS
// variables (the stylesheet decides how it looks); labels are HTML over the drawing, the same ones
// as in 3D. Like the 3D scene it knows nothing of React or of the server: it is given the graph,
// where each node sits and what is visible, and tells back what was clicked.

import type { Entity, GraphEdge } from "../api";
import { kindColor } from "../format";
import { ease } from "./framing";
import type { Point3 } from "./layout";
import { hopsFrom, needsAttention, type GraphIndex } from "./model";
import { nodeSize } from "./nodeSize";
import { shapeOf2d } from "./shapes2d";
import type { GraphView, SceneCallbacks, SceneOptions } from "./view";
import {
  fitCamera, flightCamera, lerpCamera, panCamera, worldToScreen, zoomAround,
  type Camera2D, type Size,
} from "./viewport";

const SVG_NS = "http://www.w3.org/2000/svg";
const FLIGHT_MS = 800;
/** A press that moves less than this many pixels is a click, not a drag of the picture. */
const CLICK_SLOP_PX = 5;
/** Zoom change per pixel of wheel: a notch (about 100 px) is about 15 %. */
const WHEEL_SENSITIVITY = 0.0015;
/** Relation names shown around the selected node: a hub has hundreds of relations, the screen room for a few. */
const MAX_EDGE_LABELS = 24;
/** The area that takes a click around a node, in times its size: small shapes are still easy to hit. */
const HIT_SCALE = 1.5;
/** How far the arrow head reaches behind its tip, and how wide it is, in times its size. */
const ARROW_DEPTH = 0.7;
const ARROW_HALF_WIDTH = 0.65;
/** How long a ripple lasts: the same as the 3D scene, and the CSS animation of `.ripple` says it too. */
export const RIPPLE_MS = 3200;
/** Where on an edge its arrow sits (0 the start, 1 the end), and its size in world units. */
const ARROW_AT = 0.6;
const ARROW_SIZE = 0.9;
const RING_SCALE = 1.9;
const RIPPLE_SCALE = 1.6;
/** Pixels between a node and its name. */
const LABEL_GAP_PX = 8;

interface NodeView {
  id: string;
  entity: Entity;
  size: number;
  x: number;
  y: number;
  element: SVGGElement;
  label: HTMLDivElement;
  hops: number;
  ripple: SVGCircleElement | null;
}

interface EdgeView {
  edge: GraphEdge;
  a: NodeView;
  b: NodeView;
  line: SVGLineElement;
  arrow: SVGPathElement;
}

interface Flight {
  startedAt: number;
  from: Camera2D;
  to: Camera2D;
}

function svgElement<K extends keyof SVGElementTagNameMap>(name: K, className?: string): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, name);
  if (className) element.setAttribute("class", className);
  return element;
}

export class GraphScene2D implements GraphView {
  private readonly svg = svgElement("svg", "hw-g2d");
  private readonly world = svgElement("g", "world");
  private readonly edgeLayer = svgElement("g", "edges");
  private readonly nodeLayer = svgElement("g", "nodes");
  private readonly labelLayer = document.createElement("div");
  private readonly resizeObserver: ResizeObserver | null;

  private index: GraphIndex | null = null;
  private nodes: NodeView[] = [];
  private nodeById = new Map<string, NodeView>();
  private edges: EdgeView[] = [];
  private edgeLabels: HTMLDivElement[] = [];
  private visible: ReadonlySet<string> = new Set();
  private selected: NodeView | null = null;
  private hovered: NodeView | null = null;
  private camera: Camera2D = { x: 0, y: 0, zoom: 1 };
  private size: Size = { width: 0, height: 0 };
  /** The node the last press landed on: a double click is aimed at the picture, not at it. */
  private pressedNode: NodeView | null = null;
  /** What the camera is showing, so a resized host keeps showing it: everything, one node and what is around it, or nothing in particular (the person moved it). */
  private following: "all" | string | null = null;
  private flight: Flight | null = null;
  private frame = 0;
  private pressed: { x: number; y: number; camera: Camera2D; node: NodeView | null; dragging: boolean } | null = null;
  /** When each node that arrived began its ripple (performance.now), kept across a rebuild while it lasts. */
  private arrivals = new Map<string, number>();
  private rippleTimers = new Set<number>();
  private disposed = false;
  private reducedMotion: boolean;

  constructor(private readonly host: HTMLElement, private readonly callbacks: SceneCallbacks, private options: SceneOptions) {
    this.reducedMotion = options.reducedMotion;
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.classList.toggle("reduced", this.reducedMotion);
    this.world.append(this.edgeLayer, this.nodeLayer);
    this.svg.append(this.world);
    this.labelLayer.className = "hw-g2d-labels";
    host.append(this.svg, this.labelLayer);

    this.svg.addEventListener("pointerdown", this.onPointerDown);
    this.svg.addEventListener("pointermove", this.onPointerMove);
    this.svg.addEventListener("pointerup", this.onPointerUp);
    this.svg.addEventListener("pointercancel", this.onPointerCancel);
    this.svg.addEventListener("pointerleave", this.onPointerLeave);
    this.svg.addEventListener("dblclick", this.onDoubleClick);
    this.svg.addEventListener("wheel", this.onWheel, { passive: false });
    this.resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.resize());
    this.resizeObserver?.observe(host);
    this.measure();
  }

  // ── The GraphView ────────────────────────────────────────────────────────────

  setOptions(options: Partial<SceneOptions>): void {
    this.options = { ...this.options, ...options };
    if (options.reducedMotion !== undefined) {
      this.reducedMotion = options.reducedMotion;
      this.svg.classList.toggle("reduced", this.reducedMotion);
    }
    this.refreshEdgeLabels();
  }

  setGraph(index: GraphIndex, positions: ReadonlyMap<string, Point3>): void {
    const previousSelection = this.selected?.id ?? null;
    const previousCenter = this.index?.graph.center ?? null;
    const wasFlying = this.flight !== null;
    this.clearGraph();
    this.measure();
    this.index = index;
    const degree = (id: string) => index.neighbors.get(id)?.length ?? 0;

    for (const entity of index.graph.nodes) {
      const [x, y] = positions.get(entity.id) ?? [0, 0, 0];
      const view = this.buildNode(entity, x, y, nodeSize(entity.kind, degree(entity.id)));
      this.nodes.push(view);
      this.nodeById.set(entity.id, view);
      this.nodeLayer.append(view.element);
      this.labelLayer.append(view.label);
    }
    for (const edge of index.graph.edges) {
      const a = this.nodeById.get(edge.from);
      const b = this.nodeById.get(edge.to);
      if (a && b && a !== b) this.edges.push(this.buildEdge(edge, a, b));
    }
    for (const view of this.edges) this.edgeLayer.append(view.line, view.arrow);
    this.visible = new Set(index.graph.nodes.map(n => n.id));

    // Another centre is another layout: the picture starts from the whole, and the owner flies to the selection.
    const recentred = previousCenter !== null && previousCenter !== index.graph.center;
    const keep = previousSelection && !recentred ? this.nodeById.get(previousSelection) ?? null : null;
    this.selected = keep;
    // The ripples of what arrived a moment ago go on through a rebuild; another centre is another graph.
    const now = performance.now();
    for (const [id, at] of this.arrivals) {
      const node = this.nodeById.get(id);
      if (recentred || !node || now - at >= RIPPLE_MS) this.arrivals.delete(id);
      else this.startRipple(node, at);
    }
    this.applyFocus();
    // A refresh of the same graph does not take the picture from the person: only a new centre, a first drawing or a picture that showed everything is fitted again.
    const showedAll = this.following === "all" || previousCenter === null;
    if (!keep && (recentred || showedAll)) this.fit(false);
    else if (!keep) this.applyCamera();
    else if (wasFlying) this.flyTo(keep);
    else this.applyCamera();
  }

  setVisible(visible: ReadonlySet<string>): void {
    this.visible = visible;
    this.applyFocus();
  }

  setSelection(id: string | null, fly: boolean): void {
    const node = id ? this.nodeById.get(id) ?? null : null;
    this.selected = node;
    this.applyFocus();
    if (node && fly) this.flyTo(node);
  }

  fit(animate = true): void {
    this.measure();
    const shown = this.nodes.filter(n => this.visible.has(n.id));
    const points = (shown.length > 0 ? shown : this.nodes).map((n): Point3 => [n.x, n.y, 0]);
    this.following = "all";
    this.moveCamera(fitCamera(points, this.size), animate);
  }

  pulse(ids: Iterable<string>): void {
    const now = performance.now();
    for (const id of ids) {
      const node = this.nodeById.get(id);
      if (!node) continue;
      this.arrivals.set(id, now);
      this.startRipple(node, now);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver?.disconnect();
    this.svg.removeEventListener("pointerdown", this.onPointerDown);
    this.svg.removeEventListener("pointermove", this.onPointerMove);
    this.svg.removeEventListener("pointerup", this.onPointerUp);
    this.svg.removeEventListener("pointercancel", this.onPointerCancel);
    this.svg.removeEventListener("pointerleave", this.onPointerLeave);
    this.svg.removeEventListener("dblclick", this.onDoubleClick);
    this.svg.removeEventListener("wheel", this.onWheel);
    this.clearGraph();
    this.svg.remove();
    this.labelLayer.remove();
  }

  // ── Building ─────────────────────────────────────────────────────────────────

  private buildNode(entity: Entity, x: number, y: number, size: number): NodeView {
    const element = svgElement("g", "n");
    element.setAttribute("transform", `translate(${x} ${y})`);
    element.dataset.id = entity.id;
    element.style.setProperty("--k", kindColor(entity.kind));

    const hit = svgElement("circle", "hit");
    hit.setAttribute("r", String(size * HIT_SCALE));
    const sized = svgElement("g");
    sized.setAttribute("transform", `scale(${size})`);
    const shape = shapeOf2d(entity.kind);
    const path = svgElement("path", "shape");
    path.setAttribute("d", shape.d);
    if (shape.evenOdd) path.setAttribute("fill-rule", "evenodd");
    sized.append(path);
    element.append(hit);
    if (needsAttention(entity)) {
      const ring = svgElement("circle", "ring");
      ring.setAttribute("r", String(size * RING_SCALE));
      element.append(ring);
    }
    element.append(sized);

    const label = document.createElement("div");
    label.className = "hw-g-label";
    label.textContent = entity.title;
    label.style.opacity = "0";
    return { id: entity.id, entity, size, x, y, element, label, hops: Infinity, ripple: null };
  }

  private buildEdge(edge: GraphEdge, a: NodeView, b: NodeView): EdgeView {
    const line = svgElement("line", "edge");
    line.setAttribute("x1", String(a.x));
    line.setAttribute("y1", String(a.y));
    line.setAttribute("x2", String(b.x));
    line.setAttribute("y2", String(b.y));
    if (edge.confirmation === "suggested") line.classList.add("doubtful");
    // An arrow part of the way along, pointing where the relation goes: "who led to whom".
    const arrow = svgElement("path", "arrow");
    const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const at = [a.x + (b.x - a.x) * ARROW_AT, a.y + (b.y - a.y) * ARROW_AT];
    arrow.setAttribute("d", `M${ARROW_SIZE} 0 L${-ARROW_SIZE * ARROW_DEPTH} ${ARROW_SIZE * ARROW_HALF_WIDTH} L${-ARROW_SIZE * ARROW_DEPTH} ${-ARROW_SIZE * ARROW_HALF_WIDTH} Z`);
    arrow.setAttribute("transform", `translate(${at[0]} ${at[1]}) rotate(${angle})`);
    return { edge, a, b, line, arrow };
  }

  private clearGraph(): void {
    this.flight = null;
    cancelAnimationFrame(this.frame);
    this.hovered = null;
    this.pressed = null;
    this.pressedNode = null;
    for (const id of this.rippleTimers) window.clearTimeout(id);
    this.rippleTimers.clear();
    this.removeEdgeLabels();
    for (const node of this.nodes) node.label.remove();
    this.edgeLayer.replaceChildren();
    this.nodeLayer.replaceChildren();
    this.nodes = [];
    this.nodeById = new Map();
    this.edges = [];
    this.selected = null;
    this.index = null;
  }

  // ── Focus: what is shown, dimmed or named ────────────────────────────────────

  private applyFocus(): void {
    if (!this.index) return;
    const selected = this.selected;
    const hops = selected ? hopsFrom(this.index, selected.id) : null;
    for (const node of this.nodes) {
      node.hops = hops?.get(node.id) ?? Infinity;
      const shown = this.visible.has(node.id);
      node.element.classList.toggle("hidden", !shown);
      node.element.classList.toggle("dim", shown && selected !== null && node.hops > 1);
      node.element.classList.toggle("sel", node === selected);
    }
    for (const view of this.edges) {
      const shown = this.visible.has(view.a.id) && this.visible.has(view.b.id);
      const touches = selected !== null && (view.a === selected || view.b === selected);
      for (const part of [view.line, view.arrow]) {
        part.classList.toggle("hidden", !shown);
        part.classList.toggle("touch", touches);
        part.classList.toggle("away", selected !== null && !touches);
      }
    }
    this.refreshLabels();
    this.refreshEdgeLabels();
  }

  private refreshLabels(): void {
    for (const node of this.nodes) {
      const near = this.selected !== null && node.hops <= 1 && this.visible.has(node.id);
      const show = near || node === this.hovered;
      node.label.style.opacity = show ? "1" : "0";
      node.label.classList.toggle("sel", node === this.selected);
    }
    this.placeLabels();
  }

  private removeEdgeLabels(): void {
    for (const label of this.edgeLabels) label.remove();
    this.edgeLabels = [];
  }

  private refreshEdgeLabels(): void {
    this.removeEdgeLabels();
    const selected = this.selected;
    if (!selected) return;
    let labelled = 0;
    for (const view of this.edges) {
      if (view.a !== selected && view.b !== selected) continue;
      const other = view.a === selected ? view.b : view.a;
      if (!this.visible.has(other.id)) continue;
      if (labelled++ >= MAX_EDGE_LABELS) break;
      const element = document.createElement("div");
      element.className = "hw-g-label edge";
      element.textContent = this.options.edgeText(view.edge, selected.id);
      element.dataset.from = view.a.id;
      element.dataset.to = view.b.id;
      this.labelLayer.append(element);
      this.edgeLabels.push(element);
    }
    this.placeLabels();
  }

  /** Puts every label where its node (or the middle of its relation) is on the screen now. */
  private placeLabels(): void {
    for (const node of this.nodes) {
      if (node.label.style.opacity === "0") continue;
      const [px, py] = worldToScreen(this.camera, this.size, [node.x, node.y]);
      const lift = node.size * this.camera.zoom + LABEL_GAP_PX;
      node.label.style.transform = `translate(${px}px, ${py - lift}px) translate(-50%, -100%)`;
    }
    for (const label of this.edgeLabels) {
      const a = this.nodeById.get(label.dataset.from ?? "");
      const b = this.nodeById.get(label.dataset.to ?? "");
      if (!a || !b) continue;
      const [px, py] = worldToScreen(this.camera, this.size, [(a.x + b.x) / 2, (a.y + b.y) / 2]);
      label.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%)`;
    }
  }

  // ── Ripples ──────────────────────────────────────────────────────────────────

  /** One ripple per arrival: an SVG circle whose animation (in the stylesheet) opens and fades it, then it is removed. */
  private startRipple(node: NodeView, at: number): void {
    const elapsed = performance.now() - at;
    if (elapsed >= RIPPLE_MS) { this.arrivals.delete(node.id); return; }
    node.ripple?.remove();
    const ripple = svgElement("circle", "ripple");
    ripple.setAttribute("r", String(node.size * RIPPLE_SCALE));
    // A ripple that goes on through a rebuild continues from where it was, not from the start.
    ripple.style.animationDelay = `${-elapsed}ms`;
    node.ripple = ripple;
    node.element.prepend(ripple);
    const timer = window.setTimeout(() => {
      this.rippleTimers.delete(timer);
      ripple.remove();
      if (node.ripple === ripple) node.ripple = null;
      this.arrivals.delete(node.id);
    }, RIPPLE_MS - elapsed);
    this.rippleTimers.add(timer);
  }

  // ── Camera ───────────────────────────────────────────────────────────────────

  private measure(): void {
    this.size = { width: this.host.clientWidth, height: this.host.clientHeight };
  }

  private resize(): void {
    if (this.disposed) return;
    this.measure();
    const node = this.following && this.following !== "all" ? this.nodeById.get(this.following) : undefined;
    if (this.size.width > 0 && this.size.height > 0 && this.following === "all") this.fit(false);
    else if (this.size.width > 0 && this.size.height > 0 && node) this.flyTo(node, false);
    else this.applyCamera();
  }

  private applyCamera(): void {
    const { x, y, zoom } = this.camera;
    const tx = this.size.width / 2 - x * zoom;
    const ty = this.size.height / 2 - y * zoom;
    this.world.setAttribute("transform", `translate(${tx} ${ty}) scale(${zoom})`);
    this.svg.style.setProperty("--zoom", String(zoom));
    this.placeLabels();
  }

  private flyTo(node: NodeView, animate = true): void {
    let reach = 0;
    for (const id of this.index?.neighbors.get(node.id) ?? []) {
      const other = this.nodeById.get(id);
      if (other) reach = Math.max(reach, Math.hypot(other.x - node.x, other.y - node.y));
    }
    this.measure();
    this.following = node.id;
    this.moveCamera(flightCamera([node.x, node.y, 0], reach, this.size), animate);
  }

  private moveCamera(to: Camera2D, animate: boolean): void {
    cancelAnimationFrame(this.frame);
    if (!animate || this.reducedMotion) {
      this.flight = null;
      this.camera = to;
      this.applyCamera();
      return;
    }
    this.flight = { startedAt: performance.now(), from: this.camera, to };
    this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    const flight = this.flight;
    if (this.disposed || !flight) return;
    const t = Math.min(1, (performance.now() - flight.startedAt) / FLIGHT_MS);
    this.camera = lerpCamera(flight.from, flight.to, ease(t));
    this.applyCamera();
    if (t >= 1) { this.flight = null; return; }
    this.frame = requestAnimationFrame(this.tick);
  };

  // ── Input ────────────────────────────────────────────────────────────────────

  private nodeAt(target: EventTarget | null): NodeView | null {
    const element = target instanceof Element ? target.closest<SVGGElement>("g.n") : null;
    return element?.dataset.id ? this.nodeById.get(element.dataset.id) ?? null : null;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Only the main button picks and drags: the others open a menu.
    if (event.button !== 0) { this.pressed = null; return; }
    this.pressed = { x: event.clientX, y: event.clientY, camera: this.camera, node: this.nodeAt(event.target), dragging: false };
    this.pressedNode = this.pressed.node;
    this.svg.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const pressed = this.pressed;
    if (pressed) {
      if (!pressed.dragging && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_SLOP_PX) {
        // Dragging takes the picture from a flight in progress; a click (or the first half of a double click) does not.
        pressed.dragging = true;
        // The picture may have moved (a flight) since the press: the drag starts from where it is now.
        pressed.camera = this.camera;
        this.following = null;
        this.flight = null;
        cancelAnimationFrame(this.frame);
        this.svg.classList.add("dragging");
      }
      if (pressed.dragging) {
        this.camera = panCamera(pressed.camera, event.clientX - pressed.x, event.clientY - pressed.y);
        this.applyCamera();
      }
      return;
    }
    const node = this.nodeAt(event.target);
    this.svg.classList.toggle("over-node", node !== null);
    if (node === this.hovered) return;
    this.hovered?.element.classList.remove("hov");
    this.hovered = node;
    node?.element.classList.add("hov");
    this.refreshLabels();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const pressed = this.pressed;
    this.pressed = null;
    this.svg.classList.remove("dragging");
    this.svg.releasePointerCapture?.(event.pointerId);
    if (!pressed || pressed.dragging) { this.pressedNode = null; return; }
    this.callbacks.onSelect(pressed.node?.id ?? null);
  };

  private readonly onPointerCancel = (): void => {
    this.pressed = null;
    this.svg.classList.remove("dragging");
  };

  private readonly onPointerLeave = (): void => {
    if (this.pressed) return;
    this.svg.classList.remove("over-node");
    if (!this.hovered) return;
    this.hovered.element.classList.remove("hov");
    this.hovered = null;
    this.refreshLabels();
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    // The pointer is captured by the picture, so the browser aims the double click at it: the node is the one that was pressed.
    const node = this.nodeAt(event.target) ?? this.pressedNode;
    if (node) this.callbacks.onOpen(node.id);
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.following = null;
    this.flight = null;
    cancelAnimationFrame(this.frame);
    const rect = this.svg.getBoundingClientRect();
    this.camera = zoomAround(this.camera, Math.exp(-event.deltaY * WHEEL_SENSITIVITY), { x: event.clientX - rect.left, y: event.clientY - rect.top }, this.size);
    this.applyCamera();
  };
}
