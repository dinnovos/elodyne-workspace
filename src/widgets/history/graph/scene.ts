// The Relations graph drawn in 3D (Three.js, WebGL): one solid per entity, a line per relation with
// particles running in its direction, a camera that flies to the node you pick. It knows nothing
// of React, of the server or of what a relation is called: it is given the graph, where each node
// sits, the colours of the theme and what is visible, and tells back what was clicked. What can be
// decided without a screen (neighbours, filters, distances, colours) lives in the pure modules
// next to this one.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import type { Entity, GraphEdge } from "../api";
import { fitDistance, flightDistance, radiusOf } from "./framing";
import type { Point3 } from "./layout";
import { hopsFrom, needsAttention, type GraphIndex } from "./model";
import { FALLBACK_COLORS, type GraphPalette } from "./palette";
import { nodeSize, shapeOf } from "./shapes";

export interface SceneCallbacks {
  /** A node was clicked (its id), or the empty space (null). */
  onSelect: (id: string | null) => void;
  /** A node was double-clicked: the person wants its content. */
  onOpen: (id: string) => void;
  /** The browser took the graphics context away (it will not come back by itself). */
  onContextLost: () => void;
}

export interface SceneOptions {
  /** How a relation reads from the selected node ("Salió de", "Generó"...). */
  edgeText: (edge: GraphEdge, selectedId: string) => string;
  reducedMotion: boolean;
}

const FLIGHT_MS = 950;
/** Nodes out of the selected one's reach are drawn this faint. */
const DIM = 0.14;
const FADE_PER_SECOND = 7;
/** A press that moves less than this many pixels is a click, not a drag of the camera. */
const CLICK_SLOP_PX = 5;
const PIXEL_RATIO_CAP = 1.5;
const FOV_DEGREES = 55;
const PARTICLES_PER_EDGE = 2;
/** Hit areas are larger than the solids, so a node is easy to hit. */
const HIT_SCALE = 2.2;
const MAX_DELTA_SECONDS = 0.05;
const DARK_EMISSIVE = 1.2;
const LIGHT_EMISSIVE = 0.12;
const DARK_AMBIENT = 0.6;
const LIGHT_AMBIENT = 1.15;
const DARK_FOG = 0.004;
const LIGHT_FOG = 0.003;
const MAX_CAMERA_DISTANCE = 260;
const MIN_CAMERA_DISTANCE = 6;
const CAMERA_FAR = 1400;
const DAMPING_FACTOR = 0.07;
/** Relation names shown around the selected node: a hub has hundreds of relations, the screen room for a few. */
const MAX_EDGE_LABELS = 24;
const WHITE = 0xffffff;
const KEY_LIGHT_INTENSITY = 2.2;
const KEY_LIGHT_POSITION: readonly [number, number, number] = [40, 60, 50];
/** How the selected and the hovered node are drawn: scale, brightness of the glow of their colour, and spin. */
const SELECTED_SCALE = 1.4;
const HOVERED_SCALE = 1.15;
const SELECTED_EMISSIVE = 1.25;
const HOVERED_EMISSIVE = 0.95;
const RESTING_EMISSIVE = 0.3;
const PRESENCE_EMISSIVE = 0.35;
const BASE_OPACITY = 0.2;
const SPIN_SPEED = 0.4;
const SELECTED_SPIN_FACTOR = 2.5;
const MESH_PADDING = 1.05;
/** The ring of what waits for someone: size, and how it pulses. */
const RING_SCALE = 4.2;
const PULSE_BASE = 3.7;
const PULSE_SPEED = 2.4;
const REDUCED_PULSE = 0.7;
const PULSE_MIN = 0.55;
const PULSE_RANGE = 0.45;
/** What arrives while the graph is on screen announces itself with one ripple that opens and fades. */
const ARRIVAL_MS = 3200;
const ARRIVAL_FROM_SCALE = 2.5;
const ARRIVAL_TO_SCALE = 13;
const ARRIVAL_STILL_SCALE = 6;
const ARRIVAL_OPACITY = 0.95;
/** Brightness of an edge: at rest, around the selection, away from it; and of a relation saved with a doubt. */
const EDGE_REST = 0.55;
const EDGE_TOUCHING = 1;
const EDGE_AWAY = 0.35;
const EDGE_DOUBTFUL = 0.55;
const PARTICLE_REST = 0.5;
const PARTICLE_TOUCHING = 1.4;
const PARTICLE_AWAY = 0.25;
/** Particles run this fraction of an edge per second, faster along the selected node's edges. */
const PARTICLE_SPEED = 0.16;
const PARTICLE_SPEED_TOUCHING = 0.32;
const PARTICLE_STAGGER = 0.137;
const PARTICLE_SIZE = 1.6;
const DOT_TEXTURE_PX = 64;
const RING_TEXTURE_PX = 128;

interface NodeView {
  id: string;
  index: number;
  entity: Entity;
  size: number;
  position: THREE.Vector3;
  group: THREE.Group;
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  hit: THREE.Mesh;
  ring: THREE.Sprite | null;
  /** The ripple of a node that has just arrived, and when it began (performance.now); null when there is none. */
  ripple: THREE.Sprite | null;
  arrivedAt: number | null;
  label: CSS2DObject;
  /** How present it is now, and how present it is becoming (0 hidden, DIM faint, 1 full). */
  shown: number;
  target: number;
  hops: number;
}

interface EdgeView {
  index: number;
  edge: GraphEdge;
  a: NodeView;
  b: NodeView;
}

interface Flight {
  startedAt: number;
  fromPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  /** Follows this node (the camera keeps its offset from it); null flies to `toTarget`. */
  node: NodeView | null;
  offset: THREE.Vector3;
  toPosition: THREE.Vector3;
  toTarget: THREE.Vector3;
}

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** A soft dot for the particles, and a ring for what waits for someone. */
function dotTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = DOT_TEXTURE_PX;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const half = DOT_TEXTURE_PX / 2;
    const g = ctx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.5, "rgba(255,255,255,.6)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DOT_TEXTURE_PX, DOT_TEXTURE_PX);
  }
  return new THREE.CanvasTexture(canvas);
}

function ringTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = RING_TEXTURE_PX;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const middle = RING_TEXTURE_PX / 2;
    ctx.strokeStyle = "white";
    ctx.lineWidth = RING_TEXTURE_PX / 21;
    ctx.beginPath();
    ctx.arc(middle, middle, middle * 0.875, 0, Math.PI * 2);
    ctx.stroke();
  }
  return new THREE.CanvasTexture(canvas);
}

export class GraphScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labels = new CSS2DRenderer();
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV_DEGREES, 1, 0.1, CAMERA_FAR);
  private readonly controls: OrbitControls;
  private readonly ambient = new THREE.AmbientLight(WHITE, DARK_AMBIENT);
  private readonly dot = dotTexture();
  private readonly ringMap = ringTexture();
  private readonly hitGeometry = new THREE.SphereGeometry(1, 8, 6);
  private readonly hitMaterial = new THREE.MeshBasicMaterial();
  private readonly shapes = new Map<string, THREE.BufferGeometry>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver;
  private readonly visibilityObserver: IntersectionObserver;
  private readonly background = new THREE.Color();
  private readonly lineColor = new THREE.Color();
  private readonly hotColor = new THREE.Color();
  private readonly particleColor = new THREE.Color();
  private readonly scratch = new THREE.Color();
  private readonly tmp = new THREE.Vector3();

  private palette: GraphPalette | null = null;
  private emissive = DARK_EMISSIVE;
  private index: GraphIndex | null = null;
  private nodes: NodeView[] = [];
  private nodeById = new Map<string, NodeView>();
  private edges: EdgeView[] = [];
  private edgeLabels: CSS2DObject[] = [];
  private group = new THREE.Group();
  private lines: THREE.LineSegments | null = null;
  private particles: THREE.Points | null = null;
  private selected: NodeView | null = null;
  private hovered: NodeView | null = null;
  private visible: ReadonlySet<string> = new Set();
  private snapPresence = false;
  /** When each node that arrived began its ripple (performance.now), kept across a rebuild of the scene while it lasts. */
  private arrivals = new Map<string, number>();
  private flight: Flight | null = null;
  private pressedAt: { x: number; y: number } | null = null;
  private frame = 0;
  private last = performance.now();
  /** Nothing is drawn while the widget is out of sight (another desktop, scrolled away). */
  private onScreen = true;
  private disposed = false;
  private reducedMotion: boolean;

  constructor(private readonly host: HTMLElement, private readonly callbacks: SceneCallbacks, private options: SceneOptions) {
    this.reducedMotion = options.reducedMotion;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, PIXEL_RATIO_CAP));
    const canvas = this.renderer.domElement;
    canvas.style.display = "block";
    host.appendChild(canvas);
    this.labels.domElement.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden;";
    host.appendChild(this.labels.domElement);

    this.scene.add(this.ambient);
    const key = new THREE.PointLight(WHITE, KEY_LIGHT_INTENSITY, 0, 0);
    key.position.set(...KEY_LIGHT_POSITION);
    this.scene.add(key, this.group);
    this.scene.fog = new THREE.FogExp2(FALLBACK_COLORS.background, DARK_FOG);

    this.camera.position.set(0, 30, 90);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = DAMPING_FACTOR;
    this.controls.maxDistance = MAX_CAMERA_DISTANCE;
    this.controls.minDistance = MIN_CAMERA_DISTANCE;

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("dblclick", this.onDoubleClick);
    canvas.addEventListener("webglcontextlost", this.onContextLost);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.visibilityObserver = new IntersectionObserver(entries => {
      this.onScreen = entries[entries.length - 1]?.isIntersecting ?? true;
      this.last = performance.now();
    });
    this.visibilityObserver.observe(host);
    this.resize();
    this.frame = requestAnimationFrame(this.tick);
  }

  // ── What the owner can change ────────────────────────────────────────────────

  setPalette(palette: GraphPalette): void {
    this.palette = palette;
    this.background.set(palette.background);
    this.lineColor.set(palette.line);
    this.hotColor.set(palette.hot);
    this.particleColor.set(palette.particle);
    this.renderer.setClearColor(this.background);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(this.background);
    fog.density = palette.additive ? DARK_FOG : LIGHT_FOG;
    this.ambient.intensity = palette.additive ? DARK_AMBIENT : LIGHT_AMBIENT;
    this.emissive = palette.additive ? DARK_EMISSIVE : LIGHT_EMISSIVE;
    const blending = palette.additive ? THREE.AdditiveBlending : THREE.NormalBlending;
    for (const node of this.nodes) {
      const color = this.colorOfKind(node.entity.kind);
      node.material.color.copy(color);
      node.material.emissive.copy(color);
      if (node.ring) {
        node.ring.material.color.set(palette.attention);
        node.ring.material.blending = blending;
        node.ring.material.needsUpdate = true;
      }
      if (node.ripple) {
        node.ripple.material.color.set(palette.hot);
        node.ripple.material.blending = blending;
        node.ripple.material.needsUpdate = true;
      }
    }
    for (const layer of [this.lines, this.particles]) {
      if (!layer) continue;
      const material = layer.material as THREE.Material;
      material.blending = blending;
      material.needsUpdate = true;
    }
  }

  setOptions(options: Partial<SceneOptions>): void {
    this.options = { ...this.options, ...options };
    if (options.reducedMotion !== undefined) this.reducedMotion = options.reducedMotion;
    this.refreshEdgeLabels();
  }

  /** Draws a graph where `positions` says. Selection and camera are kept when they still make sense. */
  setGraph(index: GraphIndex, positions: ReadonlyMap<string, Point3>): void {
    const previousSelection = this.selected?.id ?? null;
    const previousCenter = this.index?.graph.center ?? null;
    const wasFlying = this.flight !== null;
    this.clearGraph();
    this.index = index;
    const degree = (id: string) => index.neighbors.get(id)?.length ?? 0;

    index.graph.nodes.forEach((entity, i) => {
      const [x, y, z] = positions.get(entity.id) ?? [0, 0, 0];
      const size = nodeSize(entity.kind, degree(entity.id));
      const color = this.colorOfKind(entity.kind);
      const material = new THREE.MeshStandardMaterial({
        color, emissive: color, emissiveIntensity: 0.5, roughness: 0.35, metalness: 0.1, transparent: true,
      });
      let geometry = this.shapes.get(entity.kind);
      if (!geometry) { geometry = shapeOf(entity.kind); this.shapes.set(entity.kind, geometry); }
      const mesh = new THREE.Mesh(geometry, material);
      mesh.scale.setScalar(size * MESH_PADDING);
      const hit = new THREE.Mesh(this.hitGeometry, this.hitMaterial);
      hit.scale.setScalar(size * HIT_SCALE);
      hit.visible = false;
      const group = new THREE.Group();
      group.add(mesh, hit);
      let ring: THREE.Sprite | null = null;
      if (needsAttention(entity)) {
        ring = new THREE.Sprite(new THREE.SpriteMaterial({
          map: this.ringMap, color: this.palette?.attention ?? FALLBACK_COLORS.attention, transparent: true, depthWrite: false,
          blending: this.palette?.additive === false ? THREE.NormalBlending : THREE.AdditiveBlending,
        }));
        ring.scale.setScalar(size * RING_SCALE);
        group.add(ring);
      }
      const element = document.createElement("div");
      element.className = "hw-g-label";
      element.textContent = entity.title;
      const label = new CSS2DObject(element);
      label.position.set(0, size * 2.4, 0);
      element.style.opacity = "0";
      label.visible = false;
      group.add(label);
      group.position.set(x, y, z);
      this.group.add(group);
      const view: NodeView = {
        id: entity.id, index: i, entity, size, position: group.position, group, mesh, material, hit, ring, ripple: null, arrivedAt: null, label,
        shown: 1, target: 1, hops: Infinity,
      };
      hit.userData.node = view;
      this.nodes.push(view);
      this.nodeById.set(entity.id, view);
    });

    index.graph.edges.forEach(edge => {
      const a = this.nodeById.get(edge.from);
      const b = this.nodeById.get(edge.to);
      if (a && b && a !== b) this.edges.push({ index: this.edges.length, edge, a, b });
    });
    this.buildEdgeLayers();
    this.visible = new Set(index.graph.nodes.map(n => n.id));

    // Another centre is another layout: the camera starts from the whole, and the owner flies to the selection.
    const recentred = previousCenter !== null && previousCenter !== index.graph.center;
    const keep = previousSelection && !recentred ? this.nodeById.get(previousSelection) ?? null : null;
    this.selected = keep;
    this.applyFocus();
    // The ripples of what arrived a moment ago go on through a rebuild; another centre is another graph.
    const now = performance.now();
    for (const [id, at] of this.arrivals) {
      const node = this.nodeById.get(id);
      if (recentred || !node || now - at >= ARRIVAL_MS) this.arrivals.delete(id);
      else this.startRipple(node, at);
    }
    // A rebuild is not an entrance: at the first frame nodes sit where the filters and the selection put them.
    this.snapPresence = true;
    if (!keep) this.fit(false);
    else if (wasFlying) this.flyTo(keep);
  }

  /** Makes these nodes announce themselves with a ripple: they arrived while the graph was open. */
  pulse(ids: Iterable<string>): void {
    const now = performance.now();
    for (const id of ids) {
      const node = this.nodeById.get(id);
      if (!node) continue;
      this.arrivals.set(id, now);
      this.startRipple(node, now);
    }
  }

  private startRipple(node: NodeView, at: number): void {
    node.arrivedAt = at;
    if (node.ripple) return;
    node.ripple = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.ringMap, color: this.palette?.hot ?? FALLBACK_COLORS.ink, transparent: true, depthWrite: false,
      blending: this.palette?.additive === false ? THREE.NormalBlending : THREE.AdditiveBlending,
    }));
    node.group.add(node.ripple);
  }

  /** What the filters leave on screen. */
  setVisible(visible: ReadonlySet<string>): void {
    this.visible = visible;
    this.applyFocus();
  }

  /** Marks a node as the selected one (null clears it); `fly` moves the camera to it. */
  setSelection(id: string | null, fly: boolean): void {
    const node = id ? this.nodeById.get(id) ?? null : null;
    this.selected = node;
    this.applyFocus();
    if (node && fly) this.flyTo(node);
  }

  /** The whole graph in view. */
  fit(animate = true): void {
    const points = this.nodes.filter(n => this.visible.has(n.id) || this.visible.size === 0).map(n => n.position);
    const radius = radiusOf(points.map((p): Point3 => [p.x, p.y, p.z]));
    const distance = fitDistance(radius, FOV_DEGREES, this.camera.aspect);
    const toPosition = new THREE.Vector3(0, distance * 0.35, distance);
    this.moveCamera(toPosition, new THREE.Vector3(), null, animate);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.visibilityObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    canvas.removeEventListener("dblclick", this.onDoubleClick);
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.controls.dispose();
    this.clearGraph();
    this.dot.dispose();
    this.ringMap.dispose();
    this.hitGeometry.dispose();
    this.hitMaterial.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
    this.labels.domElement.remove();
  }

  // ── Building and focus ───────────────────────────────────────────────────────

  private colorOfKind(kind: string): THREE.Color {
    const palette = this.palette;
    const css = palette && Object.prototype.hasOwnProperty.call(palette.kinds, kind) ? palette.kinds[kind] : palette?.other ?? FALLBACK_COLORS.other;
    return new THREE.Color(css);
  }

  private buildEdgeLayers(): void {
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.edges.length * 6), 3));
    lineGeometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(this.edges.length * 6), 3));
    const additive = this.palette?.additive !== false;
    this.lines = new THREE.LineSegments(lineGeometry, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    }));
    this.lines.frustumCulled = false;

    const count = this.edges.length * PARTICLES_PER_EDGE;
    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    particleGeometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    this.particles = new THREE.Points(particleGeometry, new THREE.PointsMaterial({
      size: PARTICLE_SIZE, map: this.dot, vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    }));
    this.particles.frustumCulled = false;
    this.group.add(this.lines, this.particles);
  }

  private clearGraph(): void {
    this.flight = null;
    this.hovered = null;
    this.removeEdgeLabels();
    this.group.traverse(object => {
      const drawable = object as THREE.Mesh | THREE.Line | THREE.Points | THREE.Sprite;
      // A sprite's geometry is one three.js shares among all sprites: not ours to free.
      const own = !(object instanceof THREE.Sprite) && drawable.geometry !== this.hitGeometry && !this.isSharedShape(drawable.geometry);
      if (drawable.geometry && own) drawable.geometry.dispose();
      const material = drawable.material as THREE.Material | THREE.Material[] | undefined;
      if (material && material !== this.hitMaterial) [material].flat().forEach(m => m.dispose());
    });
    for (const node of this.nodes) node.label.element.remove();
    this.group.clear();
    for (const geometry of this.shapes.values()) geometry.dispose();
    this.shapes.clear();
    this.nodes = [];
    this.nodeById = new Map();
    this.edges = [];
    this.lines = null;
    this.particles = null;
    this.selected = null;
    this.index = null;
  }

  private isSharedShape(geometry: THREE.BufferGeometry): boolean {
    for (const shared of this.shapes.values()) if (shared === geometry) return true;
    return false;
  }

  private applyFocus(): void {
    if (!this.index) return;
    const hops = this.selected ? hopsFrom(this.index, this.selected.id) : null;
    for (const node of this.nodes) {
      node.hops = hops?.get(node.id) ?? Infinity;
      const shown = this.visible.has(node.id);
      node.target = !shown ? 0 : this.selected && node.hops > 1 ? DIM : 1;
    }
    this.refreshLabels();
    this.refreshEdgeLabels();
  }

  private refreshLabels(): void {
    for (const node of this.nodes) {
      const near = this.selected !== null && node.hops <= 1 && this.visible.has(node.id);
      const show = near || node === this.hovered;
      node.label.visible = show;
      node.label.element.style.opacity = show ? "1" : "0";
      node.label.element.classList.toggle("sel", node === this.selected);
    }
  }

  private removeEdgeLabels(): void {
    for (const label of this.edgeLabels) {
      label.removeFromParent();
      label.element.remove();
    }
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
      const label = new CSS2DObject(element);
      label.userData.edge = view;
      this.group.add(label);
      this.edgeLabels.push(label);
    }
  }

  // ── Camera ───────────────────────────────────────────────────────────────────

  private flyTo(node: NodeView): void {
    const neighbours = this.index?.neighbors.get(node.id) ?? [];
    let reach = 0;
    for (const id of neighbours) {
      const other = this.nodeById.get(id);
      if (other) reach = Math.max(reach, other.position.distanceTo(node.position));
    }
    const distance = flightDistance(reach);
    // A small sideways swing, so each jump feels like travelling and not like zooming.
    const direction = this.tmp.subVectors(this.camera.position, this.controls.target).normalize().clone();
    direction.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.35);
    direction.y = Math.max(-0.5, Math.min(0.6, direction.y + 0.1));
    direction.normalize();
    const toPosition = node.position.clone().addScaledVector(direction, distance);
    this.moveCamera(toPosition, node.position.clone(), node, true);
  }

  private moveCamera(toPosition: THREE.Vector3, toTarget: THREE.Vector3, node: NodeView | null, animate: boolean): void {
    if (!animate || this.reducedMotion) {
      this.camera.position.copy(toPosition);
      this.controls.target.copy(toTarget);
      this.flight = null;
      return;
    }
    this.flight = {
      startedAt: performance.now(),
      fromPosition: this.camera.position.clone(), fromTarget: this.controls.target.clone(),
      node, offset: node ? toPosition.clone().sub(node.position) : new THREE.Vector3(), toPosition, toTarget,
    };
  }

  // ── Input ────────────────────────────────────────────────────────────────────

  private pick(event: PointerEvent | MouseEvent): NodeView | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const pointer = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(pointer, this.camera);
    const targets = this.nodes.filter(n => n.shown > 0.2).map(n => n.hit);
    const hits = this.raycaster.intersectObjects(targets, false);
    return hits.length > 0 ? (hits[0].object.userData.node as NodeView) : null;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Only the main button picks: the others pan or open a menu.
    this.pressedAt = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const pressed = this.pressedAt;
    this.pressedAt = null;
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_SLOP_PX) return;
    this.callbacks.onSelect(this.pick(event)?.id ?? null);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    // Dragging takes the camera from a flight in progress; a click (or the first half of a double click) does not.
    const pressed = this.pressedAt;
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_SLOP_PX) this.flight = null;
    const node = this.pick(event);
    this.renderer.domElement.style.cursor = node ? "pointer" : "grab";
    if (node === this.hovered) return;
    this.hovered = node;
    this.refreshLabels();
  };

  private readonly onPointerLeave = (): void => {
    if (this.hovered === null) return;
    this.hovered = null;
    this.refreshLabels();
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    const node = this.pick(event);
    if (node) this.callbacks.onOpen(node.id);
  };

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.callbacks.onContextLost();
  };

  // ── Frame ────────────────────────────────────────────────────────────────────

  private resize(): void {
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    if (width === 0 || height === 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.labels.setSize(width, height);
  }

  /** Brightness `k` of a colour over the stage: light added to a dark one, ink faded into a light one. */
  private shade(color: THREE.Color, k: number, out: THREE.Color): THREE.Color {
    if (this.palette?.additive !== false) return out.setRGB(color.r * k, color.g * k, color.b * k);
    const c = Math.min(1, k);
    const bg = this.background;
    return out.setRGB(bg.r + (color.r - bg.r) * c, bg.g + (color.g - bg.g) * c, bg.b + (color.b - bg.b) * c);
  }

  private readonly tick = (): void => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.tick);
    const now = performance.now();
    const dt = Math.min(MAX_DELTA_SECONDS, (now - this.last) / 1000);
    this.last = now;
    if (!this.onScreen || document.hidden || this.nodes.length === 0) return;
    if (this.snapPresence) {
      this.snapPresence = false;
      for (const node of this.nodes) node.shown = node.target;
    }
    this.updateCamera(now);
    this.updateNodes(dt, now / 1000);
    this.updateEdges(now / 1000);
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  };

  private updateCamera(now: number): void {
    const flight = this.flight;
    if (flight) {
      const t = Math.min(1, (now - flight.startedAt) / FLIGHT_MS);
      const k = ease(t);
      const target = flight.node ? flight.node.position : flight.toTarget;
      // Keeping a fixed offset from the node means nothing can lose the camera on the way.
      const position = flight.node ? this.tmp.copy(flight.node.position).add(flight.offset) : flight.toPosition;
      this.camera.position.lerpVectors(flight.fromPosition, position, k);
      this.controls.target.lerpVectors(flight.fromTarget, target, k);
      if (t >= 1) this.flight = null;
    }
    this.controls.update();
  }

  private updateNodes(dt: number, seconds: number): void {
    for (const node of this.nodes) {
      node.shown += (node.target - node.shown) * Math.min(1, dt * FADE_PER_SECOND);
      const v = node.shown;
      node.group.visible = v > 0.01;
      node.material.opacity = BASE_OPACITY + (1 - BASE_OPACITY) * v;
      const lit = node === this.selected ? SELECTED_EMISSIVE : node === this.hovered ? HOVERED_EMISSIVE : RESTING_EMISSIVE + PRESENCE_EMISSIVE * v;
      node.material.emissiveIntensity = lit * this.emissive;
      if (!this.reducedMotion) node.mesh.rotation.y += dt * SPIN_SPEED * (node === this.selected ? SELECTED_SPIN_FACTOR : 1);
      node.mesh.scale.setScalar(node.size * MESH_PADDING * (node === this.selected ? SELECTED_SCALE : node === this.hovered ? HOVERED_SCALE : 1));
      if (node.ring) {
        const pulse = this.reducedMotion ? REDUCED_PULSE : PULSE_MIN + PULSE_RANGE * Math.sin(seconds * PULSE_SPEED + node.index);
        node.ring.material.opacity = pulse * v;
        node.ring.scale.setScalar(node.size * (this.reducedMotion ? RING_SCALE : PULSE_BASE + pulse));
      }
      if (node.ripple && node.arrivedAt !== null) this.updateRipple(node, seconds * 1000, v);
    }
  }

  /** One ripple per arrival: it opens (or, with reduced motion, stays put) while it fades, then goes. */
  private updateRipple(node: NodeView, nowMs: number, presence: number): void {
    const ripple = node.ripple;
    if (!ripple || node.arrivedAt === null) return;
    const t = (nowMs - node.arrivedAt) / ARRIVAL_MS;
    if (t >= 1) {
      node.group.remove(ripple);
      ripple.material.dispose();
      node.ripple = null;
      node.arrivedAt = null;
      this.arrivals.delete(node.id);
      return;
    }
    const scale = this.reducedMotion ? ARRIVAL_STILL_SCALE : ARRIVAL_FROM_SCALE + (ARRIVAL_TO_SCALE - ARRIVAL_FROM_SCALE) * ease(t);
    ripple.scale.setScalar(node.size * scale);
    ripple.material.opacity = ARRIVAL_OPACITY * (1 - t) * presence;
  }

  private updateEdges(seconds: number): void {
    if (!this.lines || !this.particles) return;
    const selected = this.selected;
    const linePosition = this.lines.geometry.attributes.position as THREE.BufferAttribute;
    const lineColor = this.lines.geometry.attributes.color as THREE.BufferAttribute;
    const particlePosition = this.particles.geometry.attributes.position as THREE.BufferAttribute;
    const particleColor = this.particles.geometry.attributes.color as THREE.BufferAttribute;
    const moving = !this.reducedMotion;
    for (const view of this.edges) {
      const { a, b } = view;
      const touches = selected !== null && (a === selected || b === selected);
      const presence = Math.min(a.shown, b.shown);
      const brightness = presence * (selected ? (touches ? EDGE_TOUCHING : EDGE_AWAY) : EDGE_REST);
      const doubtful = view.edge.confirmation === "suggested" ? EDGE_DOUBTFUL : 1;
      this.shade(touches ? this.hotColor : this.lineColor, brightness * doubtful, this.scratch);
      linePosition.setXYZ(view.index * 2, a.position.x, a.position.y, a.position.z);
      linePosition.setXYZ(view.index * 2 + 1, b.position.x, b.position.y, b.position.z);
      lineColor.setXYZ(view.index * 2, this.scratch.r, this.scratch.g, this.scratch.b);
      lineColor.setXYZ(view.index * 2 + 1, this.scratch.r, this.scratch.g, this.scratch.b);
      const intensity = presence * (touches ? PARTICLE_TOUCHING : selected ? PARTICLE_AWAY : PARTICLE_REST);
      this.shade(this.particleColor, intensity, this.scratch);
      for (let k = 0; k < PARTICLES_PER_EDGE; k++) {
        const j = view.index * PARTICLES_PER_EDGE + k;
        // They run from the start of the relation to its end: the arrow of "who led to whom".
        const f = moving ? (seconds * (touches ? PARTICLE_SPEED_TOUCHING : PARTICLE_SPEED) + k / PARTICLES_PER_EDGE + view.index * PARTICLE_STAGGER) % 1 : 0.5;
        particlePosition.setXYZ(j, a.position.x + (b.position.x - a.position.x) * f, a.position.y + (b.position.y - a.position.y) * f, a.position.z + (b.position.z - a.position.z) * f);
        particleColor.setXYZ(j, this.scratch.r, this.scratch.g, this.scratch.b);
      }
    }
    linePosition.needsUpdate = lineColor.needsUpdate = particlePosition.needsUpdate = particleColor.needsUpdate = true;
    for (const label of this.edgeLabels) {
      const view = label.userData.edge as EdgeView;
      label.position.lerpVectors(view.a.position, view.b.position, 0.5);
    }
  }
}
