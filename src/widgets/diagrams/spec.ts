// A diagram's spec as the viewer reads it: the same closed model the server validates (`diagram.rs`), read
// defensively because what is shown must never break on text that arrived in an unexpected shape.

export const SHAPES = ["rect", "rounded", "pill", "diamond", "database", "document", "cloud"] as const;
export type Shape = (typeof SHAPES)[number];

export const ROLES = ["normal", "branch", "async", "return", "error"] as const;
export type Role = (typeof ROLES)[number];

export interface SpecLane { id: string; label: string }
export interface SpecNode { id: string; lane: string | null; shape: Shape; label: string; detail: string | null }
export interface SpecEdge { id: string; from: string; to: string; label: string | null; role: Role }
export interface DiagramSpec { lanes: SpecLane[]; nodes: SpecNode[]; edges: SpecEdge[] }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;

/** The spec in `content`, or null when it is not one (never throws). Items that cannot be drawn are left out. */
export function parseSpec(content: string | null): DiagramSpec | null {
  if (!content) return null;
  let raw: unknown;
  try { raw = JSON.parse(content); } catch { return null; }
  if (!isRecord(raw) || !Array.isArray(raw.nodes)) return null;

  const lanes: SpecLane[] = [];
  for (const l of Array.isArray(raw.lanes) ? raw.lanes : []) {
    if (isRecord(l) && text(l.id) && text(l.label) !== null) lanes.push({ id: l.id as string, label: l.label as string });
  }
  const laneIds = new Set(lanes.map(l => l.id));

  const nodes: SpecNode[] = [];
  const seen = new Set<string>();
  for (const n of raw.nodes) {
    if (!isRecord(n)) continue;
    const id = text(n.id);
    const label = text(n.label);
    if (!id || label === null || seen.has(id)) continue;
    seen.add(id);
    const lane = text(n.lane);
    nodes.push({
      id, label,
      lane: lane !== null && laneIds.has(lane) ? lane : null,
      shape: oneOf(SHAPES, n.shape, "rounded"),
      detail: text(n.detail),
    });
  }
  // Lanes are used only when every step has one; otherwise the diagram is drawn without them.
  const useLanes = lanes.length > 0 && nodes.every(n => n.lane !== null);

  const edges: SpecEdge[] = [];
  const edgeIds = new Set<string>();
  for (const e of Array.isArray(raw.edges) ? raw.edges : []) {
    if (!isRecord(e)) continue;
    const id = text(e.id);
    const from = text(e.from);
    const to = text(e.to);
    if (!id || !from || !to || edgeIds.has(id) || !seen.has(from) || !seen.has(to)) continue;
    edgeIds.add(id);
    edges.push({ id, from, to, label: text(e.label), role: oneOf(ROLES, e.role, "normal") });
  }
  return { lanes: useLanes ? lanes : [], nodes, edges };
}
