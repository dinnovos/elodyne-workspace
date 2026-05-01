import type { NodeType } from "./types";
import { NODE_TYPE_CONFIG } from "./nodeTypeConfig";

// ---------------------------------------------------------------------------
// Icon image cache — key: `${nodeType}:${iconColor}:${size}`
// ---------------------------------------------------------------------------

const iconCache = new Map<string, HTMLImageElement | "loading">();

function buildSvgDataUrl(nodeType: NodeType, iconColor: string, size: number): string {
  const paths   = NODE_TYPE_CONFIG[nodeType]?.svgPaths ?? "";
  const escaped = iconColor.replace(/"/g, "'");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${escaped}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

function getIconImage(
  nodeType: NodeType,
  iconColor: string,
  size: number,
  onReady: () => void,
): HTMLImageElement | null {
  const key    = `${nodeType}:${iconColor}:${size}`;
  const cached = iconCache.get(key);
  if (cached === "loading") return null;
  if (cached) return cached;

  iconCache.set(key, "loading");
  const img = new Image(size, size);
  img.onload = () => { iconCache.set(key, img); onReady(); };
  img.src    = buildSvgDataUrl(nodeType, iconColor, size);
  return null;
}

// ---------------------------------------------------------------------------
// Rounded-rect helper
// ---------------------------------------------------------------------------

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number, r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y,     x + w, y + r,     r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x,     y + h, x,     y + h - r, r);
  ctx.lineTo(x,     y + r);
  ctx.arcTo(x,     y,     x + r, y,         r);
  ctx.closePath();
}

// keep roundRect referenced to avoid lint warnings
void roundRect;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Draw a node as a colored circle with a Lucide icon inside.
 *
 * @param ctx        Canvas 2D context
 * @param nodeType   Node type key
 * @param cx / cy    Center coordinates
 * @param nodeRadius Physics radius
 * @param onRedraw   Called when icon image finishes loading (trigger repaint)
 * @param selected   If true, draws a selection ring
 * @param dimmed     If true, renders at low opacity
 */
export function drawNodeTile(
  ctx: CanvasRenderingContext2D,
  nodeType: NodeType,
  cx: number,
  cy: number,
  nodeRadius: number,
  onRedraw: () => void,
  selected = false,
  dimmed   = false,
) {
  const baseColor = NODE_TYPE_CONFIG[nodeType]?.color ?? "#888888";
  const r         = nodeRadius;
  const iconSize  = Math.max(7, Math.round(r * 1.20));

  ctx.save();
  ctx.globalAlpha = dimmed ? 0.15 : 1;

  if (selected) {
    ctx.shadowColor = baseColor;
    ctx.shadowBlur  = r * 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 2, 0, 2 * Math.PI);
    ctx.strokeStyle = baseColor;
    ctx.lineWidth   = 1.5;
    ctx.stroke();
    ctx.shadowBlur  = 0;
  }

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, 2 * Math.PI);
  ctx.fillStyle = baseColor;
  ctx.fill();

  const hiGrad = ctx.createRadialGradient(cx, cy - r * 0.3, 0, cx, cy, r);
  hiGrad.addColorStop(0, "rgba(255,255,255,0.22)");
  hiGrad.addColorStop(1, "rgba(255,255,255,0.00)");
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, 2 * Math.PI);
  ctx.fillStyle = hiGrad;
  ctx.fill();

  const img = getIconImage(nodeType, "rgba(255,255,255,0.95)", iconSize, onRedraw);
  if (img) {
    ctx.drawImage(img, cx - iconSize / 2, cy - iconSize / 2, iconSize, iconSize);
  }

  ctx.restore();
}

/** Compatibility wrapper — same as drawNodeTile without selection/dimmed args. */
export function drawNodeIcon(
  ctx: CanvasRenderingContext2D,
  nodeType: NodeType,
  cx: number,
  cy: number,
  nodeRadius: number,
  onRedraw: () => void,
) {
  drawNodeTile(ctx, nodeType, cx, cy, nodeRadius, onRedraw);
}
