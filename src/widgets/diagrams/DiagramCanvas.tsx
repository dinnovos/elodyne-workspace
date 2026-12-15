// Draws a laid-out diagram as SVG that the person can zoom (wheel, buttons, + and -) and drag. Every colour comes
// from CSS variables of the theme (`DiagramsWidget.css`), so each theme is followed without code. Text goes in as
// text nodes, never as markup.

import { memo, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Minus, Plus, ScanLine } from "lucide-react";
import { CYLINDER_LID, DETAIL_GAP, DETAIL_LINE_H, DOCUMENT_FOOT, LABEL_LINE_H, type DiagramLayout, type EdgePath, type NodeBox } from "./layout";
import { ROLES, type Role } from "./spec";
import { ZOOM_STEP, fitView, panBy, zoomAround, type Size, type View } from "./view";

/** How much one notch of the wheel zooms. */
const WHEEL_FACTOR = 1.0015;
const KEY_PAN_PX = 60;
const ARROW_PX = 8;
const RECT_RADIUS = 2;
const ROUNDED_RADIUS = 10;
/** The page's foot waves between its two corners; the middle dips this much less than the corners. */
const DOCUMENT_WAVE = 8;
/** A cloud is drawn on a 100 × 60 grid and scaled to the step's box. */
const CLOUD_GRID_W = 100;
const CLOUD_GRID_H = 60;
/** Text sits a little off the middle of a cylinder (lid) or a page (foot). */
const CYLINDER_TEXT_SHIFT = 5;
const DOCUMENT_TEXT_SHIFT = -4;
/** From the top of a line's box to its baseline. */
const LABEL_BASELINE = 4;
const DETAIL_BASELINE = 3;
const LANE_BAND_MARGIN = 8;
const LANE_LABEL_X = 20;
const LANE_LABEL_Y = 19;
const EDGE_CHIP_PAD_X = 2;
const EDGE_CHIP_PAD_Y = 1;
const EDGE_CHIP_RADIUS = 3;
const EDGE_LABEL_BASELINE = 3;

function outline(n: NodeBox): { d: string } | { rect: { rx: number } } | { polygon: string } {
  const { w, h } = n;
  switch (n.shape) {
    case "rect": return { rect: { rx: RECT_RADIUS } };
    case "pill": return { rect: { rx: h / 2 } };
    case "diamond": return { polygon: `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}` };
    case "database": {
      const ry = CYLINDER_LID;
      return { d: `M0 ${ry} a${w / 2} ${ry} 0 0 1 ${w} 0 v${h - 2 * ry} a${w / 2} ${ry} 0 0 1 ${-w} 0 z M0 ${ry} a${w / 2} ${ry} 0 0 0 ${w} 0` };
    }
    case "document": return { d: `M0 0 H${w} V${h - DOCUMENT_FOOT} Q${w * 0.75} ${h - DOCUMENT_FOOT - DOCUMENT_WAVE} ${w / 2} ${h - DOCUMENT_FOOT} T0 ${h - DOCUMENT_FOOT} Z` };
    case "cloud": {
      const sx = w / CLOUD_GRID_W, sy = h / CLOUD_GRID_H;
      const p = (x: number, y: number) => `${(x * sx).toFixed(1)} ${(y * sy).toFixed(1)}`;
      return { d: `M${p(24, 52)} C${p(8, 52)} ${p(4, 32)} ${p(20, 28)} C${p(18, 12)} ${p(38, 6)} ${p(48, 16)} C${p(56, 4)} ${p(80, 8)} ${p(80, 24)} C${p(98, 24)} ${p(98, 52)} ${p(78, 52)} Z` };
    }
    default: return { rect: { rx: ROUNDED_RADIUS } };
  }
}

const Node = memo(function Node({ node }: { node: NodeBox }) {
  const shape = outline(node);
  const textH = node.lines.length * LABEL_LINE_H + (node.detailLines.length ? DETAIL_GAP + node.detailLines.length * DETAIL_LINE_H : 0);
  // A cylinder's lid and a page's wavy foot take room from the middle.
  const shift = node.shape === "database" ? CYLINDER_TEXT_SHIFT : node.shape === "document" ? DOCUMENT_TEXT_SHIFT : 0;
  const top = (node.h - textH) / 2 + shift;
  return (
    <g className="dg-node" transform={`translate(${node.x} ${node.y})`}>
      {"d" in shape && <path className="dg-shape" d={shape.d} />}
      {"rect" in shape && <rect className="dg-shape" width={node.w} height={node.h} rx={shape.rect.rx} />}
      {"polygon" in shape && <polygon className="dg-shape" points={shape.polygon} />}
      <text className="dg-label" textAnchor="middle">
        {node.lines.map((line, i) => <tspan key={i} x={node.w / 2} y={top + (i + 1) * LABEL_LINE_H - LABEL_BASELINE}>{line}</tspan>)}
        {node.detailLines.map((line, i) => (
          <tspan key={`d${i}`} className="dg-detail" x={node.w / 2} y={top + node.lines.length * LABEL_LINE_H + DETAIL_GAP + (i + 1) * DETAIL_LINE_H - DETAIL_BASELINE}>{line}</tspan>
        ))}
      </text>
    </g>
  );
});

const Edge = memo(function Edge({ edge, marker }: { edge: EdgePath; marker: (role: Role) => string }) {
  const points = edge.points.map(p => `${p.x},${p.y}`).join(" ");
  return (
    <g className={`dg-edge dg-edge--${edge.role}`}>
      <polyline className="dg-line" points={points} markerEnd={`url(#${marker(edge.role)})`} />
      {edge.label && (
        <g>
          <rect className="dg-edge-chip" x={edge.label.x - EDGE_CHIP_PAD_X} y={edge.label.y - EDGE_CHIP_PAD_Y} width={edge.label.w + 2 * EDGE_CHIP_PAD_X} height={edge.label.h + 2 * EDGE_CHIP_PAD_Y} rx={EDGE_CHIP_RADIUS} />
          <text className="dg-edge-label" x={edge.label.x + edge.label.w / 2} y={edge.label.y + edge.label.h - EDGE_LABEL_BASELINE} textAnchor="middle">{edge.label.text}</text>
        </g>
      )}
    </g>
  );
});

export interface DiagramCanvasProps {
  layout: DiagramLayout;
  label: string;
}

export function DiagramCanvas({ layout, label }: DiagramCanvasProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const marker = useCallback((role: Role) => `dg-${uid}-${role}`, [uid]);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  // Once the person moves the picture, a resize or a refresh no longer re-fits it under their hands.
  const touched = useRef(false);
  const drag = useRef<{ x: number; y: number } | null>(null);

  const fit = useCallback(() => {
    touched.current = false;
    setView(fitView(layout, size));
  }, [layout, size]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => { if (!touched.current) setView(fitView(layout, size)); }, [layout, size]);

  // The wheel must not scroll the page behind, which React's own (passive) listener cannot prevent.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      touched.current = true;
      setView(v => zoomAround(v, WHEEL_FACTOR ** -e.deltaY, { x: e.clientX - rect.left, y: e.clientY - rect.top }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    touched.current = true;
    setView(v => zoomAround(v, factor, { x: size.width / 2, y: size.height / 2 }));
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const from = drag.current;
    if (!from) return;
    drag.current = { x: e.clientX, y: e.clientY };
    touched.current = true;
    setView(v => panBy(v, e.clientX - from.x, e.clientY - from.y));
  };
  const endDrag = () => { drag.current = null; };
  const onKeyDown = (e: KeyboardEvent) => {
    const pan = (dx: number, dy: number) => { touched.current = true; setView(v => panBy(v, dx, dy)); };
    switch (e.key) {
      case "+": case "=": zoomBy(ZOOM_STEP); break;
      case "-": case "_": zoomBy(1 / ZOOM_STEP); break;
      case "0": fit(); break;
      case "ArrowLeft": pan(KEY_PAN_PX, 0); break;
      case "ArrowRight": pan(-KEY_PAN_PX, 0); break;
      case "ArrowUp": pan(0, KEY_PAN_PX); break;
      case "ArrowDown": pan(0, -KEY_PAN_PX); break;
      default: return;
    }
    e.preventDefault();
  };

  return (
    <div className="dg-canvas" ref={box} tabIndex={0} role="group" aria-label={`${label}: usa + y − para acercar, 0 para ajustar y las flechas para mover`}
      onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
      <svg className="dg-svg" width={size.width} height={size.height} role="img" aria-label={label}>
        <defs>
          {ROLES.map(role => (
            <marker key={role} id={marker(role)} className={`dg-arrow dg-arrow--${role}`} viewBox="0 0 10 10" refX={9} refY={5}
              markerWidth={ARROW_PX} markerHeight={ARROW_PX} orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" />
            </marker>
          ))}
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {layout.lanes.map(lane => (
            <g key={lane.id} className="dg-lane">
              <rect className="dg-lane-band" x={LANE_BAND_MARGIN} y={lane.y} width={Math.max(0, layout.width - 2 * LANE_BAND_MARGIN)} height={lane.h} rx={LANE_BAND_MARGIN} />
              <text className="dg-lane-label" x={LANE_LABEL_X} y={lane.y + LANE_LABEL_Y}>{lane.label.toUpperCase()}</text>
            </g>
          ))}
          {layout.edges.map(edge => <Edge key={edge.id} edge={edge} marker={marker} />)}
          {layout.nodes.map(node => <Node key={node.id} node={node} />)}
        </g>
      </svg>
      <div className="dg-zoom" onPointerDown={e => e.stopPropagation()}>
        <button type="button" className="dg-zoom-btn" aria-label="Acercar" title="Acercar (+)" onClick={() => zoomBy(ZOOM_STEP)}><Plus size={14} aria-hidden="true" /></button>
        <button type="button" className="dg-zoom-btn" aria-label="Alejar" title="Alejar (−)" onClick={() => zoomBy(1 / ZOOM_STEP)}><Minus size={14} aria-hidden="true" /></button>
        <button type="button" className="dg-zoom-btn" aria-label="Ajustar a la ventana" title="Ajustar (0)" onClick={fit}><ScanLine size={14} aria-hidden="true" /></button>
      </div>
    </div>
  );
}

