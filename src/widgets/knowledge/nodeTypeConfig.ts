// nodeTypeConfig.ts — single source of truth for every knowledge node type.
//
// All visual properties (color, label, icon, symbol, SVG paths) live here.
// Every other module derives from this — nothing is duplicated elsewhere.

import {
  Atom,
  Search,
  FolderOpen,
  CalendarDays,
  Network,
  User,
  Lightbulb,
  GitBranch,
  Sparkles,
  CheckSquare,
  Scale,
  Layers,
  type LucideIcon,
} from "lucide-react";

import type { NodeType } from "./types";

// ---------------------------------------------------------------------------
// Config shape
// ---------------------------------------------------------------------------

export interface NodeTypeConfig {
  /** Display label shown in UI */
  label: string;
  /** Brand color used in graph nodes, badges, icons */
  color: string;
  /** Unicode fallback symbol (readable at small canvas sizes) */
  symbol: string;
  /** Lucide React component — used in React UI */
  icon: LucideIcon;
  /** Raw Lucide SVG path data (24×24 viewBox) — used in canvas rendering */
  svgPaths: string;
}

// ---------------------------------------------------------------------------
// Config registry — one entry per NodeType
// ---------------------------------------------------------------------------

export const NODE_TYPE_CONFIG: Record<NodeType, NodeTypeConfig> = {
  atomic: {
    label:    "Atomic",
    color:    "#00e5ff",
    symbol:   "⚛",
    icon:     Atom,
    svgPaths: `<circle cx="12" cy="12" r="1"/><path d="M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z"/><path d="M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z"/>`,
  },
  research: {
    label:    "Research",
    color:    "#ce93d8",
    symbol:   "⌕",
    icon:     Search,
    svgPaths: `<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>`,
  },
  project: {
    label:    "Project",
    color:    "#ffb74d",
    symbol:   "◈",
    icon:     FolderOpen,
    svgPaths: `<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>`,
  },
  daily: {
    label:    "Daily",
    color:    "#81c784",
    symbol:   "◫",
    icon:     CalendarDays,
    svgPaths: `<rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>`,
  },
  moc: {
    label:    "Map of Content",
    color:    "#fff176",
    symbol:   "⊕",
    icon:     Network,
    svgPaths: `<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>`,
  },
  person: {
    label:    "Person",
    color:    "#ef9a9a",
    symbol:   "◉",
    icon:     User,
    svgPaths: `<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>`,
  },
  concept: {
    label:    "Concept",
    color:    "#64b5f6",
    symbol:   "✦",
    icon:     Lightbulb,
    svgPaths: `<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>`,
  },
  workflow: {
    label:    "Workflow",
    color:    "#a5d6a7",
    symbol:   "⇉",
    icon:     GitBranch,
    svgPaths: `<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>`,
  },
  idea: {
    label:    "Idea",
    color:    "#f48fb1",
    symbol:   "✺",
    icon:     Sparkles,
    svgPaths: `<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/>`,
  },
  task: {
    label:    "Task",
    color:    "#4ade80",
    symbol:   "✓",
    icon:     CheckSquare,
    svgPaths: `<path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>`,
  },
  decision: {
    label:    "Decision",
    color:    "#9575cd",
    symbol:   "⚖",
    icon:     Scale,
    svgPaths: `<path d="M12 3v18"/><path d="m19 8 3 8a5 5 0 0 1-6 0zV7"/><path d="M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1"/><path d="m5 8 3 8a5 5 0 0 1-6 0zV7"/><path d="M7 21h10"/>`,
  },
  module: {
    label:    "Module",
    color:    "#4db6ac",
    symbol:   "▤",
    icon:     Layers,
    svgPaths: `<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>`,
  },
};

// ---------------------------------------------------------------------------
// Derived lookup tables — all consumers should prefer NODE_TYPE_CONFIG,
// but these are kept for backward-compatibility with existing imports.
// ---------------------------------------------------------------------------

export const NODE_TYPE_COLORS: Record<NodeType, string> = Object.fromEntries(
  (Object.entries(NODE_TYPE_CONFIG) as [NodeType, NodeTypeConfig][]).map(([k, v]) => [k, v.color])
) as Record<NodeType, string>;

export const NODE_TYPE_LABELS: Record<NodeType, string> = Object.fromEntries(
  (Object.entries(NODE_TYPE_CONFIG) as [NodeType, NodeTypeConfig][]).map(([k, v]) => [k, v.label])
) as Record<NodeType, string>;


